/**
 * Papertrade Contract Set 2 Exponential $PAPER Mint Curve & Insolvency Bonus.
 * Source: https://docs.papertrade.xyz/how/mint-curve/
 *
 * Formulas:
 *   mint     = supply * (exp(c * g_eff) - 1)
 *   g_eff    = g + (m - 1) * g_below0
 *   m        = 1 + 4 * u * (2 - u),   u = min(1, t / 3 days)
 *   g_below0 = min(credit, max(0, -trackedLpUsd))
 *
 * Live Contract Set 2 constant: c ≈ 1.101e-9 per $1 of eligible loss basis.
 */

export const PAPER_REBATE_C = 1.101e-9;
export const INSOLVENCY_RAMP_SECONDS = 3 * 24 * 60 * 60; // 3 days = 259,200 s

export interface PaperMintInput {
  currentSupply: number;
  lossBasisUsd: number; // g
  trackedLpCreditUsd?: number; // credit (defaults to lossBasisUsd)
  trackedLpUsdBefore: number;
  insolventDurationSeconds: number;
  rebateC?: number;
}

export interface PaperMintResult {
  insolvencyMultiplier: number; // 1.0 .. 5.0
  gBelowZeroUsd: number;
  effectiveBasisUsd: number; // g_eff
  mintedPaper: number;
  supplySharePct: number;
}

export function computeInsolvencyMultiplier(
  trackedLpUsdBefore: number,
  insolventDurationSeconds: number
): number {
  if (trackedLpUsdBefore >= 0 || insolventDurationSeconds <= 0) {
    return 1;
  }
  const u = Math.min(1, insolventDurationSeconds / INSOLVENCY_RAMP_SECONDS);
  return 1 + 4 * u * (2 - u);
}

export function computePaperMint(input: PaperMintInput): PaperMintResult {
  const c = input.rebateC ?? PAPER_REBATE_C;
  const credit = input.trackedLpCreditUsd ?? input.lossBasisUsd;
  const m = computeInsolvencyMultiplier(input.trackedLpUsdBefore, input.insolventDurationSeconds);

  const deficit = input.trackedLpUsdBefore < 0 ? -input.trackedLpUsdBefore : 0;
  const gBelowZeroUsd = Math.min(Math.max(0, credit), deficit);
  const effectiveBasisUsd = Math.max(0, input.lossBasisUsd) + (m - 1) * gBelowZeroUsd;

  // Use Math.expm1 for numerical precision at small exponents
  const growthFactor = Math.expm1(c * effectiveBasisUsd);
  const mintedPaper = input.currentSupply * growthFactor;
  const supplySharePct =
    input.currentSupply > 0 ? (mintedPaper / (input.currentSupply + mintedPaper)) * 100 : 0;

  return {
    insolvencyMultiplier: m,
    gBelowZeroUsd,
    effectiveBasisUsd,
    mintedPaper,
    supplySharePct
  };
}
