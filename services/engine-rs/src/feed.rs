use crate::keeper::{BboTick, OrderKeeper};
use crate::math::MarketSymbol;
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::broadcast;
use tracing::{info, warn};

#[derive(Debug, Deserialize)]
struct HlBookLevel {
    px: String,
}

#[derive(Debug, Deserialize)]
struct HlL2BookResponse {
    levels: Vec<Vec<HlBookLevel>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub struct HyperliquidFeed {
    client: Client,
    info_url: String,
    ticks: RwLock<HashMap<MarketSymbol, BboTick>>,
    tx: broadcast::Sender<BboTick>,
}

impl HyperliquidFeed {
    pub fn new(api_base_url: &str) -> Self {
        let mut initial = HashMap::new();
        let ts = now_ms();
        initial.insert(
            MarketSymbol::BTC,
            BboTick {
                symbol: MarketSymbol::BTC,
                bid: 96_499.5,
                ask: 96_500.5,
                mid: 96_500.0,
                spread_bps: 0.10,
                source: "simulated-fallback".to_string(),
                updated_at: ts,
            },
        );
        initial.insert(
            MarketSymbol::ETH,
            BboTick {
                symbol: MarketSymbol::ETH,
                bid: 2_749.8,
                ask: 2_750.2,
                mid: 2_750.0,
                spread_bps: 0.15,
                source: "simulated-fallback".to_string(),
                updated_at: ts,
            },
        );

        let (tx, _) = broadcast::channel(256);
        let client = Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
            .expect("http client");

        Self {
            client,
            info_url: format!("{}/info", api_base_url.trim_end_matches('/')),
            ticks: RwLock::new(initial),
            tx,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BboTick> {
        self.tx.subscribe()
    }

    pub fn all_ticks(&self) -> HashMap<String, BboTick> {
        let guard = self.ticks.read().expect("ticks lock poisoned");
        guard
            .iter()
            .map(|(k, v)| (k.as_str().to_string(), v.clone()))
            .collect()
    }

    async fn fetch_symbol(&self, symbol: MarketSymbol) -> Option<BboTick> {
        let payload = serde_json::json!({
            "type": "l2Book",
            "coin": symbol.as_str()
        });

        let resp = self
            .client
            .post(&self.info_url)
            .json(&payload)
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let book: HlL2BookResponse = resp.json().await.ok()?;
        let bid = book.levels.first()?.first()?.px.parse::<f64>().ok()?;
        let ask = book.levels.get(1)?.first()?.px.parse::<f64>().ok()?;
        if bid <= 0.0 || ask <= 0.0 || ask < bid {
            return None;
        }
        let mid = (bid + ask) / 2.0;
        let spread_bps = ((ask - bid) / mid) * 10_000.0;

        Some(BboTick {
            symbol,
            bid,
            ask,
            mid,
            spread_bps: (spread_bps * 100.0).round() / 100.0,
            source: "hyperliquid-live".to_string(),
            updated_at: now_ms(),
        })
    }

    pub fn spawn_polling(self: Arc<Self>, keeper: Arc<OrderKeeper>, poll_ms: u64) {
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(poll_ms.max(200)));
            loop {
                ticker.tick().await;
                for symbol in [MarketSymbol::BTC, MarketSymbol::ETH] {
                    if let Some(tick) = self.fetch_symbol(symbol).await {
                        {
                            let mut guard = self.ticks.write().expect("ticks lock poisoned");
                            guard.insert(symbol, tick.clone());
                        }
                        let triggered = keeper.on_bbo_tick(&tick);
                        for ord in triggered {
                            info!(
                                order_id = %ord.id,
                                market = %ord.market.as_str(),
                                exec_price = ?ord.execution_price,
                                "[RustKeeper] Triggered conditional order"
                            );
                        }
                        let _ = self.tx.send(tick);
                    } else {
                        warn!(market = %symbol.as_str(), "Hyperliquid BBO fetch failed; retaining last tick");
                    }
                }
            }
        });
    }
}
