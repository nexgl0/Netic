import type { MarketSymbol } from "@epb/sdk";

export interface BboTick {
  symbol: MarketSymbol;
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
  source: "hyperliquid-live" | "simulated-fallback";
  updatedAt: number;
}

type TickListener = (tick: BboTick) => void;

/**
 * Streams BTC & ETH top-of-book (BBO) from Hyperliquid `POST /info` (`l2Book`).
 * Falls back cleanly to deterministic micro-jitter ticks when offline or in sandboxed CI.
 */
export class HyperliquidFeed {
  private ticks: Record<MarketSymbol, BboTick>;
  private listeners = new Set<TickListener>();
  private timer: NodeJS.Timeout | null = null;
  private readonly infoUrl: string;
  private readonly allowNetwork: boolean;

  constructor(apiBaseUrl: string, allowNetwork = true) {
    this.infoUrl = `${apiBaseUrl.replace(/\/$/, "")}/info`;
    this.allowNetwork = allowNetwork;
    const now = Date.now();
    this.ticks = {
      BTC: {
        symbol: "BTC",
        bid: 96_418.5,
        ask: 96_421.5,
        mid: 96_420.0,
        spreadBps: 0.31,
        source: "simulated-fallback",
        updatedAt: now
      },
      ETH: {
        symbol: "ETH",
        bid: 3_412.2,
        ask: 3_412.6,
        mid: 3_412.4,
        spreadBps: 1.17,
        source: "simulated-fallback",
        updatedAt: now
      }
    };
  }

  getTick(symbol: MarketSymbol): BboTick {
    return this.ticks[symbol];
  }

  getAllTicks(): Record<MarketSymbol, BboTick> {
    return { BTC: this.ticks.BTC, ETH: this.ticks.ETH };
  }

  subscribe(listener: TickListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setTick(tick: BboTick): void {
    this.ticks[tick.symbol] = tick;
    for (const listener of this.listeners) {
      listener(tick);
    }
  }

  async pollOnce(): Promise<void> {
    const symbols: MarketSymbol[] = ["BTC", "ETH"];
    for (const symbol of symbols) {
      if (this.allowNetwork) {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 3000);
          const resp = await fetch(this.infoUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "l2Book", coin: symbol }),
            signal: controller.signal
          });
          clearTimeout(timeout);
          if (resp.ok) {
            const json = (await resp.json()) as {
              levels?: [Array<{ px: string }>, Array<{ px: string }>];
            };
            const bestBid = Number(json.levels?.[0]?.[0]?.px);
            const bestAsk = Number(json.levels?.[1]?.[0]?.px);
            if (Number.isFinite(bestBid) && Number.isFinite(bestAsk) && bestBid > 0 && bestAsk >= bestBid) {
              const mid = (bestBid + bestAsk) / 2;
              const spreadBps = ((bestAsk - bestBid) / mid) * 10_000;
              this.setTick({
                symbol,
                bid: bestBid,
                ask: bestAsk,
                mid,
                spreadBps: Number(spreadBps.toFixed(3)),
                source: "hyperliquid-live",
                updatedAt: Date.now()
              });
              continue;
            }
          }
        } catch {
          // Graceful fallback below
        }
      }

      // Offline / testnet-unreachable micro-tick simulation
      const prev = this.ticks[symbol];
      const driftBps = (Math.random() - 0.5) * 1.4; // +/- 0.7 bps per tick
      const nextMid = Number((prev.mid * (1 + driftBps / 10_000)).toFixed(symbol === "BTC" ? 1 : 2));
      const halfSpread = nextMid * (symbol === "BTC" ? 0.000018 : 0.000045);
      const bid = Number((nextMid - halfSpread).toFixed(2));
      const ask = Number((nextMid + halfSpread).toFixed(2));
      this.setTick({
        symbol,
        bid,
        ask,
        mid: Number(((bid + ask) / 2).toFixed(2)),
        spreadBps: Number((((ask - bid) / nextMid) * 10_000).toFixed(3)),
        source: "simulated-fallback",
        updatedAt: Date.now()
      });
    }
  }

  start(intervalMs = 1500): void {
    if (this.timer) return;
    void this.pollOnce();
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
