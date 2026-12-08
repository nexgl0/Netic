use crate::config::{EngineConfig, NetworkMode};
use alloy::network::{EthereumWallet, TransactionBuilder};
use alloy::primitives::{keccak256, Address, FixedBytes, U256};
use alloy::providers::{Provider, ProviderBuilder};
use alloy::rpc::types::TransactionRequest;
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use alloy::sol_types::SolCall;
use serde::Serialize;
use std::collections::HashSet;
use std::str::FromStr;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;
use tracing::{error, info, warn};

sol! {
    #[derive(Debug)]
    interface IElysiumFastBridge {
        struct BridgeOrder {
            address user;
            address hyperCoreDepositProxy;
            uint128 grossAmount;
            uint64 createdAt;
            uint64 deadline;
            uint16 maxFeeBps;
            uint8 status;
            address filledBy;
            bytes32 hyperCoreTxHash;
        }

        function getOrder(uint256 orderId) external view returns (BridgeOrder memory);

        function confirmFill(
            uint256 orderId,
            address solver,
            uint16 actualFeeBps,
            bytes32 hyperCoreTxHash
        ) external;
    }

    #[derive(Debug)]
    interface IConditionalOrderRegistry {
        function markExecuted(
            uint256 orderId,
            uint128 executionPriceE8,
            bytes32 papertradeTxHash
        ) external;
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignerStatus {
    pub configured: bool,
    pub can_write_on_chain: bool,
    pub solver_address: Option<String>,
    pub chain_id: u64,
    pub auto_filled_on_chain: u64,
    pub auto_executed_on_chain: u64,
    pub last_nonce: Option<u64>,
    pub last_tx_hash: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct FillExecutionOutcome {
    pub elysium_fill_tx_hash: String,
    pub hyper_core_tx_hash: String,
}

struct NoncePipeline {
    next_nonce: Option<u64>,
}

struct SignerTelemetry {
    auto_filled_on_chain: u64,
    auto_executed_on_chain: u64,
    last_nonce: Option<u64>,
    last_tx_hash: Option<String>,
    last_error: Option<String>,
    in_flight_fills: HashSet<u128>,
    in_flight_execs: HashSet<u128>,
}

/// Production Alloy on-chain transaction signer with serialized nonce pipeline
/// for high-frequency 100ms Elysium L2 `confirmFill` and `markExecuted` settlements.
pub struct AlloySettlementExecutor {
    network: NetworkMode,
    chain_id: u64,
    rpc_url: String,
    dry_run: bool,
    min_fill_deadline_buffer_secs: u64,
    fast_bridge_address: Option<Address>,
    order_registry_address: Option<Address>,
    signer: Option<PrivateKeySigner>,
    nonce_lock: Mutex<NoncePipeline>,
    telemetry: RwLock<SignerTelemetry>,
}

impl AlloySettlementExecutor {
    pub fn from_config(config: &EngineConfig) -> Self {
        let signer = config.solver_private_key.as_deref().and_then(|pk| {
            match PrivateKeySigner::from_str(pk) {
                Ok(s) => Some(s),
                Err(err) => {
                    warn!(error = %err, "[AlloySigner] Invalid private key format; write mode disabled");
                    None
                }
            }
        });

        let fast_bridge_address = config
            .fast_bridge_address
            .as_deref()
            .and_then(|a| Address::from_str(a).ok());
        let order_registry_address = config
            .order_registry_address
            .as_deref()
            .and_then(|a| Address::from_str(a).ok());

        Self {
            network: config.network,
            chain_id: config.elysium_chain_id,
            rpc_url: config.elysium_rpc_url.clone(),
            dry_run: config.dry_run,
            min_fill_deadline_buffer_secs: config.min_fill_deadline_buffer_secs,
            fast_bridge_address,
            order_registry_address,
            signer,
            nonce_lock: Mutex::new(NoncePipeline { next_nonce: None }),
            telemetry: RwLock::new(SignerTelemetry {
                auto_filled_on_chain: 0,
                auto_executed_on_chain: 0,
                last_nonce: None,
                last_tx_hash: None,
                last_error: None,
                in_flight_fills: HashSet::new(),
                in_flight_execs: HashSet::new(),
            }),
        }
    }

    pub fn solver_address(&self) -> Option<Address> {
        self.signer.as_ref().map(PrivateKeySigner::address)
    }

    pub fn can_write_on_chain(&self) -> bool {
        self.signer.is_some() && !self.dry_run
    }

    pub fn status(&self) -> SignerStatus {
        let g = self.telemetry.read().expect("signer telemetry lock poisoned");
        SignerStatus {
            configured: self.signer.is_some(),
            can_write_on_chain: self.can_write_on_chain(),
            solver_address: self.solver_address().map(|a| format!("{a:#x}")),
            chain_id: self.chain_id,
            auto_filled_on_chain: g.auto_filled_on_chain,
            auto_executed_on_chain: g.auto_executed_on_chain,
            last_nonce: g.last_nonce,
            last_tx_hash: g.last_tx_hash.clone(),
            last_error: g.last_error.clone(),
        }
    }

    pub fn deterministic_hypercore_ref(
        chain_id: u64,
        order_id: u128,
        request_tx_hash: &str,
    ) -> FixedBytes<32> {
        let seed = format!("netic-rs-hc-fill:{chain_id}:{order_id}:{request_tx_hash}");
        keccak256(seed.as_bytes())
    }

    pub fn encode_confirm_fill_calldata(
        order_id: u128,
        solver: Address,
        actual_fee_bps: u16,
        hyper_core_tx_hash: FixedBytes<32>,
    ) -> Vec<u8> {
        IElysiumFastBridge::confirmFillCall {
            orderId: U256::from(order_id),
            solver,
            actualFeeBps: actual_fee_bps,
            hyperCoreTxHash: hyper_core_tx_hash,
        }
        .abi_encode()
    }

    pub fn encode_mark_executed_calldata(
        order_id: u128,
        execution_price_e8: u128,
        papertrade_tx_hash: FixedBytes<32>,
    ) -> Vec<u8> {
        IConditionalOrderRegistry::markExecutedCall {
            orderId: U256::from(order_id),
            executionPriceE8: execution_price_e8,
            papertradeTxHash: papertrade_tx_hash,
        }
        .abi_encode()
    }

    /// Sends a signed EIP-1559/legacy EVM transaction with a serialized pending-nonce pipeline
    /// so concurrent 100ms settlements never collide on nonces.
    async fn send_signed_call(&self, to: Address, calldata: Vec<u8>) -> Result<String, String> {
        let signer = self
            .signer
            .clone()
            .ok_or_else(|| "Alloy signer not configured".to_string())?;
        let solver_addr = signer.address();
        let rpc_url: reqwest::Url = self
            .rpc_url
            .parse()
            .map_err(|e| format!("Invalid RPC URL: {e}"))?;

        let wallet = EthereumWallet::from(signer);
        let provider = ProviderBuilder::new().wallet(wallet).connect_http(rpc_url);

        let mut nonce_guard = self.nonce_lock.lock().await;
        let nonce = match nonce_guard.next_nonce {
            Some(n) => n,
            None => provider
                .get_transaction_count(solver_addr)
                .pending()
                .await
                .map_err(|e| format!("Failed fetching pending nonce: {e}"))?,
        };

        let tx = TransactionRequest::default()
            .with_to(to)
            .with_chain_id(self.chain_id)
            .with_nonce(nonce)
            .with_input(calldata);

        let pending = match provider.send_transaction(tx).await {
            Ok(p) => {
                nonce_guard.next_nonce = Some(nonce + 1);
                p
            }
            Err(err) => {
                // Reset cached nonce on submission failure so next call re-syncs from chain
                nonce_guard.next_nonce = None;
                return Err(format!("send_transaction failed: {err}"));
            }
        };

        let tx_hash_hex = format!("{:#x}", pending.tx_hash());
        drop(nonce_guard);

        let receipt = pending
            .get_receipt()
            .await
            .map_err(|e| format!("wait receipt failed for {tx_hash_hex}: {e}"))?;

        if !receipt.status() {
            return Err(format!("Transaction reverted on-chain: {tx_hash_hex}"));
        }

        {
            let mut g = self.telemetry.write().expect("signer telemetry lock poisoned");
            g.last_nonce = Some(nonce);
            g.last_tx_hash = Some(tx_hash_hex.clone());
            g.last_error = None;
        }

        Ok(tx_hash_hex)
    }

    /// Reads `ElysiumFastBridge.getOrder(orderId)` on-chain to verify:
    /// 1. status == PENDING (1)
    /// 2. deadline >= now + min_fill_deadline_buffer_secs (SEC-03 anti-refund race guard)
    async fn is_bridge_order_fillable(
        &self,
        bridge_addr: Address,
        order_id: u128,
    ) -> Result<bool, String> {
        let rpc_url: reqwest::Url = self
            .rpc_url
            .parse()
            .map_err(|e| format!("Invalid RPC URL: {e}"))?;
        let provider = ProviderBuilder::new().connect_http(rpc_url);
        let call = IElysiumFastBridge::getOrderCall {
            orderId: U256::from(order_id),
        };
        let tx = TransactionRequest::default()
            .with_to(bridge_addr)
            .with_input(call.abi_encode());
        let raw = provider
            .call(tx)
            .await
            .map_err(|e| format!("getOrder({order_id}) eth_call failed: {e}"))?;
        let decoded = IElysiumFastBridge::getOrderCall::abi_decode_returns(&raw)
            .map_err(|e| format!("getOrder({order_id}) decode failed: {e}"))?;

        if decoded.status != 1 {
            return Ok(false);
        }

        let now_sec = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if decoded.deadline < now_sec.saturating_add(self.min_fill_deadline_buffer_secs) {
            warn!(
                order_id = order_id,
                deadline = decoded.deadline,
                now_sec = now_sec,
                buffer = self.min_fill_deadline_buffer_secs,
                "[AlloySigner] Skipping confirmFill: order deadline inside safety buffer"
            );
            return Ok(false);
        }

        Ok(true)
    }

    /// Verifies an observed `BridgeRequested` order is still PENDING and submits `confirmFill(...)`.
    pub async fn confirm_bridge_fill(
        &self,
        order_id: u128,
        actual_fee_bps: u16,
        request_tx_hash: &str,
    ) -> Result<Option<FillExecutionOutcome>, String> {
        if !self.can_write_on_chain() {
            return Ok(None);
        }
        // SEC-02: Hard-block synthetic fill refs on Mainnet until verified HyperCore settlement receipt is integrated
        if self.network == NetworkMode::Mainnet {
            return Err(
                "SEC-02 GUARD: Refusing synthetic HyperCore fill hash on Mainnet — live HyperCore settlement verification required"
                    .to_string(),
            );
        }
        let Some(bridge_addr) = self.fast_bridge_address else {
            return Ok(None);
        };
        let Some(solver_addr) = self.solver_address() else {
            return Ok(None);
        };

        // Deduplicate concurrent fill attempts for the same orderId
        {
            let mut g = self.telemetry.write().expect("signer telemetry lock poisoned");
            if !g.in_flight_fills.insert(order_id) {
                return Ok(None);
            }
        }

        let res = async {
            if !self.is_bridge_order_fillable(bridge_addr, order_id).await? {
                return Ok(None);
            }

            let hc_ref = Self::deterministic_hypercore_ref(self.chain_id, order_id, request_tx_hash);
            let calldata =
                Self::encode_confirm_fill_calldata(order_id, solver_addr, actual_fee_bps, hc_ref);
            let fill_tx_hash = self.send_signed_call(bridge_addr, calldata).await?;

            {
                let mut g = self.telemetry.write().expect("signer telemetry lock poisoned");
                g.auto_filled_on_chain += 1;
            }

            info!(
                order_id = order_id,
                fill_tx = %fill_tx_hash,
                "[AlloySigner] confirmFill CONFIRMED on Elysium"
            );

            Ok(Some(FillExecutionOutcome {
                elysium_fill_tx_hash: fill_tx_hash,
                hyper_core_tx_hash: format!("{hc_ref:#x}"),
            }))
        }
        .await;

        {
            let mut g = self.telemetry.write().expect("signer telemetry lock poisoned");
            g.in_flight_fills.remove(&order_id);
            if let Err(ref err) = res {
                g.last_error = Some(format!("confirmFill #{order_id}: {err}"));
                error!(order_id = order_id, error = %err, "[AlloySigner] confirmFill failed");
            }
        }

        res
    }

    /// Submits `ConditionalOrderRegistry.markExecuted(...)` when a tracked on-chain TP/SL fires.
    pub async fn mark_order_executed(
        &self,
        order_id: u128,
        execution_price: f64,
        papertrade_tx_hash: &str,
    ) -> Result<Option<String>, String> {
        if !self.can_write_on_chain() {
            return Ok(None);
        }
        let Some(reg_addr) = self.order_registry_address else {
            return Ok(None);
        };

        {
            let mut g = self.telemetry.write().expect("signer telemetry lock poisoned");
            if !g.in_flight_execs.insert(order_id) {
                return Ok(None);
            }
        }

        let res = async {
            let price_e8 = (execution_price * 1e8).round().max(1.0) as u128;
            let pt_hash = FixedBytes::<32>::from_str(papertrade_tx_hash)
                .unwrap_or_else(|_| keccak256(papertrade_tx_hash.as_bytes()));
            let calldata = Self::encode_mark_executed_calldata(order_id, price_e8, pt_hash);
            let exec_tx_hash = self.send_signed_call(reg_addr, calldata).await?;

            {
                let mut g = self.telemetry.write().expect("signer telemetry lock poisoned");
                g.auto_executed_on_chain += 1;
            }

            info!(
                order_id = order_id,
                exec_price = execution_price,
                exec_tx = %exec_tx_hash,
                "[AlloySigner] markExecuted CONFIRMED on Elysium"
            );

            Ok(Some(exec_tx_hash))
        }
        .await;

        {
            let mut g = self.telemetry.write().expect("signer telemetry lock poisoned");
            g.in_flight_execs.remove(&order_id);
            if let Err(ref err) = res {
                g.last_error = Some(format!("markExecuted #{order_id}: {err}"));
                error!(order_id = order_id, error = %err, "[AlloySigner] markExecuted failed");
            }
        }

        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANVIL_TEST_KEY: &str =
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

    #[test]
    fn derives_expected_signer_address_and_respects_dry_run_guard() {
        let mut cfg = EngineConfig::from_env();
        cfg.solver_private_key = Some(ANVIL_TEST_KEY.to_string());
        cfg.dry_run = true;

        let exec_dry = AlloySettlementExecutor::from_config(&cfg);
        assert_eq!(
            exec_dry.solver_address().map(|a| format!("{a:#x}")).as_deref(),
            Some("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266")
        );
        assert!(!exec_dry.can_write_on_chain());

        cfg.dry_run = false;
        let exec_live = AlloySettlementExecutor::from_config(&cfg);
        assert!(exec_live.can_write_on_chain());
    }

    #[test]
    fn encodes_confirm_fill_and_mark_executed_abi_calldata_exactly() {
        let solver: Address = "0x2E72b7c95B0e416939a831f6Ce086005c482F4C8"
            .parse()
            .unwrap();
        let hc_ref = AlloySettlementExecutor::deterministic_hypercore_ref(
            99_801,
            42,
            "0x1234",
        );

        let fill_calldata =
            AlloySettlementExecutor::encode_confirm_fill_calldata(42, solver, 15, hc_ref);
        // 4-byte selector + 4 * 32-byte ABI words = 132 bytes
        assert_eq!(fill_calldata.len(), 132);
        let expected_fill_sel =
            &keccak256(b"confirmFill(uint256,address,uint16,bytes32)")[..4];
        assert_eq!(&fill_calldata[..4], expected_fill_sel);

        let exec_calldata = AlloySettlementExecutor::encode_mark_executed_calldata(
            7,
            9_650_000_000_000,
            hc_ref,
        );
        // 4-byte selector + 3 * 32-byte ABI words = 100 bytes
        assert_eq!(exec_calldata.len(), 100);
        let expected_exec_sel =
            &keccak256(b"markExecuted(uint256,uint128,bytes32)")[..4];
        assert_eq!(&exec_calldata[..4], expected_exec_sel);
    }

    #[tokio::test]
    async fn blocks_synthetic_confirm_fill_on_mainnet() {
        let mut cfg = EngineConfig::from_env();
        cfg.network = NetworkMode::Mainnet;
        cfg.dry_run = false;
        cfg.solver_private_key = Some(ANVIL_TEST_KEY.to_string());
        cfg.fast_bridge_address = Some("0xfed336e864f0be654c834d4a05715b1454a12ff1".to_string());

        let exec = AlloySettlementExecutor::from_config(&cfg);
        let err = exec
            .confirm_bridge_fill(1, 15, "0x1234")
            .await
            .unwrap_err();
        assert!(err.contains("SEC-02 GUARD"));
    }
}
