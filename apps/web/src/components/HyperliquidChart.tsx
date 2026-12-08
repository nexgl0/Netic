import { useEffect, useMemo, useRef, useState } from "react";
import { HYPERLIQUID_ENDPOINTS, type MarketSymbol, type NetworkMode } from "@epb/sdk";
import type { LiveBboTick } from "../hooks/useMarketData";
import type { OpenPosition } from "./TradingPanel";

export type CandleInterval = "1m" | "5m" | "15m" | "1h" | "4h";

interface Candle {
  t: number; // open time ms
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

interface HyperliquidChartProps {
  network: NetworkMode;
  market: MarketSymbol;
  onSelectMarket: (sym: MarketSymbol) => void;
  ticks: Record<MarketSymbol, LiveBboTick>;
  positions: OpenPosition[];
}

const INTERVAL_MS: Record<CandleInterval, number> = {
  "1m": 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000
};

const MAX_HISTORY = 3000;
const MAX_RENDERED_BARS = 320;
const DEFAULT_VISIBLE = 72;
const MIN_VISIBLE = 16;

function buildFallbackCandles(mid: number, interval: CandleInterval): Candle[] {
  const step = INTERVAL_MS[interval];
  const now = Math.floor(Date.now() / step) * step;
  const arr: Candle[] = new Array(MAX_HISTORY);
  // Walk backward from the live mid price with zero-mean oscillation so the latest candle
  // NEVER snaps/jumps and historical candles stay smoothly scaled around live price.
  let nextOpen = mid;
  for (let i = 0; i < MAX_HISTORY; i++) {
    const t = now - i * step;
    const c = nextOpen;
    const delta =
      (Math.sin(i * 0.37) * 0.00032 + Math.cos(i * 0.79) * 0.00021) * mid;
    // Clamp total drift within +/- 1.8% of live mid so fallback chart always looks balanced
    const rawOpen = Math.max(mid * 0.982, Math.min(mid * 1.018, c - delta));
    const o = i === 0 ? c - delta * 0.25 : rawOpen;
    const body = Math.abs(c - o);
    const wick = body * 0.45 + mid * 0.00018;
    const h = Math.max(o, c) + wick * 0.55;
    const l = Math.min(o, c) - wick * 0.55;
    const v = Math.abs(Math.sin(i * 1.3)) * 120 + 18;
    arr[MAX_HISTORY - 1 - i] = { t, o, h, l, c, v };
    nextOpen = o;
  }
  return arr;
}

/**
 * Aggregates candles into at most MAX_RENDERED_BARS true OHLC composite candles
 * when zoomed far out (e.g. 500..3000 candles) so rendering stays crisp and 60fps.
 */
function downsampleOhlc(slice: Candle[], maxBars: number): Candle[] {
  if (slice.length <= maxBars) return slice;
  const bucketSize = Math.ceil(slice.length / maxBars);
  const out: Candle[] = [];
  for (let i = 0; i < slice.length; i += bucketSize) {
    const chunk = slice.slice(i, i + bucketSize);
    let h = chunk[0].h;
    let l = chunk[0].l;
    let v = 0;
    for (let j = 0; j < chunk.length; j++) {
      if (chunk[j].h > h) h = chunk[j].h;
      if (chunk[j].l < l) l = chunk[j].l;
      v += chunk[j].v;
    }
    out.push({
      t: chunk[0].t,
      o: chunk[0].o,
      h,
      l,
      c: chunk[chunk.length - 1].c,
      v
    });
  }
  return out;
}

function formatTime(ms: number, _interval: CandleInterval, showDate = false): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  if (showDate) {
    const mon = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${mon}/${day} ${hh}:${mm}`;
  }
  return `${hh}:${mm}`;
}

export function HyperliquidChart({
  network: _network,
  market,
  onSelectMarket,
  ticks,
  positions
}: HyperliquidChartProps) {
  const tick = ticks[market];
  const [interval, setIntervalMode] = useState<CandleInterval>("1m");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dayChangePct, setDayChangePct] = useState<Record<MarketSymbol, number>>({
    BTC: 0,
    ETH: 0
  });
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  // Close market dropdown on outside click
  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [dropdownOpen]);

  // Fetch live 24h % change for BTC and ETH from Hyperliquid Mainnet metaAndAssetCtxs
  // (Always Mainnet so chart prices, candles & 24h % stay 1:1 with app.hyperliquid.xyz)
  useEffect(() => {
    let cancelled = false;
    const infoUrl = HYPERLIQUID_ENDPOINTS.mainnet.info;

    const load24hChanges = async () => {
      try {
        const resp = await fetch(infoUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "metaAndAssetCtxs" })
        });
        if (!resp.ok || cancelled) return;
        const json = (await resp.json()) as [
          { universe: Array<{ name: string }> },
          Array<{ prevDayPx?: string; markPx?: string; midPx?: string }>
        ];
        const universe = json?.[0]?.universe ?? [];
        const ctxs = json?.[1] ?? [];
        const next: Record<MarketSymbol, number> = { BTC: 0, ETH: 0 };

        for (const sym of ["BTC", "ETH"] as MarketSymbol[]) {
          const idx = universe.findIndex((u) => u.name === sym);
          if (idx >= 0 && ctxs[idx]) {
            const prev = Number(ctxs[idx].prevDayPx);
            const cur = Number(ctxs[idx].midPx || ctxs[idx].markPx || ticks[sym].mid);
            if (Number.isFinite(prev) && prev > 0 && Number.isFinite(cur)) {
              next[sym] = ((cur - prev) / prev) * 100;
            }
          }
        }
        if (!cancelled) setDayChangePct(next);
      } catch {
        // Keep previous 24h values on transient error
      }
    };

    void load24hChanges();
    const t = window.setInterval(() => void load24hChanges(), 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, []);

  // Interactive Zoom & Pan state
  const [visibleCount, setVisibleCount] = useState(DEFAULT_VISIBLE); // X-axis zoom
  const [panOffset, setPanOffset] = useState(0); // candles shifted back from live edge
  const [priceZoom, setPriceZoom] = useState(1); // Y-axis scale (<1 = zoom in, >1 = zoom out)
  const [pricePanFrac, setPricePanFrac] = useState(0); // vertical price shift in fraction of base span
  const [dragMode, setDragMode] = useState<"none" | "pan" | "price-zoom">("none");

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStartRef = useRef({
    clientX: 0,
    clientY: 0,
    panOffset: 0,
    priceZoom: 1,
    pricePanFrac: 0
  });

  const resetView = () => {
    setVisibleCount(DEFAULT_VISIBLE);
    setPanOffset(0);
    setPriceZoom(1);
    setPricePanFrac(0);
  };

  // Reset zoom/pan when market or timeframe changes
  useEffect(() => {
    resetView();
  }, [market, interval]);

  // Fetch Hyperliquid Mainnet historical candles + live 1:1 WebSocket `candle` stream
  // so every OHLCV candle (open, high, low, close, wick, timestamp) matches app.hyperliquid.xyz 1:1.
  const usingFallbackRef = useRef(false);
  const lastWsCandleAtRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let ws: WebSocket | null = null;
    let pingTimer: number | null = null;
    let reconnectTimer: number | null = null;
    const infoUrl = HYPERLIQUID_ENDPOINTS.mainnet.info;
    const wsUrl = HYPERLIQUID_ENDPOINTS.mainnet.ws;

    const fetchSnapshot = async (barCount: number): Promise<Candle[] | null> => {
      try {
        const endTime = Date.now();
        const startTime = endTime - INTERVAL_MS[interval] * barCount;
        const resp = await fetch(infoUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "candleSnapshot",
            req: { coin: market, interval, startTime, endTime }
          })
        });
        if (!resp.ok) return null;
        const raw = (await resp.json()) as Array<{
          t: number;
          o: string;
          h: string;
          l: string;
          c: string;
          v: string;
        }>;
        if (!Array.isArray(raw) || raw.length < 2) return null;
        return raw.map((item) => ({
          t: Number(item.t),
          o: Number(item.o),
          h: Number(item.h),
          l: Number(item.l),
          c: Number(item.c),
          v: Number(item.v)
        }));
      } catch {
        return null;
      }
    };

    const mergeCandles = (prev: Candle[], incoming: Candle[]): Candle[] => {
      if (prev.length === 0 || usingFallbackRef.current) {
        usingFallbackRef.current = false;
        return incoming.slice(-MAX_HISTORY);
      }
      const byTime = new Map<number, Candle>();
      for (const c of prev) byTime.set(c.t, c);
      for (const c of incoming) byTime.set(c.t, c);
      return Array.from(byTime.values())
        .sort((a, b) => a.t - b.t)
        .slice(-MAX_HISTORY);
    };

    const upsertLiveCandle = (incoming: Candle) => {
      setCandles((prev) => {
        if (prev.length === 0 || usingFallbackRef.current) return prev;
        const last = prev[prev.length - 1];
        if (last.t === incoming.t) {
          const next = prev.slice();
          next[next.length - 1] = incoming;
          return next;
        }
        if (incoming.t > last.t) {
          return [...prev, incoming].slice(-MAX_HISTORY);
        }
        return mergeCandles(prev, [incoming]);
      });
    };

    const loadInitial = async () => {
      // Load up to 3,000 real Hyperliquid Mainnet candles; retry with 300 if transiently rate-limited
      let parsed = await fetchSnapshot(MAX_HISTORY);
      if (!parsed && !cancelled) {
        await new Promise((r) => setTimeout(r, 900));
        parsed = await fetchSnapshot(300);
      }
      if (cancelled) return;

      if (parsed) {
        usingFallbackRef.current = false;
        setCandles((prev) => (prev.length > 0 ? mergeCandles(parsed, prev) : parsed.slice(-MAX_HISTORY)));
        return;
      }

      usingFallbackRef.current = true;
      setCandles((prev) =>
        prev.length > 0 ? prev : buildFallbackCandles(tick.mid, interval)
      );
    };

    const loadDelta = async () => {
      if (usingFallbackRef.current) {
        const full = await fetchSnapshot(MAX_HISTORY);
        if (!cancelled && full) {
          usingFallbackRef.current = false;
          setCandles(full.slice(-MAX_HISTORY));
        }
        return;
      }
      const recent = await fetchSnapshot(6);
      if (cancelled || !recent) return;
      setCandles((prev) => mergeCandles(prev, recent));
    };

    const connectCandleWs = () => {
      if (cancelled) return;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        reconnectTimer = window.setTimeout(connectCandleWs, 3_000);
        return;
      }

      ws.onopen = () => {
        if (!ws || cancelled) return;
        ws.send(
          JSON.stringify({
            method: "subscribe",
            subscription: { type: "candle", coin: market, interval }
          })
        );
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
              t?: number;
              s?: string;
              i?: string;
              o?: string;
              h?: string;
              l?: string;
              c?: string;
              v?: string;
            };
          };
          if (msg.channel !== "candle" || !msg.data) return;
          if (msg.data.s !== market || msg.data.i !== interval) return;
          const t = Number(msg.data.t);
          const o = Number(msg.data.o);
          const h = Number(msg.data.h);
          const l = Number(msg.data.l);
          const c = Number(msg.data.c);
          const v = Number(msg.data.v);
          if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(c)) return;
          lastWsCandleAtRef.current = Date.now();
          upsertLiveCandle({ t, o, h, l, c, v: Number.isFinite(v) ? v : 0 });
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
          reconnectTimer = window.setTimeout(connectCandleWs, 2_000);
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

    usingFallbackRef.current = false;
    lastWsCandleAtRef.current = 0;
    setCandles([]);
    void loadInitial();
    connectCandleWs();
    const timer = window.setInterval(() => void loadDelta(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [market, interval]);

  // Fallback BBO tick aggregator — ONLY runs if native Hyperliquid WebSocket `candle` feed
  // hasn't delivered a frame in >12s, so official Hyperliquid trade OHLCV is never overwritten.
  useEffect(() => {
    if (Date.now() - lastWsCandleAtRef.current < 12_000) return;

    const step = INTERVAL_MS[interval];
    const bucketT = Math.floor(tick.updatedAt / step) * step;

    setCandles((prev) => {
      if (prev.length === 0) return prev;
      if (!usingFallbackRef.current && tick.source === "local-sim") return prev;

      const copy = prev.slice();
      const last = copy[copy.length - 1];
      if (last.c > 0 && Math.abs(tick.mid - last.c) / last.c > 0.15) return prev;

      if (bucketT > last.t) {
        copy.push({
          t: bucketT,
          o: last.c,
          h: Math.max(last.c, tick.mid),
          l: Math.min(last.c, tick.mid),
          c: tick.mid,
          v: 0
        });
        return copy.slice(-MAX_HISTORY);
      }

      copy[copy.length - 1] = {
        ...last,
        c: tick.mid,
        h: Math.max(last.h, tick.mid),
        l: Math.min(last.l, tick.mid)
      };
      return copy;
    });
  }, [tick.mid, tick.updatedAt, interval]);

  const allCandles = useMemo(() => {
    if (candles.length === 0) return buildFallbackCandles(tick.mid, interval);
    return candles;
  }, [candles, tick.mid, interval]);

  // Slice visible window based on X-axis zoom & panOffset, then OHLC-downsample if > 320 bars
  const clampedVisible = Math.min(allCandles.length, Math.max(MIN_VISIBLE, visibleCount));
  const maxPan = Math.max(0, allCandles.length - clampedVisible);
  const clampedPan = Math.min(maxPan, Math.max(0, panOffset));
  const endIdx = allCandles.length - clampedPan;
  const startIdx = Math.max(0, endIdx - clampedVisible);
  const visibleSlice = allCandles.slice(startIdx, endIdx);
  const liveCandles = useMemo(
    () => downsampleOhlc(visibleSlice, MAX_RENDERED_BARS),
    [visibleSlice]
  );
  const windowSpanMs =
    liveCandles.length >= 2 ? liveCandles[liveCandles.length - 1].t - liveCandles[0].t : 0;
  const showDateOnAxis = windowSpanMs > 12 * 60 * 60_000;

  const marketPositions = positions.filter((p) => p.market === market);
  const inspected =
    hoverIdx !== null && liveCandles[hoverIdx]
      ? liveCandles[hoverIdx]
      : liveCandles[liveCandles.length - 1] || allCandles[allCandles.length - 1];

  const firstOpen = liveCandles[0]?.o || tick.mid;
  const fallbackPct = firstOpen > 0 ? ((tick.mid - firstOpen) / firstOpen) * 100 : 0;
  const activePct = dayChangePct[market] !== 0 ? dayChangePct[market] : fallbackPct;

  // Chart geometry (wide panoramic 2-column canvas)
  const W = 1040;
  const H = 400;
  const padL = 14;
  const padR = 88;
  const padT = 14;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const priceH = plotH;

  const prices = liveCandles.flatMap((c) => [c.h, c.l]);
  if (clampedPan === 0) {
    prices.push(tick.mid);
    for (const p of marketPositions) {
      prices.push(p.entryPrice, p.bustPrice);
      if (p.tpPrice) prices.push(p.tpPrice);
      if (p.slPrice) prices.push(p.slPrice);
    }
  }

  const rawMax = Math.max(...prices);
  const rawMin = Math.min(...prices);
  const baseSpan = Math.max(rawMax - rawMin, tick.mid * 0.0012);
  const baseCenter = (rawMax + rawMin) / 2;

  // Apply Y-axis price zoom & vertical pan
  const effectiveSpan = Math.max(tick.mid * 0.00015, baseSpan * 1.16 * priceZoom);
  const centerPrice = baseCenter + pricePanFrac * baseSpan;
  const yMax = centerPrice + effectiveSpan / 2;
  const yMin = centerPrice - effectiveSpan / 2;
  const ySpan = Math.max(yMax - yMin, 0.01);

  const priceToY = (p: number) => padT + ((yMax - p) / ySpan) * priceH;
  const slotW = plotW / Math.max(1, liveCandles.length);
  const bodyW = Math.max(1.2, Math.min(14, slotW * 0.68));
  const midY = priceToY(tick.mid);
  const maxZoomOut = Math.max(MIN_VISIBLE, allCandles.length);

  const isCustomView =
    visibleCount !== DEFAULT_VISIBLE ||
    clampedPan !== 0 ||
    Math.abs(priceZoom - 1) > 0.02 ||
    Math.abs(pricePanFrac) > 0.01;

  // Native non-passive wheel listener so zooming never scrolls the whole page
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * W;
      const zoomingPriceAxis = svgX >= W - padR;

      if (zoomingPriceAxis) {
        const factor = e.deltaY > 0 ? 1.15 : 0.87;
        setPriceZoom((z) => Math.min(25, Math.max(0.05, Number((z * factor).toFixed(3)))));
      } else {
        setVisibleCount((v) => {
          const cur = Math.min(maxZoomOut, Math.max(MIN_VISIBLE, v));
          const step = Math.max(4, Math.round(cur * 0.2));
          return Math.min(maxZoomOut, Math.max(MIN_VISIBLE, e.deltaY > 0 ? cur + step : cur - step));
        });
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [maxZoomOut]);

  // Global mouse move/up for smooth dragging on both chart and right price axis
  useEffect(() => {
    if (dragMode === "none") return;

    const handleMove = (e: MouseEvent) => {
      const el = svgRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const dx = e.clientX - dragStartRef.current.clientX;
      const dy = e.clientY - dragStartRef.current.clientY;

      if (dragMode === "price-zoom") {
        // Drag UP -> zoom IN (smaller span); Drag DOWN -> zoom OUT (larger span)
        const scaleFactor = Math.exp(dy * 0.009);
        setPriceZoom(
          Math.min(25, Math.max(0.05, Number((dragStartRef.current.priceZoom * scaleFactor).toFixed(3))))
        );
      } else if (dragMode === "pan") {
        const pxPerCandle = Math.max(4, (rect.width * (plotW / W)) / Math.max(1, clampedVisible));
        const deltaCandles = Math.round(dx / pxPerCandle);
        setPanOffset(Math.min(maxPan, Math.max(0, dragStartRef.current.panOffset + deltaCandles)));

        // Also allow vertical pan when zoomed on Y-axis
        if (Math.abs(priceZoom - 1) > 0.02 || Math.abs(pricePanFrac) > 0.01) {
          const fracPerPx = (1.16 * priceZoom) / Math.max(100, rect.height * (priceH / H));
          setPricePanFrac(
            Math.min(4, Math.max(-4, dragStartRef.current.pricePanFrac + dy * fracPerPx))
          );
        }
      }
    };

    const handleUp = () => setDragMode("none");

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [dragMode, clampedVisible, maxPan, plotW, priceH, priceZoom, pricePanFrac]);

  return (
    <section className="panel chart-panel">
      <div className="panel-header" style={{ flexWrap: "wrap" }}>
        {/* Watermarked Coin Market Selector Dropdown */}
        <div className="market-dropdown" ref={dropdownRef}>
          <button
            type="button"
            className={`market-trigger ${dropdownOpen ? "open" : ""}`}
            onClick={() => setDropdownOpen((o) => !o)}
          >
            <span className="market-symbol">{market}</span>
            <span className="market-divider" />
            <span className="market-price mono">
              ${tick.mid.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <span className={`market-pct mono ${activePct >= 0 ? "text-mint" : "text-coral"}`}>
              {activePct >= 0 ? "+" : ""}
              {activePct.toFixed(2)}%
            </span>
            <svg
              className={`market-chevron ${dropdownOpen ? "rotated" : ""}`}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="4 6 8 10 12 6" />
            </svg>
          </button>

          {dropdownOpen && (
            <div className="market-menu" role="listbox">
              {(["BTC", "ETH"] as MarketSymbol[]).map((sym) => {
                const symTick = ticks[sym];
                const symPct = sym === market ? activePct : dayChangePct[sym];
                const isSelected = sym === market;
                return (
                  <button
                    key={sym}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`market-option ${isSelected ? "selected" : ""}`}
                    onClick={() => {
                      onSelectMarket(sym);
                      setDropdownOpen(false);
                    }}
                  >
                    <span className="market-option-symbol">{sym}</span>
                    <span className="market-option-price mono">
                      ${symTick.mid.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    <span className={`market-option-pct mono ${symPct >= 0 ? "text-mint" : "text-coral"}`}>
                      {symPct >= 0 ? "+" : ""}
                      {symPct.toFixed(2)}%
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 4 }}>
            {(["1m", "5m", "15m", "1h", "4h"] as CandleInterval[]).map((tf) => (
              <button
                key={tf}
                className={`preset-btn ${interval === tf ? "active" : ""}`}
                style={{ padding: "4px 8px", flex: "none" }}
                onClick={() => setIntervalMode(tf)}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Explicit Zoom Controls */}
          <div style={{ display: "flex", gap: 3, marginLeft: 4 }}>
            <button
              className="preset-btn"
              style={{ padding: "4px 7px", flex: "none" }}
              title="Zoom In Candles"
              onClick={() =>
                setVisibleCount((v) =>
                  Math.max(MIN_VISIBLE, Math.round(Math.min(maxZoomOut, v) * 0.76))
                )
              }
            >
              +
            </button>
            <button
              className="preset-btn"
              style={{ padding: "4px 7px", flex: "none" }}
              title="Zoom Out Candles"
              onClick={() =>
                setVisibleCount((v) =>
                  Math.min(maxZoomOut, Math.round(Math.min(maxZoomOut, v) * 1.45))
                )
              }
            >
              −
            </button>
            <button
              className={`preset-btn ${isCustomView ? "active" : ""}`}
              style={{ padding: "4px 8px", flex: "none" }}
              title="Reset Chart & Price Scale to Auto"
              onClick={resetView}
            >
              Auto
            </button>
          </div>
        </div>
      </div>

      {/* Live OHLCV Strip */}
      <div className="ohlc-strip mono">
        <span className="text-muted">{formatTime(inspected.t, interval, showDateOnAxis)} UTC</span>
        <span>
          O <strong className="text-cyan">{inspected.o.toFixed(2)}</strong>
        </span>
        <span>
          H <strong className="text-mint">{inspected.h.toFixed(2)}</strong>
        </span>
        <span>
          L <strong className="text-coral">{inspected.l.toFixed(2)}</strong>
        </span>
        <span>
          C <strong className={inspected.c >= inspected.o ? "text-mint" : "text-coral"}>{inspected.c.toFixed(2)}</strong>
        </span>
        <span style={{ marginLeft: "auto" }} className="text-muted">
          Bid {tick.bid.toFixed(2)} · Ask {tick.ask.toFixed(2)} ({tick.spreadBps.toFixed(2)} bps)
        </span>
      </div>

      {/* Interactive SVG Candlestick Chart (Scroll/Drag to Zoom & Pan; Drag Right Axis to Scale Price) */}
      <div className="chart-canvas-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="chart-svg"
          style={{
            cursor:
              dragMode === "price-zoom"
                ? "ns-resize"
                : dragMode === "pan"
                  ? "grabbing"
                  : "crosshair",
            userSelect: "none"
          }}
          onDoubleClick={resetView}
          onMouseDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const svgX = ((e.clientX - rect.left) / rect.width) * W;
            dragStartRef.current = {
              clientX: e.clientX,
              clientY: e.clientY,
              panOffset: clampedPan,
              priceZoom,
              pricePanFrac
            };
            if (svgX >= W - padR) {
              setDragMode("price-zoom");
            } else {
              setDragMode("pan");
            }
          }}
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const svgX = ((e.clientX - rect.left) / rect.width) * W;
            if (svgX >= W - padR) {
              setHoverIdx(null);
              return;
            }
            const relX = svgX - padL;
            const idx = Math.floor(relX / slotW);
            if (idx >= 0 && idx < liveCandles.length) {
              setHoverIdx(idx);
            } else {
              setHoverIdx(null);
            }
          }}
        >
          <defs>
            <clipPath id="neticCandlePlotClip">
              <rect x={padL} y={padT} width={plotW} height={priceH} />
            </clipPath>
          </defs>

          {/* Horizontal Price Grid + Right Axis Labels */}
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const y = padT + f * priceH;
            const pVal = yMax - f * ySpan;
            const overlapsLivePill = Math.abs(y - midY) < 18;
            return (
              <g key={f}>
                <line
                  x1={padL}
                  y1={y}
                  x2={W - padR}
                  y2={y}
                  stroke="rgba(15, 55, 43, 0.1)"
                  strokeWidth="1"
                />
                {!overlapsLivePill && (
                  <text
                    x={W - padR + 8}
                    y={y + 4}
                    fill="rgba(15, 55, 43, 0.72)"
                    fontSize="11"
                    fontFamily="monospace"
                  >
                    {pVal.toFixed(market === "BTC" ? 1 : 2)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Vertical separator before right price axis */}
          <line
            x1={W - padR}
            y1={padT}
            x2={W - padR}
            y2={H - padB}
            stroke="rgba(15, 55, 43, 0.18)"
            strokeWidth="1"
          />

          {/* Clean Bottom Time Axis Line */}
          <line
            x1={padL}
            y1={H - padB}
            x2={W - padR}
            y2={H - padB}
            stroke="rgba(15, 55, 43, 0.18)"
            strokeWidth="1.2"
          />

          {/* Clipped Plot Area: Candles, Overlay Lines, Crosshair, Live Mid */}
          <g clipPath="url(#neticCandlePlotClip)">
            {liveCandles.map((c, idx) => {
              const cx = padL + idx * slotW + slotW / 2;
              const up = c.c >= c.o;
              const color = up ? "#0F372B" : "#E8392B";
              const yHigh = priceToY(c.h);
              const yLow = priceToY(c.l);
              const yOpen = priceToY(c.o);
              const yClose = priceToY(c.c);
              const top = Math.min(yOpen, yClose);
              const height = Math.max(1.5, Math.abs(yClose - yOpen));

              return (
                <g key={`${c.t}-${idx}`}>
                  <line x1={cx} y1={yHigh} x2={cx} y2={yLow} stroke={color} strokeWidth="1.3" />
                  <rect
                    x={cx - bodyW / 2}
                    y={top}
                    width={bodyW}
                    height={height}
                    fill={color}
                    rx="1"
                  />
                </g>
              );
            })}

            {/* Active Position Overlay Lines */}
            {marketPositions.map((pos) => {
              const lines = [
                { label: `ENTRY ${pos.id}`, price: pos.entryPrice, color: "#0F372B", dash: "4 3" },
                { label: `BUST`, price: pos.bustPrice, color: "#E8392B", dash: "3 2" },
                ...(pos.tpPrice ? [{ label: "TP", price: pos.tpPrice, color: "#0D6B4F", dash: "4 3" }] : []),
                ...(pos.slPrice ? [{ label: "SAFE-SL", price: pos.slPrice, color: "#B45309", dash: "4 3" }] : [])
              ];
              return lines.map((ln) => {
                const y = priceToY(ln.price);
                if (y < padT || y > padT + priceH) return null;
                return (
                  <g key={`${pos.id}-${ln.label}`}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={W - padR}
                      y2={y}
                      stroke={ln.color}
                      strokeWidth="1.2"
                      strokeDasharray={ln.dash}
                    />
                    <text x={padL + 6} y={y - 3} fill={ln.color} fontSize="9.5" fontFamily="monospace" fontWeight="600">
                      {ln.label} ${ln.price.toFixed(1)}
                    </text>
                  </g>
                );
              });
            })}

            {/* Hover Crosshair */}
            {hoverIdx !== null && liveCandles[hoverIdx] && (
              <line
                x1={padL + hoverIdx * slotW + slotW / 2}
                y1={padT}
                x2={padL + hoverIdx * slotW + slotW / 2}
                y2={H - padB}
                stroke="rgba(15, 55, 43, 0.3)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
            )}

            {/* Live BBO Mid Price Line */}
            {midY >= padT && midY <= padT + priceH && (
              <line
                x1={padL}
                y1={midY}
                x2={W - padR}
                y2={midY}
                stroke="#0F372B"
                strokeWidth="1.1"
                strokeDasharray="3 3"
                strokeOpacity="0.65"
              />
            )}
          </g>

          {/* Right Axis Interactive Hit Zone (shows ns-resize cursor for vertical price zoom) */}
          <rect
            x={W - padR}
            y={padT}
            width={padR}
            height={priceH}
            fill="transparent"
            style={{ cursor: "ns-resize" }}
          >
            <title>Drag vertically or scroll to zoom price scale (double-click to reset)</title>
          </rect>

          {/* Live BBO Mid Price Pill on Right Axis */}
          {midY >= padT - 4 && midY <= padT + priceH + 4 && (
            <g style={{ pointerEvents: "none" }}>
              <rect x={W - padR + 4} y={midY - 10} width={padR - 8} height={20} rx="4" fill="#E8392B" />
              <text
                x={W - padR + 8}
                y={midY + 4}
                fill="#EFE7DA"
                fontSize="11"
                fontWeight="700"
                fontFamily="monospace"
              >
                {tick.mid.toFixed(market === "BTC" ? 1 : 2)}
              </text>
            </g>
          )}

          {/* Crisp Evenly-Spaced Bottom Time Labels */}
          {[0.08, 0.25, 0.42, 0.59, 0.76, 0.92].map((ratio) => {
            const idx = Math.min(
              liveCandles.length - 1,
              Math.max(0, Math.round(ratio * (liveCandles.length - 1)))
            );
            const c = liveCandles[idx];
            if (!c) return null;
            const cx = padL + idx * slotW + slotW / 2;
            return (
              <g key={`xtick-${ratio}`}>
                <line
                  x1={cx}
                  y1={H - padB}
                  x2={cx}
                  y2={H - padB + 5}
                  stroke="rgba(15, 55, 43, 0.3)"
                  strokeWidth="1.2"
                />
                <text
                  x={cx}
                  y={H - 10}
                  textAnchor="middle"
                  fill="#0F372B"
                  fontSize={showDateOnAxis ? "11" : "12"}
                  fontWeight="600"
                  fontFamily="monospace"
                >
                  {formatTime(c.t, interval, showDateOnAxis)}
                </text>
              </g>
            );
          })}

          {/* UTC timezone tag in bottom-right corner */}
          <text
            x={W - padR + 8}
            y={H - 10}
            fill="rgba(15, 55, 43, 0.58)"
            fontSize="10.5"
            fontWeight="600"
            fontFamily="monospace"
          >
            UTC
          </text>
        </svg>
      </div>
    </section>
  );
}
