use crate::config::EngineConfig;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeQuoteRequest {
    pub gross_usdc: f64,
    #[serde(default)]
    pub is_first_deposit: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeQuote {
    pub gross_usdc: f64,
    pub fee_bps: u16,
    pub fee_usdc: f64,
    pub papertrade_activation_fee_usdc: f64,
    pub estimated_net_trading_balance_usdc: f64,
    pub instant_eta_seconds: u64,
    pub canonical_bridge_eta_hours: String,
    pub meets_minimum: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BridgeOrderState {
    PendingEscrow,
    FillingHypercore,
    Filled,
    Refunded,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedBridgeOrder {
    pub order_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_chain_order_id: Option<String>,
    pub source: String,
    pub user: String,
    pub hyper_core_deposit_proxy: String,
    pub gross_usdc: f64,
    pub fee_bps: u16,
    pub net_usdc: f64,
    pub state: BridgeOrderState,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filled_at: Option<u64>,
    pub elysium_tx_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elysium_fill_tx_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyper_core_tx_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolverInventory {
    pub hyper_core_usdc_available: f64,
    pub elysium_usdc_escrowed: f64,
    pub solver_bond_usdc: f64,
    pub total_filled_orders: u64,
    pub total_filled_volume_usdc: f64,
    pub avg_fill_latency_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitBridgeOrderRequest {
    pub user: String,
    pub hyper_core_deposit_proxy: String,
    pub gross_usdc: f64,
    #[serde(default)]
    pub is_first_deposit: bool,
    pub elysium_tx_hash: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn round4(val: f64) -> f64 {
    (val * 10_000.0).round() / 10_000.0
}

fn round2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

fn sha256_hex(seed: &str) -> String {
    let mut h = Sha256::new();
    h.update(seed.as_bytes());
    format!("0x{}", hex::encode(h.finalize()))
}

const MAX_TRACKED_BRIDGE_ORDERS: usize = 2_000;

struct BridgeInner {
    orders: HashMap<String, TrackedBridgeOrder>,
    hyper_core_liquidity_usdc: f64,
    elysium_usdc_held: f64,
    solver_bond_usdc: f64,
    total_filled_volume_usdc: f64,
    total_filled_orders: u64,
    next_seq: u64,
}

impl BridgeInner {
    fn evict_if_needed(&mut self) {
        if self.orders.len() < MAX_TRACKED_BRIDGE_ORDERS {
            return;
        }
        let settled_keys: Vec<String> = self
            .orders
            .iter()
            .filter(|(_, o)| {
                o.state == BridgeOrderState::Filled || o.state == BridgeOrderState::Refunded
            })
            .map(|(k, _)| k.clone())
            .collect();
        for k in settled_keys {
            self.orders.remove(&k);
            if self.orders.len() < MAX_TRACKED_BRIDGE_ORDERS {
                return;
            }
        }
    }
}

/// Thread-safe Rust Fast-Bridge Solver for Elysium -> Papertrade HyperCore instant funding.
pub struct BridgeSolver {
    config: EngineConfig,
    inner: RwLock<BridgeInner>,
}

impl BridgeSolver {
    pub fn new(config: EngineConfig) -> Self {
        Self {
            config,
            inner: RwLock::new(BridgeInner {
                orders: HashMap::new(),
                hyper_core_liquidity_usdc: 125_000.0,
                elysium_usdc_held: 42_500.0,
                solver_bond_usdc: 25_000.0,
                total_filled_volume_usdc: 482_150.0,
                total_filled_orders: 138,
                next_seq: 1,
            }),
        }
    }

    pub fn quote(&self, req: &BridgeQuoteRequest) -> BridgeQuote {
        let guard = self.inner.read().expect("bridge lock poisoned");
        let gross_usdc = req.gross_usdc;
        let fee_bps = self.config.solver_fee_bps;
        let fee_usdc = round4((gross_usdc * f64::from(fee_bps)) / 10_000.0);
        let net_to_proxy = gross_usdc - fee_usdc;
        let activation_fee = if req.is_first_deposit { 1.0 } else { 0.0 };
        let net_trading_balance = round4((net_to_proxy - activation_fee).max(0.0));
        let min_required = self.config.min_bridge_usdc + activation_fee;

        let mut meets_minimum = true;
        let mut reason = None;

        if !gross_usdc.is_finite() || gross_usdc <= 0.0 {
            meets_minimum = false;
            reason = Some("Amount must be greater than 0 USDC".to_string());
        } else if net_to_proxy < min_required {
            meets_minimum = false;
            reason = Some(if req.is_first_deposit {
                format!(
                    "First Papertrade deposit requires >= {min_required} USDC after bridge fee (10 USDC min sweep + 1 USDC account activation)."
                )
            } else {
                format!(
                    "Papertrade requires at least {} USDC arriving at your CREATE2 deposit proxy after fees.",
                    self.config.min_bridge_usdc
                )
            });
        } else if gross_usdc > self.config.max_order_usdc {
            meets_minimum = false;
            reason = Some(format!(
                "Single instant bridge order capped at ${} USDC.",
                self.config.max_order_usdc
            ));
        } else if net_to_proxy > guard.hyper_core_liquidity_usdc {
            meets_minimum = false;
            reason = Some(format!(
                "Insufficient instant solver HyperCore inventory (${} available).",
                guard.hyper_core_liquidity_usdc
            ));
        }

        BridgeQuote {
            gross_usdc,
            fee_bps,
            fee_usdc,
            papertrade_activation_fee_usdc: activation_fee,
            estimated_net_trading_balance_usdc: net_trading_balance,
            instant_eta_seconds: 4,
            canonical_bridge_eta_hours: "24h – 132h (1–5.5d Orbit challenge period)".to_string(),
            meets_minimum,
            reason,
        }
    }

    pub fn submit_order(&self, req: SubmitBridgeOrderRequest) -> Result<TrackedBridgeOrder, String> {
        let q = self.quote(&BridgeQuoteRequest {
            gross_usdc: req.gross_usdc,
            is_first_deposit: req.is_first_deposit,
        });
        if !q.meets_minimum {
            return Err(q.reason.unwrap_or_else(|| "Bridge order failed validation".to_string()));
        }

        if let Some(ref tx) = req.elysium_tx_hash {
            if let Some(existing) = self.find_by_elysium_tx_hash(tx) {
                return Ok(existing);
            }
        }

        let mut guard = self.inner.write().expect("bridge lock poisoned");
        let order_id = format!("EPB-{:05}", guard.next_seq);
        guard.next_seq += 1;

        let elysium_tx_hash = req
            .elysium_tx_hash
            .unwrap_or_else(|| sha256_hex(&order_id));

        let order = TrackedBridgeOrder {
            order_id: order_id.clone(),
            on_chain_order_id: None,
            source: "API".to_string(),
            user: req.user,
            hyper_core_deposit_proxy: req.hyper_core_deposit_proxy,
            gross_usdc: req.gross_usdc,
            fee_bps: q.fee_bps,
            net_usdc: round4(req.gross_usdc - q.fee_usdc),
            state: BridgeOrderState::FillingHypercore,
            created_at: now_ms(),
            filled_at: None,
            elysium_tx_hash,
            elysium_fill_tx_hash: None,
            hyper_core_tx_hash: None,
        };

        guard.evict_if_needed();
        guard.orders.insert(order_id, order.clone());
        Ok(order)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_onchain_order(
        &self,
        on_chain_order_id: String,
        user: String,
        hyper_core_deposit_proxy: String,
        gross_usdc: f64,
        max_fee_bps: u16,
        elysium_tx_hash: String,
    ) -> TrackedBridgeOrder {
        let mut guard = self.inner.write().expect("bridge lock poisoned");
        let key = format!("CHAIN-{on_chain_order_id}");

        // Promote matching API placeholder if present
        let placeholder_id = guard
            .orders
            .values()
            .find(|o| {
                o.order_id != key && o.elysium_tx_hash.eq_ignore_ascii_case(&elysium_tx_hash)
            })
            .map(|o| o.order_id.clone());

        if let Some(pid) = placeholder_id {
            guard.orders.remove(&pid);
        }

        if let Some(existing) = guard.orders.get(&key) {
            return existing.clone();
        }

        let fee_bps = self.config.solver_fee_bps.min(max_fee_bps);
        let fee_usdc = round4((gross_usdc * f64::from(fee_bps)) / 10_000.0);
        let net_usdc = round4(gross_usdc - fee_usdc);

        let order = TrackedBridgeOrder {
            order_id: key.clone(),
            on_chain_order_id: Some(on_chain_order_id),
            source: "ONCHAIN".to_string(),
            user,
            hyper_core_deposit_proxy,
            gross_usdc,
            fee_bps,
            net_usdc,
            state: BridgeOrderState::FillingHypercore,
            created_at: now_ms(),
            filled_at: None,
            elysium_tx_hash,
            elysium_fill_tx_hash: None,
            hyper_core_tx_hash: None,
        };

        guard.evict_if_needed();
        guard.orders.insert(key, order.clone());
        order
    }

    pub fn mark_filled(
        &self,
        order_id: &str,
        hyper_core_tx_hash: String,
        elysium_fill_tx_hash: Option<String>,
    ) -> Option<TrackedBridgeOrder> {
        let mut guard = self.inner.write().expect("bridge lock poisoned");
        let (net_usdc, gross_usdc, updated) = {
            let order = guard.orders.get_mut(order_id)?;
            if order.state == BridgeOrderState::Filled {
                return Some(order.clone());
            }
            order.state = BridgeOrderState::Filled;
            order.filled_at = Some(now_ms());
            order.hyper_core_tx_hash = Some(hyper_core_tx_hash);
            if elysium_fill_tx_hash.is_some() {
                order.elysium_fill_tx_hash = elysium_fill_tx_hash;
            }
            (order.net_usdc, order.gross_usdc, order.clone())
        };

        guard.hyper_core_liquidity_usdc = (guard.hyper_core_liquidity_usdc - net_usdc).max(0.0);
        guard.elysium_usdc_held += gross_usdc;
        guard.total_filled_orders += 1;
        guard.total_filled_volume_usdc += gross_usdc;
        Some(updated)
    }

    pub fn find_by_elysium_tx_hash(&self, tx_hash: &str) -> Option<TrackedBridgeOrder> {
        let guard = self.inner.read().expect("bridge lock poisoned");
        guard
            .orders
            .values()
            .find(|o| o.elysium_tx_hash.eq_ignore_ascii_case(tx_hash))
            .cloned()
    }

    pub fn list_orders(&self) -> Vec<TrackedBridgeOrder> {
        let guard = self.inner.read().expect("bridge lock poisoned");
        let mut list: Vec<TrackedBridgeOrder> = guard.orders.values().cloned().collect();
        list.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        list
    }

    pub fn inventory(&self) -> SolverInventory {
        let guard = self.inner.read().expect("bridge lock poisoned");
        SolverInventory {
            hyper_core_usdc_available: round2(guard.hyper_core_liquidity_usdc),
            elysium_usdc_escrowed: round2(guard.elysium_usdc_held),
            solver_bond_usdc: guard.solver_bond_usdc,
            total_filled_orders: guard.total_filled_orders,
            total_filled_volume_usdc: round2(guard.total_filled_volume_usdc),
            avg_fill_latency_ms: 3_850,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_papertrade_10_usdc_floor_and_deduplicates_onchain_orders() {
        let cfg = EngineConfig::from_env();
        let solver = BridgeSolver::new(cfg);

        let too_small = solver.quote(&BridgeQuoteRequest {
            gross_usdc: 10.0,
            is_first_deposit: true,
        });
        assert!(!too_small.meets_minimum);

        let valid = solver.quote(&BridgeQuoteRequest {
            gross_usdc: 1_000.0,
            is_first_deposit: false,
        });
        assert!(valid.meets_minimum);
        assert!((valid.fee_usdc - 1.5).abs() < 1e-6);

        let tx = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef".to_string();
        let api_order = solver
            .submit_order(SubmitBridgeOrderRequest {
                user: "0x1111111111111111111111111111111111111111".to_string(),
                hyper_core_deposit_proxy: "0x2222222222222222222222222222222222222222".to_string(),
                gross_usdc: 250.0,
                is_first_deposit: false,
                elysium_tx_hash: Some(tx.clone()),
            })
            .expect("valid bridge order");
        assert_eq!(api_order.source, "API");

        let promoted = solver.upsert_onchain_order(
            "42".to_string(),
            "0x1111111111111111111111111111111111111111".to_string(),
            "0x2222222222222222222222222222222222222222".to_string(),
            250.0,
            20,
            tx.clone(),
        );
        assert_eq!(promoted.order_id, "CHAIN-42");
        assert_eq!(solver.list_orders().len(), 1);

        solver.mark_filled(&promoted.order_id, "0xhc01".to_string(), Some("0xfill01".to_string()));
        let found = solver.find_by_elysium_tx_hash(&tx).expect("order must exist");
        assert_eq!(found.state, BridgeOrderState::Filled);
        assert_eq!(found.elysium_fill_tx_hash.as_deref(), Some("0xfill01"));
    }
}
