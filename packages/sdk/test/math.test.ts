import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  simulatePapertradeClose,
  computeHoldbackFraction,
  computeLiquidationMetrics,
  computePaperMint,
  computeInsolvencyMultiplier,
  evaluateLpHealth,
  INSOLVENCY_RAMP_SECONDS,
  STAKER_REWARD_LP_CAP_USD
} from "../src/index.js";

describe("Papertrade Contract Set 2 — Asymmetric Impact PnL", () => {
  it("matches official docs benchmark for BTC 1% move (~88% kept before fees)", () => {
    const res = simulatePapertradeClose({
      market: "BTC",
      isLong: true,
      entryPrice: 100_000,
      exitPrice: 101_000, // +1.00% = 100 bps
      marginUsd: 1_000,
      leverage: 100, // $100k notional -> $1,000 raw PnL
      curveMode: "standard",
      useBuilderCode: true
    });

    assert.equal(res.isWin, true);
    assert.ok(
      res.effectiveKeepRatioBeforeFees > 0.875 && res.effectiveKeepRatioBeforeFees < 0.89,
      `Expected ~88% keep before fees, got ${(res.effectiveKeepRatioBeforeFees * 100).toFixed(2)}%`
    );
    // Win fee 2% + Builder fee 0.5% = 2.5% off scaled gain
    assert.ok(Math.abs(res.netTraderPnlUsd - res.scaledPnlUsd * 0.975) < 1e-6);
  });

  it("matches official docs benchmark for BTC 0.1% move (~74% kept before fees)", () => {
    const res = simulatePapertradeClose({
      market: "BTC",
      isLong: true,
      entryPrice: 100_000,
      exitPrice: 100_100, // +0.10% = 10 bps
      marginUsd: 1_000,
      leverage: 1000,
      curveMode: "standard",
      useBuilderCode: false
    });

    assert.ok(
      res.effectiveKeepRatioBeforeFees > 0.73 && res.effectiveKeepRatioBeforeFees < 0.75,
      `Expected ~74% keep before fees, got ${(res.effectiveKeepRatioBeforeFees * 100).toFixed(2)}%`
    );
  });

  it("zeroes gains inside the 0.2 bps jitter deadband", () => {
    const res = simulatePapertradeClose({
      market: "BTC",
      isLong: true,
      entryPrice: 100_000,
      exitPrice: 100_001.5, // 0.15 bps < 0.2 bps deadband
      marginUsd: 1_000,
      leverage: 500
    });
    assert.equal(res.netTraderPnlUsd, 0);
  });

  it("applies stronger holdback on off-hours curve than standard curve at 4 bps move", () => {
    const stdHb = computeHoldbackFraction(4 / 10_000, "standard");
    const offHb = computeHoldbackFraction(4 / 10_000, "off-hours");
    assert.ok(stdHb > 0 && offHb > stdHb, "Off-hours holdback must exceed standard holdback");
    // Standard max holdback ~1.2 bps at 3.4 bps; off-hours max ~2 bps at 4.2 bps
    const stdPeakBps = computeHoldbackFraction(3.4 / 10_000, "standard") * 10_000;
    const offPeakBps = computeHoldbackFraction(4.2 / 10_000, "off-hours") * 10_000;
    assert.ok(stdPeakBps > 1.1 && stdPeakBps < 1.3);
    assert.ok(offPeakBps > 1.9 && offPeakBps < 2.15);
  });

  it("never charges extra on top of losing close and waives LP fee when queue is active", () => {
    const resQueued = simulatePapertradeClose({
      market: "ETH",
      isLong: true,
      entryPrice: 3_000,
      exitPrice: 2_997, // -0.1%
      marginUsd: 500,
      leverage: 100, // $50k notional -> -$50 loss
      queueEmpty: false
    });
    assert.equal(resQueued.netTraderPnlUsd, -50);
    assert.equal(resQueued.protocolFeeUsd, 0);
    assert.equal(resQueued.builderFeeUsd, 0);
    assert.equal(resQueued.paperMintBasisUsd, 50);
  });
});

describe("Papertrade Hard-Bust Liquidation Buffer", () => {
  it("shows ~0.052% bust distance at 1000x leverage and salvages nearly half of margin before bust", () => {
    const liq = computeLiquidationMetrics(100_000, true, 1_000, 1000);
    assert.ok(liq.bustDistancePct > 0.05 && liq.bustDistancePct < 0.055);
    assert.ok(liq.salvageableEquityJustBeforeBustUsd > 450 && liq.salvageableEquityJustBeforeBustUsd < 500);
    assert.ok(liq.recommendedSafeSlPrice > liq.bustPrice, "Safe SL for long must be above bust price");
  });
});

describe("Papertrade Contract Set 2 — $PAPER Mint Curve & Solvency", () => {
  it("mints ~0.110% of supply per $1M basis when solvent and ramps insolvency bonus 1x -> 5x over 3 days", () => {
    const solvent = computePaperMint({
      currentSupply: 1_000_000,
      lossBasisUsd: 1_000_000,
      trackedLpUsdBefore: 500_000,
      insolventDurationSeconds: 0
    });
    assert.equal(solvent.insolvencyMultiplier, 1);
    assert.ok(solvent.mintedPaper > 1_090 && solvent.mintedPaper < 1_115);

    const day3Mult = computeInsolvencyMultiplier(-100_000, INSOLVENCY_RAMP_SECONDS);
    assert.equal(day3Mult, 5);

    const underwater = computePaperMint({
      currentSupply: 1_000_000,
      lossBasisUsd: 200_000,
      trackedLpUsdBefore: -50_000, // Only $50k refills below zero -> counts 5x; remaining $150k counts 1x
      insolventDurationSeconds: INSOLVENCY_RAMP_SECONDS
    });
    assert.equal(underwater.gBelowZeroUsd, 50_000);
    assert.equal(underwater.effectiveBasisUsd, 200_000 + 4 * 50_000); // 400,000
  });

  it("enforces lpBankrollAvailable = 0 while queue is non-empty and sweeps overflow above $5M", () => {
    const queued = evaluateLpHealth({
      treasuryUsd: 1_000_000,
      userAvailableBalancesUsd: 400_000,
      lockedOpenMarginUsd: 200_000,
      accruedUnpaidFeesUsd: 10_000,
      sideBucketUsd: 150_000,
      totalQueuedUsd: 300_000,
      trackedLpUsd: -120_000,
      insolventSinceTs: 1_760_000_000
    });
    assert.equal(queued.lpBankrollAvailableUsd, 0);
    assert.equal(queued.isQueueActive, true);
    assert.equal(queued.isUnderwater, true);

    const overflow = evaluateLpHealth({
      treasuryUsd: 8_000_000,
      userAvailableBalancesUsd: 1_000_000,
      lockedOpenMarginUsd: 500_000,
      accruedUnpaidFeesUsd: 0,
      sideBucketUsd: 0,
      totalQueuedUsd: 0,
      trackedLpUsd: STAKER_REWARD_LP_CAP_USD + 420_000,
      insolventSinceTs: null
    });
    assert.equal(overflow.stakerOverflowSweepableUsd, 420_000);
    assert.equal(overflow.isQueueActive, false);
  });
});
