# Netic

Non-custodial **100ms Liquidity Rail & 1000× Perp Terminal** built on **Elysium L2 (`99901` / Testnet `99801`)**, bridging traders into **Papertrade Contract Set 2 (`HyperEVM 999`)** and **Hyperliquid HyperCore**.

- Architecture & Math Specification: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- Mainnet Launch Runbook: [docs/MAINNET_RUNBOOK.md](./docs/MAINNET_RUNBOOK.md)

## Live Elysium Testnet (`99801`) Deployments

| Contract | Address |
|---|---|
| `MockUSDC` | `0xa3dea8d18052f0e0f3f4ccb28ab9acc77af3895c` |
| `ElysiumFastBridge` | `0xfed336e864f0be654c834d4a05715b1454a12ff1` |
| `ConditionalOrderRegistry` | `0x49207c97cc9592c9ce06678b4e6f79f63c59325b` |
| `BuilderFeeTracker` | `0x064308729d3502bc89b35accfda4635b9d309a1f` |

## Workspace Structure

- `contracts/` — Solidity `0.8.24` smart contracts (`ElysiumFastBridge`, `ConditionalOrderRegistry`, `BuilderFeeTracker`, `MockUSDC`), EVM test suite, Elysium Testnet/Mainnet deploy scripts, mainnet preflight CLI, and Papertrade builder fee claim CLI.
- `packages/sdk/` — Shared TypeScript SDK (`@epb/sdk`) implementing Papertrade Contract Set 2 exact math:
  - Asymmetric Impact PnL (`0.2 bps` deadband, Standard & Off-hours holdback curves, `2%` win fee, `0.5%` builder fee)
  - Hard-Bust Liquidation buffer (`~5 bps`) & Safe-SL calculator
  - Exponential `$PAPER` mint curve (`c ≈ 1.101e-9`) & 3-day up-to-`5×` insolvency bonus
  - 3-Bucket Martingaler LP solvency model (`treasury`, `sideBucket`, FIFO payout queue, `$5M` overflow cap)
  - EIP-712 typed-data builders (`RegisterSessionKey`, `OpenPosition`, `ClosePosition`) & CREATE2 proxy helper
- `apps/solver/` — TypeScript Fast-Bridge Solver, live Elysium L2 `viem` event watcher & auto-`confirmFill` solver, Hyperliquid BBO feed, 100ms Conditional Order Keeper (`markExecuted`), Papertrade Contract Set 2 HyperEVM reader & relayer gateway, LP risk monitor, and REST/SSE API (`:8787`).
- `services/engine-rs/` — Zero-GC-pause **Rust (`tokio` + `axum` + `reqwest/rustls`)** drop-in Solver & 100ms Order Keeper engine with exact Papertrade Contract Set 2 math parity, Elysium JSON-RPC event watcher, SSE BBO fanout, and slim multi-stage `Dockerfile`.
- `apps/web/` — React + Vite + TypeScript Trading Terminal (`Trade`, `Wallet`, `Dashboard`, `Docs`), live Hyperliquid candlestick chart, 1-click Fast-Bridge Deposit & multi-chain Withdraw modals, 24h Session Key, and on-chain TP/SL management (`:5173`).

## Quick Start

```bash
# 1. Install dependencies (on Windows PowerShell, use npm.cmd if scripts are restricted)
npm install

# 2. Build & test all workspaces (SDK, Solidity contracts, Solver, Web)
npm run build
npm test

# 3. Configure environment and run locally
cp .env.example .env
npm run dev:solver
npm run dev:web
```

## Mainnet Preflight & Deployment

```bash
# Check live Elysium Mainnet (99901), HyperEVM Mainnet (999) & Papertrade Builder status
npm run mainnet:preflight

# Deploy to Elysium Mainnet (requires real ELYSIUM_MAINNET_USDC_ADDRESS & >= 0.1 HYPE)
npm run deploy:mainnet -- --confirm-mainnet

# Check / claim accrued Papertrade Builder fees (0.5% PnL) on HyperEVM 999
npm run builder:claim
```
