/**
 * Papertrade Contract Set 2 Hard-Bust Liquidation Calculator.
 * Source: https://docs.papertrade.xyz/learn/liquidations/
 *
 * Key mechanic:
 * - Zero-equity move is `1 / leverage`.
 * - Hard-bust trigger sits ~5 bps (~0.05% of price, ~4.8 bps at 1000x => 0.052% move) closer to entry.
 * - Crossing the bust price (or voluntarily closing at/past bust price) forfeits 100% isolated margin.
 * - Elysium's 100ms ConditionalOrderRegistry Stop-Loss helps traders exit BEFORE the hard-bust trigger
 *   and salvage remaining equity (up to ~48% of margin at 1000x leverage!).
 */

export const DEFAULT_LIQUIDATION_BUFFER_BPS = 4.8; // ~5 bps; gives ~0.052% distance at 1000x matching docs

export interface LiquidationMetrics {
  entryPrice: number;
  leverage: number;
  zeroEquityPrice: number;
  bustPrice: number;
  bustDistanceBps: number;
  bustDistancePct: number;
  bufferShareOfMarginPct: number;
  recommendedSafeSlPrice: number;
  salvageableEquityJustBeforeBustUsd: number;
}

export function computeLiquidationMetrics(
  entryPrice: number,
  isLong: boolean,
  marginUsd: number,
  leverage: number,
  bufferBps: number = DEFAULT_LIQUIDATION_BUFFER_BPS
): LiquidationMetrics {
  const zeroEquityMoveFrac = 1 / leverage;
  const bufferFrac = bufferBps / 10_000;
  const bustMoveFrac = Math.max(0.00005, zeroEquityMoveFrac - bufferFrac);

  const zeroEquityPrice = isLong
    ? entryPrice * (1 - zeroEquityMoveFrac)
    : entryPrice * (1 + zeroEquityMoveFrac);

  const bustPrice = isLong
    ? entryPrice * (1 - bustMoveFrac)
    : entryPrice * (1 + bustMoveFrac);

  // Recommend setting Elysium Stop-Loss 1.5 bps safer than hard-bust trigger
  const safetyCushionFrac = Math.min(bustMoveFrac * 0.25, 1.5 / 10_000);
  const safeSlMoveFrac = Math.max(0.00002, bustMoveFrac - safetyCushionFrac);
  const recommendedSafeSlPrice = isLong
    ? entryPrice * (1 - safeSlMoveFrac)
    : entryPrice * (1 + safeSlMoveFrac);

  const notional = marginUsd * leverage;
  const lossJustBeforeBust = notional * bustMoveFrac;
  const salvageableEquityJustBeforeBustUsd = Math.max(0, marginUsd - lossJustBeforeBust);
  const bufferShareOfMarginPct = Math.min(100, (bufferFrac / zeroEquityMoveFrac) * 100);

  return {
    entryPrice,
    leverage,
    zeroEquityPrice,
    bustPrice,
    bustDistanceBps: bustMoveFrac * 10_000,
    bustDistancePct: bustMoveFrac * 100,
    bufferShareOfMarginPct,
    recommendedSafeSlPrice,
    salvageableEquityJustBeforeBustUsd
  };
}
