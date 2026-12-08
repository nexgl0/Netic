mod api;
mod bridge;
mod config;
mod feed;
mod keeper;
mod math;
mod signer;
mod watcher;

use api::{build_router, AppState};
use bridge::BridgeSolver;
use config::EngineConfig;
use feed::HyperliquidFeed;
use keeper::OrderKeeper;
use signer::AlloySettlementExecutor;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;
use tracing::info;
use watcher::ElysiumRpcWatcher;

#[tokio::main]
async fn main() {
    // Load root .env if present (never prints secrets)
    let _ = dotenvy::dotenv();

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "netic_engine=info,tower_http=warn".into()),
        )
        .init();

    let config = EngineConfig::from_env();
    let bridge = Arc::new(BridgeSolver::new(config.clone()));
    let keeper = Arc::new(OrderKeeper::new());
    let feed = Arc::new(HyperliquidFeed::new(&config.hyperliquid_api_url));
    let executor = Arc::new(AlloySettlementExecutor::from_config(&config));
    let watcher = Arc::new(ElysiumRpcWatcher::new(
        config.clone(),
        Arc::clone(&bridge),
        Arc::clone(&keeper),
        Arc::clone(&executor),
    ));

    Arc::clone(&feed).spawn_polling(
        Arc::clone(&keeper),
        Arc::clone(&executor),
        config.feed_poll_ms,
    );
    Arc::clone(&watcher).spawn_polling(config.watcher_poll_ms);

    let port = config.port;
    let signer_status = executor.status();
    let state = AppState {
        config: config.clone(),
        feed,
        bridge,
        keeper,
        watcher,
        executor,
    };

    let app = build_router(state);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");

    info!(
        port = port,
        network = ?config.network,
        dry_run = config.dry_run,
        elysium_chain_id = config.elysium_chain_id,
        solver_address = ?signer_status.solver_address,
        can_write_on_chain = signer_status.can_write_on_chain,
        "[Netic Rust Engine] Listening on http://0.0.0.0:{}",
        port
    );

    axum::serve(listener, app)
        .await
        .expect("axum server error");
}
