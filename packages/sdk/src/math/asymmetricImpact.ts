import { PAPERTRADE_MARKETS, type MarketSymbol, type PapertradeMarketConfig } from "../chains.js";

export type PayoutCurveMode = "standard" | "off-hours";

export const DEADBAND_BPS = 0.2;
export const DEADBAND_FRAC = DEADBAND_BPS / 10_000; // 1 / 50_000 = 0.00002
export const PROTOCOL_WIN_FEE_RATE = 0.02; // 2.0%
export const DEFAULT_BUILDER_FEE_RATE = 0.005; // 0.5% approved builder fee

export interface ImpactSimulationInput {
  market: MarketSymbol;
  isLong: boolean;
  entryPrice: number;
  exitPrice: number;
  marginUsd: number;
  leverage: number;
  curveMode?: PayoutCurveMode;
  useBuilderCode?: boolean;
  builderFeeRate?: number;
  queueEmpty?: boolean;
}

export interface ImpactSimulationResult {
  isWin: boolean;
  notionalUsd: number;
  priceMoveFrac: number;
  priceMoveBps: number;
  deadbandFrac: number;
  holdbackFrac: number;
  effectiveMoveFrac: number;
  rawPnlUsd: number;
  scaleFactor: number;
  effectiveKeepRatioBeforeFees: number;
  scaledPnlUsd: number;
  protocolFeeUsd: number;
  builderFeeUsd: number;
  netTraderPnlUsd: number;
  netReturnOnMarginPct: number;
  paperMintBasisUsd: number;
}

/**
 * Computes Papertrade Contract Set 2 holdback fraction inside the active payout curve's band.
 * - Standard curve:  0.75..6 bps -> 3.597 * width * u^2 * (1 - u)^2
 * - Off-hours curve: 0.30..10 bps -> 6.085 * width * u^2 * (1 - u)^3
 */
export function computeHoldbackFraction(priceMoveFrac: number, curveMode: PayoutCurveMode): number {
  const bandStart = curveMode === "standard" ? 0.75 / 10_000 : 0.3 / 10_000;
  const bandEnd = curveMode === "standard" ? 6.0 / 10_000 : 10.0 / 10_000;

  if (priceMoveFrac <= bandStart || priceMoveFrac >= bandEnd) {
    return 0;
  }

  const width = bandEnd - bandStart;
  const u = (priceMoveFrac - bandStart) / width;

  if (curveMode === "standard") {
    return 3.597 * width * u * u * (1 - u) * (1 - u);
  }
  return 6.085 * width * u * u * (1 - u) * (1 - u) * (1 - u);
}

/**
 * Computes exact Papertrade Contract Set 2 winning/losing close settlement
 * (`QueueLib.computePositionPnl` + `QueueLib.applyMarketImpact`).
 */
export function simulatePapertradeClose(input: ImpactSimulationInput): ImpactSimulationResult {
  const cfg: PapertradeMarketConfig = PAPERTRADE_MARKETS[input.market];
  const curveMode = input.curveMode ?? "standard";
  const useBuilderCode = input.useBuilderCode ?? true;
  const builderRate = useBuilderCode ? (input.builderFeeRate ?? DEFAULT_BUILDER_FEE_RATE) : 0;
  const queueEmpty = input.queueEmpty ?? true;

  const notionalUsd = input.marginUsd * input.leverage;
  const signedPriceDelta = input.isLong
    ? input.exitPrice - input.entryPrice
    : input.entryPrice - input.exitPrice;
  const signedMoveFrac = signedPriceDelta / input.entryPrice;
  const priceMoveFrac = Math.abs(signedMoveFrac);
  const priceMoveBps = priceMoveFrac * 10_000;
  const rawPnlUsd = notionalUsd * signedMoveFrac;

  if (signedPriceDelta <= 0) {
    // Losing close: trader pays NOTHING on top of raw loss (capped at isolated margin).
    const cappedLoss = Math.min(input.marginUsd, Math.abs(rawPnlUsd));
    // When queue is empty, 2% protocol fee + 0.5% builder fee are carved from LP's gain, not trader.
    const protocolFeeUsd = queueEmpty ? cappedLoss * PROTOCOL_WIN_FEE_RATE : 0;
    const builderFeeUsd = queueEmpty ? cappedLoss * builderRate : 0;
    const paperMintBasisUsd = Math.max(0, cappedLoss - protocolFeeUsd - builderFeeUsd);

    return {
      isWin: false,
      notionalUsd,
      priceMoveFrac,
      priceMoveBps,
      deadbandFrac: 0,
      holdbackFrac: 0,
      effectiveMoveFrac: priceMoveFrac,
      rawPnlUsd: -cappedLoss,
      scaleFactor: 1,
      effectiveKeepRatioBeforeFees: 1,
      scaledPnlUsd: -cappedLoss,
      protocolFeeUsd,
      builderFeeUsd,
      netTraderPnlUsd: -cappedLoss,
      netReturnOnMarginPct: input.marginUsd > 0 ? (-cappedLoss / input.marginUsd) * 100 : 0,
      paperMintBasisUsd
    };
  }

  // Winning close pipeline:
  // 1. Deadband (0.2 bps)
  // 2. Holdback (Standard or Off-hours curve)
  // 3. Asymmetric impact scaling
  // 4. Win fee (2%) + Builder fee (0.5%)
  const holdbackFrac = computeHoldbackFraction(priceMoveFrac, curveMode);
  const effectiveMoveFrac = Math.max(0, priceMoveFrac - DEADBAND_FRAC - holdbackFrac);

  if (effectiveMoveFrac <= 0) {
    return {
      isWin: true,
      notionalUsd,
      priceMoveFrac,
      priceMoveBps,
      deadbandFrac: DEADBAND_FRAC,
      holdbackFrac,
      effectiveMoveFrac: 0,
      rawPnlUsd,
      scaleFactor: 0,
      effectiveKeepRatioBeforeFees: 0,
      scaledPnlUsd: 0,
      protocolFeeUsd: 0,
      builderFeeUsd: 0,
      netTraderPnlUsd: 0,
      netReturnOnMarginPct: 0,
      paperMintBasisUsd: 0
    };
  }

  const rawPnlAtEffectiveMove = notionalUsd * effectiveMoveFrac;
  const term1 = 1 / (effectiveMoveFrac * cfg.rateMultiplier);
  const term2 = cfg.referenceNotionalUsd / (1_000_000 * effectiveMoveFrac * cfg.positionMultiplier);
  const scaleFactor = (1 - cfg.baseRate) / (1 + term1 + term2);
  const scaledPnlUsd = rawPnlAtEffectiveMove * scaleFactor;

  const protocolFeeUsd = scaledPnlUsd * PROTOCOL_WIN_FEE_RATE;
  const builderFeeUsd = scaledPnlUsd * builderRate;
  const netTraderPnlUsd = scaledPnlUsd - protocolFeeUsd - builderFeeUsd;
  const effectiveKeepRatioBeforeFees = rawPnlUsd > 0 ? scaledPnlUsd / rawPnlUsd : 0;

  return {
    isWin: true,
    notionalUsd,
    priceMoveFrac,
    priceMoveBps,
    deadbandFrac: DEADBAND_FRAC,
    holdbackFrac,
    effectiveMoveFrac,
    rawPnlUsd,
    scaleFactor,
    effectiveKeepRatioBeforeFees,
    scaledPnlUsd,
    protocolFeeUsd,
    builderFeeUsd,
    netTraderPnlUsd,
    netReturnOnMarginPct: input.marginUsd > 0 ? (netTraderPnlUsd / input.marginUsd) * 100 : 0,
    paperMintBasisUsd: 0
  };
}

/**
 * Generates curve sampling points (in bps) to chart Standard vs Off-hours payout retention.
 */
export function generateImpactCurveSeries(
  market: MarketSymbol,
  curveMode: PayoutCurveMode,
  bpsPoints: number[] = [0.2, 0.5, 1, 2, 3.4, 4.2, 6, 8, 10, 15, 25, 50, 100]
) {
  const entry = 100_000;
  return bpsPoints.map((bps) => {
    const exit = entry * (1 + bps / 10_000);
    const res = simulatePapertradeClose({
      market,
      isLong: true,
      entryPrice: entry,
      exitPrice: exit,
      marginUsd: 1000,
      leverage: 100,
      curveMode,
      useBuilderCode: true
    });
    return {
      moveBps: bps,
      holdbackBps: res.holdbackFrac * 10_000,
      keepBeforeFeesPct: res.effectiveKeepRatioBeforeFees * 100,
      keepAfterFeesPct: res.rawPnlUsd > 0 ? (res.netTraderPnlUsd / res.rawPnlUsd) * 100 : 0
    };
  });
}
