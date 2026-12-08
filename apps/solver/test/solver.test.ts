import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { BridgeSolverService } from "../src/services/bridgeSolver.js";
import { HyperliquidFeed } from "../src/services/hyperliquidFeed.js";
import { OrderKeeperService } from "../src/services/orderKeeper.js";
import { RiskMonitorService } from "../src/services/riskMonitor.js";

describe("EPB Solver & Keeper Backend Services", () => {
  it("quotes fast bridge orders and enforces Papertrade 10 USDC minimum floor", () => {
    const cfg = loadConfig({ EPB_NETWORK: "testnet", SOLVER_FEE_BPS: "15", SOLVER_DRY_RUN: "false" });
    const solver = new BridgeSolverService(cfg);

    const tooSmall = solver.quote({ grossUsdc: 10.0, isFirstDeposit: true });
    assert.equal(tooSmall.meetsMinimum, false);

    const valid = solver.quote({ grossUsdc: 1000, isFirstDeposit: false });
    assert.equal(valid.meetsMinimum, true);
    assert.equal(valid.feeUsdc, 1.5);
    assert.equal(valid.estimatedNetTradingBalanceUsdc, 998.5);
    assert.equal(valid.instantEtaSeconds, 4);

    const order = solver.submitOrder({
      user: "0x1111111111111111111111111111111111111111",
      hyperCoreDepositProxy: "0x2222222222222222222222222222222222222222",
      grossUsdc: 1000
    });
    assert.equal(order.state, "FILLING_HYPERCORE");
    solver.markFilled(order.orderId, "0xabc123");
    assert.equal(solver.listOrders()[0].state, "FILLED");
  });

  it("blocks Stop-Loss inside Papertrade bust zone and executes valid SL on live BBO tick", () => {
    const keeper = new OrderKeeperService();
    assert.throws(
      () =>
        keeper.createOrder({
          user: "0x1111111111111111111111111111111111111111",
          market: "BTC",
          isLong: true,
          kind: "STOP_LOSS",
          positionId: "POS-1",
          triggerPrice: 99_940,
          bustPrice: 99_948
        }),
      /hard-bust price/
    );

    const sl = keeper.createOrder({
      user: "0x1111111111111111111111111111111111111111",
      market: "BTC",
      isLong: true,
      kind: "STOP_LOSS",
      positionId: "POS-1",
      triggerPrice: 99_960,
      bustPrice: 99_948
    });

    const executed = keeper.onBboTick({
      symbol: "BTC",
      bid: 99_958,
      ask: 99_960,
      mid: 99_959,
      spreadBps: 0.2,
      source: "simulated-fallback",
      updatedAt: Date.now()
    });

    assert.equal(executed.length, 1);
    assert.equal(executed[0].id, sl.id);
    assert.equal(executed[0].state, "EXECUTED");
  });

  it("raises risk alerts when BBO spread widens or payout queue activates", () => {
    const feed = new HyperliquidFeed("https://api.hyperliquid-testnet.xyz", false);
    const risk = new RiskMonitorService();
    risk.setLpState({ totalQueuedUsd: 250_000, sideBucketUsd: 80_000, trackedLpUsd: -90_000 });
    feed.setTick({
      symbol: "BTC",
      bid: 96_000,
      ask: 96_040,
      mid: 96_020,
      spreadBps: 4.16,
      source: "simulated-fallback",
      updatedAt: Date.now()
    });

    const telemetry = risk.getTelemetry(feed.getAllTicks());
    assert.equal(telemetry.lpHealth.isQueueActive, true);
    assert.equal(telemetry.lpHealth.lpBankrollAvailableUsd, 0);
    assert.ok(telemetry.alerts.some((a) => a.code === "BBO_SPREAD_WIDE_BTC"));
    assert.ok(telemetry.alerts.some((a) => a.code === "PAYOUT_QUEUE_ACTIVE"));
  });

  it("syncs on-chain bridge intents & conditional orders cleanly without duplicating API placeholders", () => {
    const cfg = loadConfig({ EPB_NETWORK: "testnet", SOLVER_FEE_BPS: "15", SOLVER_DRY_RUN: "false" });
    const solver = new BridgeSolverService(cfg);
    const txHash = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";

    // Frontend posts placeholder first, then on-chain watcher promotes it cleanly
    const placeholder = solver.submitOrder({
      user: "0x1111111111111111111111111111111111111111",
      hyperCoreDepositProxy: "0x2222222222222222222222222222222222222222",
      grossUsdc: 250,
      elysiumTxHash: txHash
    });
    assert.equal(placeholder.source, "API");

    const promoted = solver.upsertOnChainOrder({
      onChainOrderId: "42",
      user: "0x1111111111111111111111111111111111111111",
      hyperCoreDepositProxy: "0x2222222222222222222222222222222222222222",
      grossUsdc: 250,
      maxFeeBps: 20,
      elysiumTxHash: txHash
    });
    assert.equal(promoted.orderId, "CHAIN-42");
    assert.equal(solver.listOrders().length, 1);

    solver.markFilled(promoted.orderId, "0xhcf001", "0xfilltx01");
    const found = solver.findByElysiumTxHash(txHash);
    assert.equal(found?.state, "FILLED");
    assert.equal(found?.elysiumFillTxHash, "0xfilltx01");

    // Conditional order sync + cancel
    const keeper = new OrderKeeperService();
    const synced = keeper.syncOnChainOrder({
      onChainOrderId: "7",
      user: "0x1111111111111111111111111111111111111111",
      market: "ETH",
      isLong: false,
      kind: "TAKE_PROFIT",
      positionId: "2279",
      triggerPrice: 2800,
      elysiumCreateTxHash: txHash
    });
    assert.equal(synced.onChainOrderId, "7");
    // SEC-01 regression: another wallet cannot cancel a user's order
    assert.equal(
      keeper.cancelOrder(synced.id, "0x9999999999999999999999999999999999999999"),
      false
    );
    assert.equal(keeper.listOrders()[0].state, "ACTIVE");
    assert.equal(keeper.markOnChainCancelled("7"), true);
    assert.equal(keeper.listOrders()[0].state, "CANCELLED");
  });
});
