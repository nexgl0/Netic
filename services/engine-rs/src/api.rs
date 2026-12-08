use crate::bridge::{BridgeQuoteRequest, BridgeSolver, SubmitBridgeOrderRequest};
use crate::config::EngineConfig;
use crate::feed::HyperliquidFeed;
use crate::keeper::{CreateOrderInput, OrderKeeper};
use crate::math::{
    compute_liquidation_metrics, compute_paper_mint, simulate_papertrade_close,
    CloseSimulationInput,
};
use crate::signer::AlloySettlementExecutor;
use crate::watcher::ElysiumRpcWatcher;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::stream::Stream;
use serde::Deserialize;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::sync::Arc;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use tower_http::cors::{AllowOrigin, CorsLayer};

const MAX_REQUEST_BODY_BYTES: usize = 64 * 1024; // 64 KB hard DoS cap

#[derive(Clone)]
pub struct AppState {
    pub config: EngineConfig,
    pub feed: Arc<HyperliquidFeed>,
    pub bridge: Arc<BridgeSolver>,
    pub keeper: Arc<OrderKeeper>,
    pub watcher: Arc<ElysiumRpcWatcher>,
    pub executor: Arc<AlloySettlementExecutor>,
}

#[derive(Debug, Deserialize)]
pub struct BridgeOrdersQuery {
    pub tx: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateCloseRequest {
    #[serde(flatten)]
    pub sim: CloseSimulationInput,
    pub current_paper_supply: Option<f64>,
    pub tracked_lp_usd: Option<f64>,
    pub insolvent_hours: Option<f64>,
}

fn check_write_auth(headers: &HeaderMap, expected_token: Option<&str>) -> bool {
    let Some(token) = expected_token else {
        return true;
    };
    if let Some(val) = headers.get("x-api-key").and_then(|h| h.to_str().ok()) {
        if val == token {
            return true;
        }
    }
    if let Some(val) = headers.get("authorization").and_then(|h| h.to_str().ok()) {
        if val == format!("Bearer {token}") {
            return true;
        }
    }
    false
}

pub fn build_router(state: AppState) -> Router {
    let allowed: Vec<HeaderValue> = state
        .config
        .allowed_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed))
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            HeaderName::from_static("content-type"),
            HeaderName::from_static("authorization"),
            HeaderName::from_static("x-api-key"),
            HeaderName::from_static("x-user-address"),
        ]);

    Router::new()
        .route("/api/health", get(health))
        .route("/api/markets", get(markets))
        .route("/api/risk", get(risk))
        .route("/api/bridge/quote", post(bridge_quote))
        .route("/api/bridge/orders", get(list_bridge_orders).post(submit_bridge_order))
        .route("/api/orders", get(list_orders).post(create_order))
        .route("/api/orders/:id", delete(cancel_order))
        .route("/api/simulate/close", post(simulate_close))
        .route("/api/stream", get(stream_bbo))
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BODY_BYTES))
        .layer(cors)
        .with_state(state)
}

async fn health(State(st): State<AppState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "service": "netic-engine-rs",
        "runtime": "rust-tokio-axum",
        "network": st.config.network,
        "dryRun": st.config.dry_run,
        "builderAddress": st.config.builder_address,
        "chains": {
            "elysium": {
                "id": st.config.elysium_chain_id,
                "rpcUrl": st.config.elysium_rpc_url,
                "blockTimeMs": 100
            },
            "hyperEvm": {
                "id": st.config.hyper_evm_chain_id,
                "rpcUrl": st.config.hyper_evm_rpc_url,
                "blockTimeMs": 1000
            }
        },
        "watcher": st.watcher.status(),
        "signer": st.executor.status()
    }))
}

async fn markets(State(st): State<AppState>) -> Json<Value> {
    Json(json!({
        "ticks": st.feed.all_ticks(),
        "activeCurve": "standard"
    }))
}

async fn risk(State(st): State<AppState>) -> Json<Value> {
    Json(json!({
        "telemetry": {
            "activePayoutCurve": "standard",
            "lpHealth": {
                "isQueueActive": false,
                "lpBankrollAvailableUsd": 4_990_000.0
            },
            "lpBuckets": {
                "treasuryUsd": 4_990_000.0,
                "sideBucketUsd": 0.0,
                "totalQueuedUsd": 0.0,
                "trackedLpUsd": 4_990_000.0
            },
            "alerts": []
        },
        "solverInventory": st.bridge.inventory(),
        "watcher": st.watcher.status(),
        "signer": st.executor.status()
    }))
}

async fn bridge_quote(
    State(st): State<AppState>,
    Json(req): Json<BridgeQuoteRequest>,
) -> Json<Value> {
    Json(json!(st.bridge.quote(&req)))
}

async fn list_bridge_orders(
    State(st): State<AppState>,
    Query(q): Query<BridgeOrdersQuery>,
) -> Json<Value> {
    if let Some(tx) = q.tx {
        return Json(json!({
            "order": st.bridge.find_by_elysium_tx_hash(&tx),
            "watcher": st.watcher.status()
        }));
    }
    Json(json!({
        "orders": st.bridge.list_orders(),
        "inventory": st.bridge.inventory(),
        "watcher": st.watcher.status(),
        "signer": st.executor.status()
    }))
}

async fn submit_bridge_order(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SubmitBridgeOrderRequest>,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    if !check_write_auth(&headers, st.config.api_auth_token.as_deref()) {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Unauthorized: valid API key required" })),
        ));
    }
    match st.bridge.submit_order(req) {
        Ok(order) => Ok((StatusCode::CREATED, Json(json!({ "order": order })))),
        Err(err) => Err((StatusCode::BAD_REQUEST, Json(json!({ "error": err })))),
    }
}

async fn list_orders(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "orders": st.keeper.list_orders() }))
}

async fn create_order(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateOrderInput>,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    if !check_write_auth(&headers, st.config.api_auth_token.as_deref()) {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Unauthorized: valid API key required" })),
        ));
    }
    match st.keeper.create_order(req) {
        Ok(order) => Ok((StatusCode::CREATED, Json(json!({ "order": order })))),
        Err(err) => Err((StatusCode::BAD_REQUEST, Json(json!({ "error": err })))),
    }
}

async fn cancel_order(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> (StatusCode, Json<Value>) {
    if !check_write_auth(&headers, st.config.api_auth_token.as_deref()) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Unauthorized: valid API key required" })),
        );
    }
    let Some(requester) = headers
        .get("x-user-address")
        .and_then(|h| h.to_str().ok())
        .filter(|s| s.starts_with("0x"))
    else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing X-User-Address ownership header" })),
        );
    };

    let cancelled = st.keeper.cancel_order_for_user(&id, Some(requester));
    let status = if cancelled {
        StatusCode::OK
    } else {
        StatusCode::FORBIDDEN
    };
    (status, Json(json!({ "cancelled": cancelled, "id": id })))
}

async fn simulate_close(Json(req): Json<SimulateCloseRequest>) -> Json<Value> {
    let close = simulate_papertrade_close(&req.sim);
    let liquidation = compute_liquidation_metrics(
        req.sim.entry_price,
        req.sim.is_long,
        req.sim.margin_usd,
        req.sim.leverage,
    );
    let paper_mint = if !close.is_win && close.paper_mint_basis_usd > 0.0 {
        Some(compute_paper_mint(
            req.current_paper_supply.unwrap_or(10_000_000.0),
            close.paper_mint_basis_usd,
            req.tracked_lp_usd.unwrap_or(-150_000.0),
            req.insolvent_hours.unwrap_or(24.0) * 3600.0,
        ))
    } else {
        None
    };

    Json(json!({
        "close": close,
        "liquidation": liquidation,
        "paperMint": paper_mint
    }))
}

async fn stream_bbo(
    State(st): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = st.feed.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|item| match item {
        Ok(tick) => {
            let payload = serde_json::to_string(&tick).unwrap_or_else(|_| "{}".to_string());
            Some(Ok(Event::default().event("bbo").data(payload)))
        }
        Err(_) => None,
    });

    Sse::new(stream).keep_alive(KeepAlive::default())
}
