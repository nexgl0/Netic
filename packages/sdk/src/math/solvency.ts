/**
 * Papertrade 3-Bucket Martingaler LP Solvency Model & Staker Dividend Calculator.
 * Source: https://docs.papertrade.xyz/how/solvency-queue/
 */

export const STAKER_REWARD_LP_CAP_USD = 5_000_000;

export interface LpBucketState {
  treasuryUsd: number;
  userAvailableBalancesUsd: number;
  lockedOpenMarginUsd: number;
  accruedUnpaidFeesUsd: number;
  sideBucketUsd: number;
  totalQueuedUsd: number;
  trackedLpUsd: number;
  insolventSinceTs: number | null;
}

export interface LpHealthSnapshot {
  freeLpCashUsd: number;
  lpBankrollAvailableUsd: number;
  netLpEquityUsd: number;
  isQueueActive: boolean;
  isUnderwater: boolean;
  stakerOverflowSweepableUsd: number;
  solvencyRatio: number;
  queueCoveragePct: number;
}

export function evaluateLpHealth(state: LpBucketState): LpHealthSnapshot {
  const lpCashTotal = Math.max(
    0,
    state.treasuryUsd -
      state.userAvailableBalancesUsd -
      state.lockedOpenMarginUsd -
      state.accruedUnpaidFeesUsd
  );

  const isQueueActive = state.totalQueuedUsd > 0;
  // Invariant: lpBankrollAvailable() is ALWAYS 0 while anything is queued
  const lpBankrollAvailableUsd = isQueueActive ? 0 : Math.max(0, lpCashTotal - state.sideBucketUsd);
  const netLpEquityUsd = lpCashTotal - state.totalQueuedUsd;
  const isUnderwater = state.trackedLpUsd < 0 || netLpEquityUsd < 0;
  const stakerOverflowSweepableUsd = Math.max(0, state.trackedLpUsd - STAKER_REWARD_LP_CAP_USD);
  const solvencyRatio =
    state.totalQueuedUsd > 0 ? lpCashTotal / state.totalQueuedUsd : lpCashTotal > 0 ? 1 : 0;
  const queueCoveragePct =
    state.totalQueuedUsd > 0 ? Math.min(100, (state.sideBucketUsd / state.totalQueuedUsd) * 100) : 100;

  return {
    freeLpCashUsd: lpCashTotal,
    lpBankrollAvailableUsd,
    netLpEquityUsd,
    isQueueActive,
    isUnderwater,
    stakerOverflowSweepableUsd,
    solvencyRatio,
    queueCoveragePct
  };
}
