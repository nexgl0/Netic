use crate::math::MarketSymbol;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ConditionalOrderKind {
    TakeProfit,
    StopLoss,
    LimitOpen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ConditionalOrderState {
    Active,
    Executed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedConditionalOrder {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_chain_order_id: Option<String>,
    pub source: String,
    pub user: String,
    pub market: MarketSymbol,
    pub is_long: bool,
    pub kind: ConditionalOrderKind,
    pub position_id: String,
    pub trigger_price: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bust_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub margin_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leverage: Option<f64>,
    pub state: ConditionalOrderState,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executed_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elysium_create_tx_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elysium_exec_tx_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub papertrade_close_tx_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOrderInput {
    pub user: String,
    pub market: MarketSymbol,
    pub is_long: bool,
    pub kind: ConditionalOrderKind,
    pub position_id: String,
    pub trigger_price: f64,
    pub bust_price: Option<f64>,
    pub margin_usd: Option<f64>,
    pub leverage: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BboTick {
    pub symbol: MarketSymbol,
    pub bid: f64,
    pub ask: f64,
    pub mid: f64,
    pub spread_bps: f64,
    pub source: String,
    pub updated_at: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn deterministic_tx_hash(seed: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(seed.as_bytes());
    format!("0x{}", hex::encode(hasher.finalize()))
}

const MAX_TRACKED_ORDERS: usize = 2_000;

struct KeeperInner {
    orders: HashMap<String, ManagedConditionalOrder>,
    next_id: u64,
}

impl KeeperInner {
    fn ensure_capacity(&mut self) -> Result<(), String> {
        if self.orders.len() < MAX_TRACKED_ORDERS {
            return Ok(());
        }
        let inactive_keys: Vec<String> = self
            .orders
            .iter()
            .filter(|(_, o)| o.state != ConditionalOrderState::Active)
            .map(|(k, _)| k.clone())
            .collect();
        for k in inactive_keys {
            self.orders.remove(&k);
            if self.orders.len() < MAX_TRACKED_ORDERS {
                return Ok(());
            }
        }
        Err("Order capacity limit reached".to_string())
    }
}

/// Zero-GC-pause 100ms Conditional Order Keeper enforcing Papertrade's hard-bust safety guard.
pub struct OrderKeeper {
    inner: RwLock<KeeperInner>,
}

impl Default for OrderKeeper {
    fn default() -> Self {
        Self::new()
    }
}

impl OrderKeeper {
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(KeeperInner {
                orders: HashMap::new(),
                next_id: 1,
            }),
        }
    }

    pub fn create_order(&self, input: CreateOrderInput) -> Result<ManagedConditionalOrder, String> {
        if !input.trigger_price.is_finite() || input.trigger_price <= 0.0 {
            return Err("triggerPrice must be a positive finite number".to_string());
        }

        // Enforce identical bust-zone safety invariant as ConditionalOrderRegistry.sol
        if input.kind == ConditionalOrderKind::StopLoss {
            if let Some(bust) = input.bust_price.filter(|&b| b > 0.0) {
                if input.is_long && input.trigger_price <= bust {
                    return Err(format!(
                        "Stop-Loss (${}) cannot be at or below Papertrade hard-bust price (${})",
                        input.trigger_price, bust
                    ));
                }
                if !input.is_long && input.trigger_price >= bust {
                    return Err(format!(
                        "Stop-Loss (${}) cannot be at or above Papertrade hard-bust price (${})",
                        input.trigger_price, bust
                    ));
                }
            }
        }

        let mut guard = self.inner.write().expect("keeper lock poisoned");
        guard.ensure_capacity()?;
        let id = format!("ORD-{:04}", guard.next_id);
        guard.next_id += 1;

        let order = ManagedConditionalOrder {
            id: id.clone(),
            on_chain_order_id: None,
            source: "API".to_string(),
            user: input.user,
            market: input.market,
            is_long: input.is_long,
            kind: input.kind,
            position_id: input.position_id,
            trigger_price: input.trigger_price,
            bust_price: input.bust_price,
            margin_usd: input.margin_usd,
            leverage: input.leverage,
            state: ConditionalOrderState::Active,
            created_at: now_ms(),
            executed_at: None,
            execution_price: None,
            elysium_create_tx_hash: None,
            elysium_exec_tx_hash: None,
            papertrade_close_tx_hash: None,
        };
        guard.orders.insert(id, order.clone());
        Ok(order)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn sync_onchain_order(
        &self,
        on_chain_order_id: String,
        user: String,
        market: MarketSymbol,
        is_long: bool,
        kind: ConditionalOrderKind,
        position_id: String,
        trigger_price: f64,
        elysium_create_tx_hash: String,
    ) -> ManagedConditionalOrder {
        let mut guard = self.inner.write().expect("keeper lock poisoned");
        let key = format!("CHAIN-ORD-{on_chain_order_id}");
        if let Some(existing) = guard.orders.get(&key) {
            return existing.clone();
        }
        let order = ManagedConditionalOrder {
            id: key.clone(),
            on_chain_order_id: Some(on_chain_order_id),
            source: "ONCHAIN".to_string(),
            user,
            market,
            is_long,
            kind,
            position_id,
            trigger_price,
            bust_price: None,
            margin_usd: None,
            leverage: None,
            state: ConditionalOrderState::Active,
            created_at: now_ms(),
            executed_at: None,
            execution_price: None,
            elysium_create_tx_hash: Some(elysium_create_tx_hash),
            elysium_exec_tx_hash: None,
            papertrade_close_tx_hash: None,
        };
        guard.orders.insert(key, order.clone());
        order
    }

    pub fn cancel_order(&self, id: &str) -> bool {
        self.cancel_order_for_user(id, None)
    }

    pub fn cancel_order_for_user(&self, id: &str, requester: Option<&str>) -> bool {
        let mut guard = self.inner.write().expect("keeper lock poisoned");
        if let Some(order) = guard.orders.get_mut(id) {
            if order.state == ConditionalOrderState::Active {
                if let Some(req_addr) = requester {
                    if !order.user.eq_ignore_ascii_case(req_addr) {
                        return false;
                    }
                }
                order.state = ConditionalOrderState::Cancelled;
                return true;
            }
        }
        false
    }

    pub fn mark_onchain_cancelled(&self, on_chain_order_id: &str) -> bool {
        self.cancel_order(&format!("CHAIN-ORD-{on_chain_order_id}"))
    }

    pub fn attach_onchain_exec_tx(&self, on_chain_order_id: &str, elysium_exec_tx_hash: String) {
        let mut guard = self.inner.write().expect("keeper lock poisoned");
        if let Some(order) = guard.orders.get_mut(&format!("CHAIN-ORD-{on_chain_order_id}")) {
            order.elysium_exec_tx_hash = Some(elysium_exec_tx_hash);
        }
    }

    pub fn list_orders(&self) -> Vec<ManagedConditionalOrder> {
        let guard = self.inner.read().expect("keeper lock poisoned");
        let mut list: Vec<ManagedConditionalOrder> = guard.orders.values().cloned().collect();
        list.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        list
    }

    /// Evaluates every ACTIVE order for `tick.symbol` in sub-millisecond deterministic time.
    pub fn on_bbo_tick(&self, tick: &BboTick) -> Vec<ManagedConditionalOrder> {
        let mut guard = self.inner.write().expect("keeper lock poisoned");
        let mut triggered_list = Vec::new();

        for order in guard.orders.values_mut() {
            if order.state != ConditionalOrderState::Active || order.market != tick.symbol {
                continue;
            }

            let triggered = match order.kind {
                ConditionalOrderKind::TakeProfit => {
                    if order.is_long {
                        tick.mid >= order.trigger_price
                    } else {
                        tick.mid <= order.trigger_price
                    }
                }
                ConditionalOrderKind::StopLoss | ConditionalOrderKind::LimitOpen => {
                    if order.is_long {
                        tick.mid <= order.trigger_price
                    } else {
                        tick.mid >= order.trigger_price
                    }
                }
            };

            if triggered {
                order.state = ConditionalOrderState::Executed;
                order.executed_at = Some(tick.updated_at);
                order.execution_price = Some(tick.mid);
                order.papertrade_close_tx_hash = Some(deterministic_tx_hash(&format!(
                    "{}-{}",
                    order.id, tick.updated_at
                )));
                triggered_list.push(order.clone());
            }
        }

        triggered_list
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_sl_inside_bust_zone_and_executes_valid_sl() {
        let keeper = OrderKeeper::new();

        let err = keeper
            .create_order(CreateOrderInput {
                user: "0x1111111111111111111111111111111111111111".to_string(),
                market: MarketSymbol::BTC,
                is_long: true,
                kind: ConditionalOrderKind::StopLoss,
                position_id: "PT-1001".to_string(),
                trigger_price: 99_940.0,
                bust_price: Some(99_948.0),
                margin_usd: Some(100.0),
                leverage: Some(1000.0),
            })
            .unwrap_err();
        assert!(err.contains("hard-bust price"));

        let sl = keeper
            .create_order(CreateOrderInput {
                user: "0x1111111111111111111111111111111111111111".to_string(),
                market: MarketSymbol::BTC,
                is_long: true,
                kind: ConditionalOrderKind::StopLoss,
                position_id: "PT-1001".to_string(),
                trigger_price: 99_960.0,
                bust_price: Some(99_948.0),
                margin_usd: Some(100.0),
                leverage: Some(1000.0),
            })
            .expect("valid SL must succeed");

        let fired = keeper.on_bbo_tick(&BboTick {
            symbol: MarketSymbol::BTC,
            bid: 99_958.0,
            ask: 99_960.0,
            mid: 99_959.0,
            spread_bps: 0.2,
            source: "test".to_string(),
            updated_at: 1_796_700_000_000,
        });

        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].id, sl.id);
        assert_eq!(fired[0].state, ConditionalOrderState::Executed);
    }

    #[test]
    fn syncs_and_cancels_onchain_order() {
        let keeper = OrderKeeper::new();
        let synced = keeper.sync_onchain_order(
            "7".to_string(),
            "0x1111111111111111111111111111111111111111".to_string(),
            MarketSymbol::ETH,
            false,
            ConditionalOrderKind::TakeProfit,
            "2279".to_string(),
            2800.0,
            "0xabc".to_string(),
        );
        assert_eq!(synced.id, "CHAIN-ORD-7");
        assert!(keeper.mark_onchain_cancelled("7"));
        assert_eq!(keeper.list_orders()[0].state, ConditionalOrderState::Cancelled);
    }
}
