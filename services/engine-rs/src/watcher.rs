use crate::bridge::BridgeSolver;
use crate::config::EngineConfig;
use crate::keeper::{ConditionalOrderKind, OrderKeeper};
use crate::math::MarketSymbol;
use crate::signer::AlloySettlementExecutor;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tracing::{info, warn};

pub const TOPIC_BRIDGE_REQUESTED: &str =
    "0x4b94b4e2a9d4aaf06f074b109ee3c8542ddcb71107c3d1749e5c13ea171f54ae";
pub const TOPIC_ORDER_CREATED: &str =
    "0x8daa0c1a0e6453e26b0e0282100f83affc98f88b73e3d5a95f76a73a357bbd4a";
pub const TOPIC_ORDER_CANCELLED: &str =
    "0xc0362da6f2ff36b382b34aec0814f6b3cdf89f5ef282a1d1f114d0c0b036d596";

const MAX_LOG_SPAN: u64 = 400;
const INITIAL_LOOKBACK: u64 = 250;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherStatus {
    pub enabled: bool,
    pub connected: bool,
    pub chain_id: u64,
    pub rpc_url: String,
    pub latest_block: Option<String>,
    pub last_scanned_block: Option<String>,
    pub fast_bridge_address: Option<String>,
    pub order_registry_address: Option<String>,
    pub observed_bridge_events: u64,
    pub observed_order_events: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RpcResponse<T> {
    result: Option<T>,
    error: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcLog {
    topics: Vec<String>,
    data: String,
    transaction_hash: String,
}

fn parse_hex_u64(hex_str: &str) -> Option<u64> {
    let clean = hex_str.trim_start_matches("0x");
    u64::from_str_radix(clean, 16).ok()
}

fn parse_hex_u128(hex_word: &str) -> Option<u128> {
    let clean = hex_word.trim_start_matches("0x");
    let slice = if clean.len() > 32 {
        &clean[clean.len() - 32..]
    } else {
        clean
    };
    u128::from_str_radix(slice, 16).ok()
}

fn parse_topic_address(topic: &str) -> Option<String> {
    let clean = topic.trim_start_matches("0x");
    if clean.len() < 40 {
        return None;
    }
    Some(format!("0x{}", &clean[clean.len() - 40..]))
}

fn read_data_word(data: &str, word_idx: usize) -> Option<&str> {
    let clean = data.trim_start_matches("0x");
    let start = word_idx * 64;
    let end = start + 64;
    if clean.len() < end {
        return None;
    }
    Some(&clean[start..end])
}

struct WatcherState {
    connected: bool,
    latest_block: Option<u64>,
    last_scanned_block: Option<u64>,
    observed_bridge_events: u64,
    observed_order_events: u64,
    last_error: Option<String>,
}

pub struct ElysiumRpcWatcher {
    config: EngineConfig,
    client: Client,
    bridge: Arc<BridgeSolver>,
    keeper: Arc<OrderKeeper>,
    executor: Arc<AlloySettlementExecutor>,
    state: RwLock<WatcherState>,
}

impl ElysiumRpcWatcher {
    pub fn new(
        config: EngineConfig,
        bridge: Arc<BridgeSolver>,
        keeper: Arc<OrderKeeper>,
        executor: Arc<AlloySettlementExecutor>,
    ) -> Self {
        let client = Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("rpc client");

        Self {
            config,
            client,
            bridge,
            keeper,
            executor,
            state: RwLock::new(WatcherState {
                connected: false,
                latest_block: None,
                last_scanned_block: None,
                observed_bridge_events: 0,
                observed_order_events: 0,
                last_error: None,
            }),
        }
    }

    pub fn enabled(&self) -> bool {
        self.config.fast_bridge_address.is_some() || self.config.order_registry_address.is_some()
    }

    pub fn status(&self) -> WatcherStatus {
        let guard = self.state.read().expect("watcher lock poisoned");
        WatcherStatus {
            enabled: self.enabled(),
            connected: guard.connected,
            chain_id: self.config.elysium_chain_id,
            rpc_url: self.config.elysium_rpc_url.clone(),
            latest_block: guard.latest_block.map(|b| b.to_string()),
            last_scanned_block: guard.last_scanned_block.map(|b| b.to_string()),
            fast_bridge_address: self.config.fast_bridge_address.clone(),
            order_registry_address: self.config.order_registry_address.clone(),
            observed_bridge_events: guard.observed_bridge_events,
            observed_order_events: guard.observed_order_events,
            last_error: guard.last_error.clone(),
        }
    }

    async fn rpc_call<T: for<'de> Deserialize<'de>>(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<T, String> {
        let body = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params
        });
        let resp = self
            .client
            .post(&self.config.elysium_rpc_url)
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let parsed: RpcResponse<T> = resp.json().await.map_err(|e| e.to_string())?;
        if let Some(err) = parsed.error {
            return Err(format!("RPC error: {err}"));
        }
        parsed
            .result
            .ok_or_else(|| "Missing RPC result".to_string())
    }

    pub async fn poll_once(&self) {
        if !self.enabled() {
            return;
        }

        let head_hex: String = match self.rpc_call("eth_blockNumber", json!([])).await {
            Ok(h) => h,
            Err(err) => {
                let mut g = self.state.write().expect("watcher lock poisoned");
                g.connected = false;
                g.last_error = Some(err);
                return;
            }
        };

        let Some(head) = parse_hex_u64(&head_hex) else {
            return;
        };

        let mut cursor = {
            let mut g = self.state.write().expect("watcher lock poisoned");
            g.connected = true;
            g.latest_block = Some(head);
            g.last_error = None;
            let last = g
                .last_scanned_block
                .unwrap_or_else(|| head.saturating_sub(INITIAL_LOOKBACK));
            g.last_scanned_block = Some(last);
            last + 1
        };

        while cursor <= head {
            let to_block = (cursor + MAX_LOG_SPAN - 1).min(head);

            if let Some(ref bridge_addr) = self.config.fast_bridge_address {
                if let Err(err) = self.scan_bridge_logs(bridge_addr, cursor, to_block).await {
                    warn!(error = %err, "Failed scanning ElysiumFastBridge logs");
                    let mut g = self.state.write().expect("watcher lock poisoned");
                    g.last_error = Some(err);
                    return;
                }
            }

            if let Some(ref reg_addr) = self.config.order_registry_address {
                if let Err(err) = self.scan_order_logs(reg_addr, cursor, to_block).await {
                    warn!(error = %err, "Failed scanning ConditionalOrderRegistry logs");
                    let mut g = self.state.write().expect("watcher lock poisoned");
                    g.last_error = Some(err);
                    return;
                }
            }

            {
                let mut g = self.state.write().expect("watcher lock poisoned");
                g.last_scanned_block = Some(to_block);
            }
            cursor = to_block + 1;
        }
    }

    async fn scan_bridge_logs(&self, addr: &str, from: u64, to: u64) -> Result<(), String> {
        let logs: Vec<RpcLog> = self
            .rpc_call(
                "eth_getLogs",
                json!([{
                    "address": addr,
                    "fromBlock": format!("0x{from:x}"),
                    "toBlock": format!("0x{to:x}"),
                    "topics": [TOPIC_BRIDGE_REQUESTED]
                }]),
            )
            .await?;

        for log in logs {
            if log.topics.len() < 4 {
                continue;
            }
            let Some(order_id) = parse_hex_u128(&log.topics[1]) else {
                continue;
            };
            let Some(user) = parse_topic_address(&log.topics[2]) else {
                continue;
            };
            let Some(proxy) = parse_topic_address(&log.topics[3]) else {
                continue;
            };
            let Some(gross_raw) = read_data_word(&log.data, 0).and_then(parse_hex_u128) else {
                continue;
            };
            let max_fee_bps = read_data_word(&log.data, 1)
                .and_then(parse_hex_u128)
                .unwrap_or(20) as u16;

            let gross_usdc = (gross_raw as f64) / 1_000_000.0;
            let tracked = self.bridge.upsert_onchain_order(
                order_id.to_string(),
                user.clone(),
                proxy,
                gross_usdc,
                max_fee_bps,
                log.transaction_hash.clone(),
            );

            {
                let mut g = self.state.write().expect("watcher lock poisoned");
                g.observed_bridge_events += 1;
            }

            info!(
                order_id = %order_id,
                user = %user,
                gross_usdc = gross_usdc,
                tx = %log.transaction_hash,
                "[RustWatcher] Observed BridgeRequested"
            );

            if self.executor.can_write_on_chain() {
                let exec = Arc::clone(&self.executor);
                let bridge = Arc::clone(&self.bridge);
                let tracked_id = tracked.order_id.clone();
                let req_tx = log.transaction_hash.clone();
                let fee_bps = self.config.solver_fee_bps.min(max_fee_bps);
                tokio::spawn(async move {
                    if let Ok(Some(outcome)) =
                        exec.confirm_bridge_fill(order_id, fee_bps, &req_tx).await
                    {
                        bridge.mark_filled(
                            &tracked_id,
                            outcome.hyper_core_tx_hash,
                            Some(outcome.elysium_fill_tx_hash),
                        );
                    }
                });
            }
        }

        Ok(())
    }

    async fn scan_order_logs(&self, addr: &str, from: u64, to: u64) -> Result<(), String> {
        let created: Vec<RpcLog> = self
            .rpc_call(
                "eth_getLogs",
                json!([{
                    "address": addr,
                    "fromBlock": format!("0x{from:x}"),
                    "toBlock": format!("0x{to:x}"),
                    "topics": [TOPIC_ORDER_CREATED]
                }]),
            )
            .await?;

        for log in created {
            if log.topics.len() < 4 {
                continue;
            }
            let Some(order_id) = parse_hex_u128(&log.topics[1]) else {
                continue;
            };
            let Some(user) = parse_topic_address(&log.topics[2]) else {
                continue;
            };
            let Some(market_id) = parse_hex_u128(&log.topics[3]).map(|v| v as u32) else {
                continue;
            };
            let Some(market) = MarketSymbol::from_market_id(market_id) else {
                continue;
            };

            let order_type = read_data_word(&log.data, 0)
                .and_then(parse_hex_u128)
                .unwrap_or(99) as u8;
            let kind = match order_type {
                0 => ConditionalOrderKind::TakeProfit,
                1 => ConditionalOrderKind::StopLoss,
                2 => ConditionalOrderKind::LimitOpen,
                _ => continue,
            };
            let is_long = read_data_word(&log.data, 1)
                .and_then(parse_hex_u128)
                .unwrap_or(0)
                != 0;
            let position_id = read_data_word(&log.data, 2)
                .and_then(parse_hex_u128)
                .unwrap_or(0);
            let trigger_e8 = read_data_word(&log.data, 3)
                .and_then(parse_hex_u128)
                .unwrap_or(0);
            let trigger_price = (trigger_e8 as f64) / 1e8;

            self.keeper.sync_onchain_order(
                order_id.to_string(),
                user,
                market,
                is_long,
                kind,
                position_id.to_string(),
                trigger_price,
                log.transaction_hash.clone(),
            );

            {
                let mut g = self.state.write().expect("watcher lock poisoned");
                g.observed_order_events += 1;
            }
        }

        let cancelled: Vec<RpcLog> = self
            .rpc_call(
                "eth_getLogs",
                json!([{
                    "address": addr,
                    "fromBlock": format!("0x{from:x}"),
                    "toBlock": format!("0x{to:x}"),
                    "topics": [TOPIC_ORDER_CANCELLED]
                }]),
            )
            .await?;

        for log in cancelled {
            if log.topics.len() < 2 {
                continue;
            }
            if let Some(order_id) = parse_hex_u128(&log.topics[1]) {
                self.keeper.mark_onchain_cancelled(&order_id.to_string());
            }
        }

        Ok(())
    }

    pub fn spawn_polling(self: Arc<Self>, poll_ms: u64) {
        if !self.enabled() {
            return;
        }
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(poll_ms.max(400)));
            loop {
                ticker.tick().await;
                self.poll_once().await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_abi_topics_and_words() {
        let addr = parse_topic_address(
            "0x0000000000000000000000002e72b7c95b0e416939a831f6ce086005c482f4c8",
        );
        assert_eq!(
            addr.as_deref(),
            Some("0x2e72b7c95b0e416939a831f6ce086005c482f4c8")
        );

        let data = format!(
            "0x{:064x}{:064x}",
            250_000_000u128, // 250 USDC (6 decimals)
            20u128           // 20 bps maxFeeBps
        );
        assert_eq!(read_data_word(&data, 0).and_then(parse_hex_u128), Some(250_000_000));
        assert_eq!(read_data_word(&data, 1).and_then(parse_hex_u128), Some(20));
    }
}
