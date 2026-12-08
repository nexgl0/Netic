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
    let lastSolverMissAt = 0;
    const SOLVER_RETRY_COOLDOWN_MS = 30_000;

    const buildDirectTick = (
      symbol: MarketSymbol,
      mid: number,
      halfSpreadFrac: number
    ): LiveBboTick => {
      const hs = mid * halfSpreadFrac;
      const bid = Number((mid - hs).toFixed(2));
      const ask = Number((mid + hs).toFixed(2));
      return {
        symbol,
        bid,
        ask,
        mid: Number(mid.toFixed(2)),
        spreadBps: Number((((ask - bid) / mid) * 10_000).toFixed(2)),
        source: "hyperliquid-direct",
        updatedAt: Date.now()
      };
    };

    const pollHyperliquidDirect = async (): Promise<boolean> => {
      try {
        const resp = await fetch("https://api.hyperliquid.xyz/info", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "allMids" })
        });
        if (!resp.ok || cancelled) return false;
        const mids = (await resp.json()) as Record<string, string>;
        const btcMid = Number(mids.BTC);
        const ethMid = Number(mids.ETH);
        if (!Number.isFinite(btcMid) || btcMid <= 0 || !Number.isFinite(ethMid) || ethMid <= 0) {
          return false;
        }
        const btcTick = buildDirectTick("BTC", btcMid, 0.00001);
        const ethTick = buildDirectTick("ETH", ethMid, 0.000025);
        setTicks({ BTC: btcTick, ETH: ethTick });
        setRisk((prev) => ({
          ...prev,
          solverConnected: false,
          bboSpreadBps: { BTC: btcTick.spreadBps, ETH: ethTick.spreadBps }
        }));
        return true;
      } catch {
        return false;
      }
    };

    const poll = async () => {
      const shouldTrySolver =
        lastSolverMissAt === 0 || Date.now() - lastSolverMissAt >= SOLVER_RETRY_COOLDOWN_MS;

      if (shouldTrySolver) {
        try {
          const [mResp, rResp] = await Promise.all([
            fetch(`${SOLVER_API}/api/markets`),
            fetch(`${SOLVER_API}/api/risk`)
          ]);
          const mCt = mResp.headers.get("content-type") ?? "";
          const rCt = rResp.headers.get("content-type") ?? "";
          if (
            mResp.ok &&
            rResp.ok &&
            mCt.includes("application/json") &&
            rCt.includes("application/json") &&
            !cancelled
          ) {
            const mJson = (await mResp.json()) as {
              ticks?: Record<MarketSymbol, LiveBboTick>;
              activeCurve?: PayoutCurveMode;
            };
            const rJson = (await rResp.json()) as {
              telemetry?: Omit<RiskSnapshot, "solverConnected" | "solverInventory">;
              solverInventory?: SolverInventorySnapshot;
            };
            if (mJson.ticks && rJson.telemetry) {
              lastSolverMissAt = 0;
              setTicks(mJson.ticks);
              setRisk((prev) => ({
                ...rJson.telemetry!,
                solverConnected: true,
                solverInventory: rJson.solverInventory ?? prev.solverInventory
              }));
              return;
            }
          }
          lastSolverMissAt = Date.now();
        } catch {
          lastSolverMissAt = Date.now();
        }
      }

      // Direct Hyperliquid live BBO fallback (keeps prices & chart 100% live on static hosting)
      const directOk = await pollHyperliquidDirect();
      if (directOk || cancelled) return;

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
    const timer = setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return { ticks, risk, solverApiUrl: SOLVER_API };
}
