# `netic-engine` (Rust 100ms Solver & Keeper Engine)

Zero-GC-pause, memory-safe Rust backend engine for **Netic** — designed to protect real trader funds on 100ms **Elysium L2** blocks and **1000× Papertrade** positions where a Node.js garbage-collection pause could delay a Safe Stop-Loss past Papertrade's `~5 bps` hard-bust buffer.

## Why Rust Here?

- **Deterministic Latency**: No GC pauses between receiving a Hyperliquid BBO tick and firing `OrderKeeper::on_bbo_tick`.
- **Alloy On-Chain Signer & Serialized Nonce Pipeline**: `src/signer.rs` uses `alloy` (`PrivateKeySigner` + `sol!` ABI codegen + `tokio::sync::Mutex` pending-nonce tracking + in-flight deduplication) to safely sign and broadcast `ElysiumFastBridge.confirmFill(...)` and `ConditionalOrderRegistry.markExecuted(...)` on 100ms Elysium blocks without nonce collisions.
- **Exact Papertrade Set 2 Math Parity**: `src/math.rs` mirrors `@epb/sdk` (`0.2 bps` deadband, Standard & Off-hours asymmetric impact curves, `~5 bps` hard-bust buffer, `$PAPER` 3-day `5×` insolvency mint curve).
- **Drop-In API Compatibility**: Exposes the same REST & SSE contract (`/api/health`, `/api/markets`, `/api/risk`, `/api/bridge/quote`, `/api/bridge/orders`, `/api/orders`, `/api/orders/:id`, `/api/simulate/close`, `/api/stream`) so `apps/web` switches to Rust with zero UI changes.
- **Zero Native OpenSSL Dependencies**: Uses pure-Rust `rustls-tls` for clean builds on Windows, macOS, Linux, and slim Docker containers.

## Local Development

```powershell
# 1. Install Rust toolchain (if not yet installed): https://rustup.rs
winget install Rustlang.Rustup

# 2. Run all unit tests
cd services/engine-rs
cargo test

# 3. Run release server (reads root .env automatically)
cargo run --release
```

## Docker Production Build

```bash
docker build -t netic-engine ./services/engine-rs
docker run --rm -p 8787:8787 --env-file .env netic-engine
```
