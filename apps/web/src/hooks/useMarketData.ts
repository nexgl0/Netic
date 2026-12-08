import { useEffect, useState } from "react";
import {
  evaluateLpHealth,
  type LpBucketState,
  type MarketSymbol,
  type PayoutCurveMode
} from "@epb/sdk";

export interface LiveBboTick {
  symbol: MarketSymbol;
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
  source: string;
  updatedAt: number;
}

export interface SolverInventorySnapshot {
  hyperCoreUsdcAvailable: number;
  elysiumUsdcEscrowed: number;
  solverBondUsdc: number;
  totalFilledOrders: number;
  totalFilledVolumeUsdc: number;
  avgFillLatencyMs: number;
}

export interface RiskSnapshot {
  activePayoutCurve: PayoutCurveMode;
  lpBuckets: LpBucketState;
  lpHealth: ReturnType<typeof evaluateLpHealth>;
  paperInsolvencyMultiplier: number;
  bboSpreadBps: { BTC: number; ETH: number };
  alerts: Array<{ severity: "info" | "warn" | "critical"; code: string; message: string }>;
  solverConnected: boolean;
  solverInventory: SolverInventorySnapshot;
}

const RAW_SOLVER_API = import.meta.env.VITE_SOLVER_API_URL;
const SOLVER_API =
  RAW_SOLVER_API !== undefined
    ? RAW_SOLVER_API.replace(/\/$/, "")
    : import.meta.env.PROD
      ? ""
      : "http://localhost:8787";

const INITIAL_LP: LpBucketState = {
  treasuryUsd: 4_820_000,
  userAvailableBalancesUsd: 1_940_000,
  lockedOpenMarginUsd: 680_000,
  accruedUnpaidFeesUsd: 24_500,
  sideBucketUsd: 0,
  totalQueuedUsd: 0,
  trackedLpUsd: 2_175_500,
  insolventSinceTs: null
};

export function useMarketData() {
  const [ticks, setTicks] = useState<Record<MarketSymbol, LiveBboTick>>({
    BTC: {
      symbol: "BTC",
      bid: 96_418.5,
      ask: 96_421.5,
      mid: 96_420.0,
      spreadBps: 0.31,
      source: "local-sim",
      updatedAt: Date.now()
    },
    ETH: {
      symbol: "ETH",
      bid: 3_412.2,
      ask: 3_412.6,
      mid: 3_412.4,
      spreadBps: 1.17,
      source: "local-sim",
      updatedAt: Date.now()
    }
  });

  const [risk, setRisk] = useState<RiskSnapshot>({
    activePayoutCurve: "standard",
    lpBuckets: INITIAL_LP,
    lpHealth: evaluateLpHealth(INITIAL_LP),
    paperInsolvencyMultiplier: 1.0,
    bboSpreadBps: { BTC: 0.31, ETH: 1.17 },
    alerts: [],
    solverConnected: false,
    solverInventory: {
      hyperCoreUsdcAvailable: 125_000,
      elysiumUsdcEscrowed: 42_500,
      solverBondUsdc: 25_000,
      totalFilledOrders: 138,
      totalFilledVolumeUsdc: 482_150,
      avgFillLatencyMs: 3850
    }
  });

  useEffect(() => {
    let cancelled = false;

    const poll = async () => {
      try {
        const [mResp, rResp] = await Promise.all([
          fetch(`${SOLVER_API}/api/markets`),
          fetch(`${SOLVER_API}/api/risk`)
        ]);
        if (mResp.ok && rResp.ok && !cancelled) {
          const mJson = (await mResp.json()) as {
            ticks: Record<MarketSymbol, LiveBboTick>;
            activeCurve: PayoutCurveMode;
          };
          const rJson = (await rResp.json()) as {
            telemetry: Omit<RiskSnapshot, "solverConnected" | "solverInventory">;
            solverInventory?: SolverInventorySnapshot;
          };
          setTicks(mJson.ticks);
          setRisk((prev) => ({
            ...rJson.telemetry,
            solverConnected: true,
            solverInventory: rJson.solverInventory ?? prev.solverInventory
          }));
          return;
        }
      } catch {
        // Fallback: smooth local simulated BBO stream when solver isn't running locally
      }

      if (!cancelled) {
        setTicks((prev) => {
          const step = (t: LiveBboTick, halfSpreadFrac: number): LiveBboTick => {
            const drift = (Math.random() - 0.5) * 1.1; // +/- 0.55 bps
            const nextMid = Number((t.mid * (1 + drift / 10_000)).toFixed(2));
            const hs = nextMid * halfSpreadFrac;
            const bid = Number((nextMid - hs).toFixed(2));
            const ask = Number((nextMid + hs).toFixed(2));
            return {
              ...t,
              bid,
              ask,
              mid: Number(((bid + ask) / 2).toFixed(2)),
              spreadBps: Number((((ask - bid) / nextMid) * 10_000).toFixed(2)),
              source: "local-sim",
              updatedAt: Date.now()
            };
          };
          return {
            BTC: step(prev.BTC, 0.000018),
            ETH: step(prev.ETH, 0.000045)
          };
        });
      }
    };

    void poll();
    const timer = setInterval(() => void poll(), 1800);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return { ticks, risk, solverApiUrl: SOLVER_API };
}
