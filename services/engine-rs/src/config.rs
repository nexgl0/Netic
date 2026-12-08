use serde::Serialize;
use std::env;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkMode {
    Testnet,
    Mainnet,
}

#[derive(Debug, Clone)]
pub struct EngineConfig {
    pub network: NetworkMode,
    pub port: u16,
    pub elysium_chain_id: u64,
    pub elysium_rpc_url: String,
    pub hyper_evm_chain_id: u64,
    pub hyper_evm_rpc_url: String,
    pub hyperliquid_api_url: String,
    pub builder_address: String,
    pub fast_bridge_address: Option<String>,
    pub order_registry_address: Option<String>,
    pub solver_fee_bps: u16,
    pub min_bridge_usdc: f64,
    pub max_order_usdc: f64,
    pub dry_run: bool,
    pub watcher_poll_ms: u64,
    pub feed_poll_ms: u64,
}

const ZERO_ADDRESS: &str = "0x0000000000000000000000000000000000000000";

fn parse_optional_address(key: &str) -> Option<String> {
    let val = env::var(key).ok()?;
    let trimmed = val.trim();
    if trimmed.len() == 42
        && trimmed.starts_with("0x")
        && !trimmed.eq_ignore_ascii_case(ZERO_ADDRESS)
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

impl EngineConfig {
    pub fn from_env() -> Self {
        let network = match env::var("EPB_NETWORK").as_deref() {
            Ok("mainnet") => NetworkMode::Mainnet,
            _ => NetworkMode::Testnet,
        };

        let (elysium_chain_id, default_elysium_rpc, hyper_evm_chain_id, default_hyperevm_rpc, default_hl_api) =
            match network {
                NetworkMode::Mainnet => (
                    99_901,
                    "https://rpc.elysium.kinetiq.xyz",
                    999,
                    "https://rpc.hyperliquid.xyz/evm",
                    "https://api.hyperliquid.xyz",
                ),
                NetworkMode::Testnet => (
                    99_801,
                    "https://testnet-rpc.elysium.kinetiq.xyz",
                    998,
                    "https://rpc.hyperliquid-testnet.xyz/evm",
                    "https://api.hyperliquid-testnet.xyz",
                ),
            };

        let port = env::var("ENGINE_PORT")
            .or_else(|_| env::var("SOLVER_PORT"))
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(8787);

        let solver_fee_bps = env::var("SOLVER_FEE_BPS")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(15);

        let min_bridge_usdc = env::var("SOLVER_MIN_USDC")
            .ok()
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(10.0);

        let max_order_usdc = env::var("SOLVER_MAX_ORDER_USDC")
            .ok()
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(25_000.0);

        let dry_run = env::var("SOLVER_DRY_RUN").as_deref() != Ok("false");

        let watcher_poll_ms = env::var("SOLVER_WATCHER_POLL_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(1500);

        let feed_poll_ms = env::var("FEED_POLL_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(500);

        Self {
            network,
            port,
            elysium_chain_id,
            elysium_rpc_url: env::var("ELYSIUM_RPC_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| default_elysium_rpc.to_string()),
            hyper_evm_chain_id,
            hyper_evm_rpc_url: env::var("HYPEREVM_RPC_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| default_hyperevm_rpc.to_string()),
            hyperliquid_api_url: env::var("HYPERLIQUID_API_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| default_hl_api.to_string()),
            builder_address: parse_optional_address("PAPERTRADE_BUILDER_ADDRESS")
                .unwrap_or_else(|| "0x000000000000000000000000000000000000b01d".to_string()),
            fast_bridge_address: parse_optional_address("ELYSIUM_FAST_BRIDGE_ADDRESS"),
            order_registry_address: parse_optional_address("ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS"),
            solver_fee_bps,
            min_bridge_usdc,
            max_order_usdc,
            dry_run,
            watcher_poll_ms,
            feed_poll_ms,
        }
    }
}
