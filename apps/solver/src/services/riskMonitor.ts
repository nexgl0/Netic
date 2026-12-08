import {
  computeInsolvencyMultiplier,
  evaluateLpHealth,
  STAKER_REWARD_LP_CAP_USD,
  type LpBucketState,
  type LpHealthSnapshot,
  type PayoutCurveMode
} from "@epb/sdk";
import type { BboTick } from "./hyperliquidFeed.js";

export interface RiskAlert {
  severity: "info" | "warn" | "critical";
  code: string;
  message: string;
}

export interface RiskTelemetry {
  timestamp: number;
  activePayoutCurve: PayoutCurveMode;
  lpBuckets: LpBucketState;
  lpHealth: LpHealthSnapshot;
  paperInsolvencyMultiplier: number;
  stakerRewardCapUsd: number;
  bboSpreadBps: { BTC: number; ETH: number };
  alerts: RiskAlert[];
}

/**
 * Monitors Papertrade's 3-bucket LP solvency, active payout curve (standard vs off-hours),
 * $PAPER insolvency multiplier, and Hyperliquid BBO spread/jitter anomalies.
 */
export class RiskMonitorService {
  private lpState: LpBucketState = {
    treasuryUsd: 4_820_000,
    userAvailableBalancesUsd: 1_940_000,
    lockedOpenMarginUsd: 680_000,
    accruedUnpaidFeesUsd: 24_500,
    sideBucketUsd: 0,
    totalQueuedUsd: 0,
    trackedLpUsd: 2_175_500,
    insolventSinceTs: null
  };

  setLpState(next: Partial<LpBucketState>): void {
    this.lpState = { ...this.lpState, ...next };
  }

  detectPayoutCurveMode(date = new Date()): PayoutCurveMode {
    const day = date.getUTCDay(); // 0 = Sun, 6 = Sat
    const hour = date.getUTCHours();
    // Weekends or quiet overnight UTC hours -> Papertrade off-hours keeper typically activates off-hours curve
    if (day === 0 || day === 6 || (hour >= 0 && hour < 4)) {
      return "off-hours";
    }
    return "standard";
  }

  getTelemetry(ticks: { BTC: BboTick; ETH: BboTick }, nowMs = Date.now()): RiskTelemetry {
    const lpHealth = evaluateLpHealth(this.lpState);
    const insolventSecs =
      this.lpState.insolventSinceTs !== null
        ? Math.max(0, Math.floor(nowMs / 1000) - this.lpState.insolventSinceTs)
        : 0;
    const paperInsolvencyMultiplier = computeInsolvencyMultiplier(
      this.lpState.trackedLpUsd,
      insolventSecs
    );
    const activePayoutCurve = this.detectPayoutCurveMode(new Date(nowMs));

    const alerts: RiskAlert[] = [];

    if (ticks.BTC.spreadBps > 2.5) {
      alerts.push({
        severity: "warn",
        code: "BBO_SPREAD_WIDE_BTC",
        message: `BTC BBO spread elevated (${ticks.BTC.spreadBps.toFixed(2)} bps). Papertrade PriceOracle has no deviation breaker; exercise caution on 500x-1000x opens.`
      });
    }
    if (ticks.ETH.spreadBps > 4.0) {
      alerts.push({
        severity: "warn",
        code: "BBO_SPREAD_WIDE_ETH",
        message: `ETH BBO spread elevated (${ticks.ETH.spreadBps.toFixed(2)} bps).`
      });
    }
    if (lpHealth.isQueueActive) {
      alerts.push({
        severity: "warn",
        code: "PAYOUT_QUEUE_ACTIVE",
        message: `Papertrade FIFO payout queue active ($${this.lpState.totalQueuedUsd.toLocaleString()} queued). Winning profits enter queue while principal margin returns instantly.`
      });
    }
    if (activePayoutCurve === "off-hours") {
      alerts.push({
        severity: "info",
        code: "OFF_HOURS_CURVE",
        message: `Off-hours holdback curve active (0.3-10 bps band, up to ~2 bps holdback on small wins).`
      });
    }
    if (lpHealth.stakerOverflowSweepableUsd > 0) {
      alerts.push({
        severity: "info",
        code: "LP_STAKER_OVERFLOW",
        message: `Tracked LP exceeds $5M cap by $${lpHealth.stakerOverflowSweepableUsd.toLocaleString()} (100% sweepable to $PAPER stakers).`
      });
    }

    return {
      timestamp: nowMs,
      activePayoutCurve,
      lpBuckets: this.lpState,
      lpHealth,
      paperInsolvencyMultiplier: Number(paperInsolvencyMultiplier.toFixed(3)),
      stakerRewardCapUsd: STAKER_REWARD_LP_CAP_USD,
      bboSpreadBps: {
        BTC: ticks.BTC.spreadBps,
        ETH: ticks.ETH.spreadBps
      },
      alerts
    };
  }
}
