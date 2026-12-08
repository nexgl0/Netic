use serde::Serialize;
use std::env;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkMode {
    Testnet,
    Mainnet,
}

#[derive(Clone)]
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
    /// Private key for on-chain confirmFill / markExecuted (redacted in Debug output).
    pub solver_private_key: Option<String>,
    pub solver_fee_bps: u16,
    pub min_bridge_usdc: f64,
    pub max_order_usdc: f64,
    pub dry_run: bool,
    pub watcher_poll_ms: u64,
    pub feed_poll_ms: u64,
    pub allowed_origins: Vec<String>,
    pub api_auth_token: Option<String>,
    pub min_fill_deadline_buffer_secs: u64,
}

impl std::fmt::Debug for EngineConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EngineConfig")
            .field("network", &self.network)
            .field("port", &self.port)
            .field("elysium_chain_id", &self.elysium_chain_id)
            .field("elysium_rpc_url", &self.elysium_rpc_url)
            .field("builder_address", &self.builder_address)
            .field("fast_bridge_address", &self.fast_bridge_address)
            .field("order_registry_address", &self.order_registry_address)
            .field("has_solver_private_key", &self.solver_private_key.is_some())
            .field("dry_run", &self.dry_run)
            .finish()
    }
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

fn parse_optional_private_key(keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Ok(val) = env::var(key) {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                continue;
            }
            let normalized = if trimmed.starts_with("0x") {
                trimmed.to_string()
            } else {
                format!("0x{trimmed}")
            };
            if normalized.len() == 66 {
                return Some(normalized);
            }
        }
    }
    None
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
                    // Always default market BBO oracle to Hyperliquid Mainnet for 1:1 parity
                    // with app.hyperliquid.xyz (overridable via HYPERLIQUID_API_URL).
                    "https://api.hyperliquid.xyz",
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

        let allowed_origins = env::var("ALLOWED_ORIGINS")
            .unwrap_or_else(|_| "http://localhost:5173,http://127.0.0.1:5173".to_string())
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let api_auth_token = env::var("SOLVER_API_AUTH_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let min_fill_deadline_buffer_secs = env::var("SOLVER_MIN_DEADLINE_BUFFER_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(120);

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
            solver_private_key: parse_optional_private_key(&[
                "SOLVER_PRIVATE_KEY",
                "ATTESTOR_PRIVATE_KEY",
                "KEEPER_PRIVATE_KEY",
                "DEPLOYER_PRIVATE_KEY",
            ]),
            solver_fee_bps,
            min_bridge_usdc,
            max_order_usdc,
            dry_run,
            watcher_poll_ms,
            feed_poll_ms,
            allowed_origins,
            api_auth_token,
            min_fill_deadline_buffer_secs,
        }
    }
}
