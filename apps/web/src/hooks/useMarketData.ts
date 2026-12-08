import { useEffect, useRef, useState } from "react";
import {
  evaluateLpHealth,
  HYPERLIQUID_ENDPOINTS,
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

  const lastWsTickAtRef = useRef<Record<MarketSymbol, number>>({ BTC: 0, ETH: 0 });

  // 1) Primary 1:1 real-time BBO stream directly from Hyperliquid Mainnet WebSocket (`bbo` channel)
  //    with immediate REST `l2Book` hydration so Bid, Ask, Mid & Spread match app.hyperliquid.xyz 1:1.
  useEffect(() => {
    let cancelled = false;
    let ws: WebSocket | null = null;
    let pingTimer: number | null = null;
    let reconnectTimer: number | null = null;

    const applyBookLevels = (
      symbol: MarketSymbol,
      bestBid: number,
      bestAsk: number,
      timeMs: number,
      source: string
    ) => {
      if (
        cancelled ||
        !Number.isFinite(bestBid) ||
        !Number.isFinite(bestAsk) ||
        bestBid <= 0 ||
        bestAsk < bestBid
      ) {
        return;
      }
      const mid = Number(((bestBid + bestAsk) / 2).toFixed(2));
      const spreadBps = Number((((bestAsk - bestBid) / mid) * 10_000).toFixed(2));
      const nextTick: LiveBboTick = {
        symbol,
        bid: bestBid,
        ask: bestAsk,
        mid,
        spreadBps,
        source,
        updatedAt: timeMs > 0 ? timeMs : Date.now()
      };
      setTicks((prev) => ({ ...prev, [symbol]: nextTick }));
      setRisk((prev) => ({
        ...prev,
        bboSpreadBps: { ...prev.bboSpreadBps, [symbol]: spreadBps }
      }));
    };

    const hydrateViaRestL2 = async () => {
      const symbols: MarketSymbol[] = ["BTC", "ETH"];
      await Promise.all(
        symbols.map(async (symbol) => {
          try {
            const resp = await fetch(HYPERLIQUID_ENDPOINTS.mainnet.info, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ type: "l2Book", coin: symbol })
            });
            if (!resp.ok || cancelled) return;
            const json = (await resp.json()) as {
              time?: number;
              levels?: [Array<{ px: string }>, Array<{ px: string }>];
            };
            const bestBid = Number(json.levels?.[0]?.[0]?.px);
            const bestAsk = Number(json.levels?.[1]?.[0]?.px);
            // Don't overwrite if WebSocket already delivered a newer frame
            if (Date.now() - lastWsTickAtRef.current[symbol] > 2_000) {
              applyBookLevels(
                symbol,
                bestBid,
                bestAsk,
                Number(json.time) || Date.now(),
                "hyperliquid-l2-rest"
              );
            }
          } catch {
            // Keep current tick if REST transiently fails
          }
        })
      );
    };

    const connectWs = () => {
      if (cancelled) return;
      try {
        ws = new WebSocket(HYPERLIQUID_ENDPOINTS.mainnet.ws);
      } catch {
        reconnectTimer = window.setTimeout(connectWs, 3_000);
        return;
      }

      ws.onopen = () => {
        if (!ws || cancelled) return;
        ws.send(JSON.stringify({ method: "subscribe", subscription: { type: "bbo", coin: "BTC" } }));
        ws.send(JSON.stringify({ method: "subscribe", subscription: { type: "bbo", coin: "ETH" } }));
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ method: "ping" }));
          }
        }, 25_000);
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(String(event.data)) as {
            channel?: string;
            data?: {
              coin?: string;
              time?: number;
              bbo?: [({ px?: string } | null)?, ({ px?: string } | null)?];
            };
          };
          if (msg.channel !== "bbo" || !msg.data) return;
          const coin = msg.data.coin;
          if (coin !== "BTC" && coin !== "ETH") return;
          const bestBid = Number(msg.data.bbo?.[0]?.px);
          const bestAsk = Number(msg.data.bbo?.[1]?.px);
          lastWsTickAtRef.current[coin] = Date.now();
          applyBookLevels(
            coin,
            bestBid,
            bestAsk,
            Number(msg.data.time) || Date.now(),
            "hyperliquid-ws-bbo"
          );
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connectWs, 2_000);
        }
      };

      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          // ignore
        }
      };
    };

    void hydrateViaRestL2();
    connectWs();

    // Backup REST L2 poll only when WebSocket hasn't delivered a BBO tick in >5s
    const restFallbackTimer = window.setInterval(() => {
      const now = Date.now();
      if (
        now - lastWsTickAtRef.current.BTC > 5_000 ||
        now - lastWsTickAtRef.current.ETH > 5_000
      ) {
        void hydrateViaRestL2();
      }
    }, 3_000);

    return () => {
      cancelled = true;
      window.clearInterval(restFallbackTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, []);

  // 2) Poll solver risk/inventory telemetry when solver backend is running (without overriding WS BBO)
  useEffect(() => {
    let cancelled = false;
    let lastSolverMissAt = 0;
    const SOLVER_RETRY_COOLDOWN_MS = 30_000;

    const pollRisk = async () => {
      if (lastSolverMissAt !== 0 && Date.now() - lastSolverMissAt < SOLVER_RETRY_COOLDOWN_MS) {
        return;
      }
      try {
        const rResp = await fetch(`${SOLVER_API}/api/risk`);
        const rCt = rResp.headers.get("content-type") ?? "";
        if (rResp.ok && rCt.includes("application/json") && !cancelled) {
          const rJson = (await rResp.json()) as {
            telemetry?: Omit<RiskSnapshot, "solverConnected" | "solverInventory">;
            solverInventory?: SolverInventorySnapshot;
          };
          if (rJson.telemetry) {
            lastSolverMissAt = 0;
            setRisk((prev) => ({
              ...rJson.telemetry!,
              bboSpreadBps: prev.bboSpreadBps,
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
    };

    void pollRisk();
    const timer = window.setInterval(() => void pollRisk(), 4_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return { ticks, risk, solverApiUrl: SOLVER_API };
}
