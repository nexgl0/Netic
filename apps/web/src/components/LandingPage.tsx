import { useEffect, useMemo, useRef, useState } from "react";
import { HYPERLIQUID_ENDPOINTS, type MarketSymbol, type NetworkMode } from "@epb/sdk";
import type { LiveBboTick } from "../hooks/useMarketData";

interface LandingPageProps {
  network: NetworkMode;
  ticks: Record<MarketSymbol, LiveBboTick>;
  onEnterTrade: () => void;
  onEnterDocs: () => void;
}

interface MiniCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

const ASCII_GLYPHS = [" ", " ", ".", "·", ":", "-", "+", "x", "#"];

/**
 * Full-viewport generative ASCII topographic wave background inspired by Swiss editorial
 * trading terminals, rendered in Netic Bottle Green ink over warm Bone paper.
 */
function AsciiTerrainCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let lastDraw = 0;
    let width = 0;
    let height = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener("resize", resize);

    const cellW = 11;
    const cellH = 14;

    const render = (now: number) => {
      rafId = window.requestAnimationFrame(render);
      // Smooth 20fps ambient drift keeps CPU usage negligible
      if (now - lastDraw < 50) return;
      lastDraw = now;

      const t = now * 0.00038;
      ctx.clearRect(0, 0, width, height);
      ctx.font = '11px "SF Mono", ui-monospace, Menlo, Consolas, monospace';
      ctx.textBaseline = "top";

      const cols = Math.ceil(width / cellW);
      const rows = Math.ceil(height / cellH);

      for (let r = 0; r < rows; r++) {
        const ny = r / Math.max(1, rows);
        const y = r * cellH;
        for (let c = 0; c < cols; c++) {
          const nx = c / Math.max(1, cols);
          // Organic topographic wave field with quiet central-right clearing behind hero
          const w1 = Math.sin(nx * 7.2 + t) * Math.cos(ny * 5.4 - t * 0.7);
          const w2 = Math.sin((nx * 3.8 - ny * 4.6) * 2.1 + t * 1.15) * 0.55;
          const w3 = Math.cos(Math.hypot(nx - 0.16, ny - 0.52) * 8.5 - t * 0.9) * 0.48;
          const edgeBoost =
            Math.max(0, 0.34 - nx) * 0.85 + Math.max(0, nx - 0.72) * 0.75 + Math.max(0, ny - 0.75) * 0.5;
          const centerQuiet = Math.exp(-Math.pow((nx - 0.54) * 3.1, 2) - Math.pow((ny - 0.44) * 2.8, 2));

          const density = Math.max(
            0,
            Math.min(1, (w1 + w2 + w3) * 0.28 + 0.42 + edgeBoost - centerQuiet * 0.58)
          );
          const glyphIdx = Math.floor(density * (ASCII_GLYPHS.length - 1));
          const ch = ASCII_GLYPHS[glyphIdx];
          if (ch === " ") continue;

          const alpha = 0.08 + density * 0.2;
          ctx.fillStyle = `rgba(15, 55, 43, ${alpha.toFixed(3)})`;
          ctx.fillText(ch, c * cellW, y);
        }
      }
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="landing-ascii-canvas" aria-hidden="true" />;
}

export function LandingPage({ network, ticks, onEnterTrade, onEnterDocs }: LandingPageProps) {
  const btc = ticks.BTC;
  const eth = ticks.ETH;

  const [tickerTape, setTickerTape] = useState<number[]>(() =>
    Array.from({ length: 16 }, () => btc.mid)
  );
  const [miniCandles, setMiniCandles] = useState<MiniCandle[]>([]);

  // Append live BTC price into top editorial ticker ribbon
  useEffect(() => {
    if (!Number.isFinite(btc.mid) || btc.mid <= 0) return;
    setTickerTape((prev) => {
      if (prev[prev.length - 1] === btc.mid && prev.length >= 16) return prev;
      return [...prev.slice(-15), btc.mid];
    });
  }, [btc.mid, btc.updatedAt]);

  // Load real recent 1m BTC candles from Hyperliquid Mainnet for the floating terminal preview
  useEffect(() => {
    let cancelled = false;
    const loadPreview = async () => {
      try {
        const endTime = Date.now();
        const startTime = endTime - 90 * 60_000;
        const resp = await fetch(HYPERLIQUID_ENDPOINTS.mainnet.info, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "candleSnapshot",
            req: { coin: "BTC", interval: "1m", startTime, endTime }
          })
        });
        if (!resp.ok || cancelled) return;
        const raw = (await resp.json()) as Array<{
          t: number;
          o: string;
          h: string;
          l: string;
          c: string;
        }>;
        if (!Array.isArray(raw) || raw.length < 4 || cancelled) return;
        setMiniCandles(
          raw.slice(-84).map((x) => ({
            t: Number(x.t),
            o: Number(x.o),
            h: Number(x.h),
            l: Number(x.l),
            c: Number(x.c)
          }))
        );
      } catch {
        // Fallback line drawn smoothly from live BTC price
      }
    };
    void loadPreview();
    const timer = window.setInterval(() => void loadPreview(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Build crisp SVG spark/candle path for the floating terminal preview
  const previewSeries = useMemo(() => {
    if (miniCandles.length >= 4) {
      const updated = miniCandles.slice();
      const last = updated[updated.length - 1];
      if (btc.source !== "local-sim" && btc.mid > 0) {
        updated[updated.length - 1] = {
          ...last,
          c: btc.mid,
          h: Math.max(last.h, btc.mid),
          l: Math.min(last.l, btc.mid)
        };
      }
      return updated;
    }
    // Gentle placeholder wave centered around live BTC mid until snapshot resolves
    const base = btc.mid > 0 ? btc.mid : 47500;
    return Array.from({ length: 64 }, (_, i) => {
      const o = base + Math.sin(i * 0.22) * base * 0.0022;
      const c = base + Math.sin((i + 1) * 0.22) * base * 0.0022;
      return {
        t: Date.now() - (64 - i) * 60_000,
        o,
        h: Math.max(o, c) + base * 0.0005,
        l: Math.min(o, c) - base * 0.0005,
        c
      };
    });
  }, [miniCandles, btc.mid, btc.source]);

  const { minP, maxP, pctMove } = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const c of previewSeries) {
      if (c.l < min) min = c.l;
      if (c.h > max) max = c.h;
    }
    const span = Math.max(max - min, (btc.mid || 1) * 0.001);
    const first = previewSeries[0]?.o || btc.mid;
    const last = previewSeries[previewSeries.length - 1]?.c || btc.mid;
    return {
      minP: min - span * 0.12,
      maxP: max + span * 0.12,
      pctMove: first > 0 ? ((last - first) / first) * 100 : 0
    };
  }, [previewSeries, btc.mid]);

  const chartW = 420;
  const chartH = 185;
  const pToY = (p: number) => ((maxP - p) / Math.max(0.01, maxP - minP)) * (chartH - 18) + 9;
  const lastPrice = previewSeries[previewSeries.length - 1]?.c || btc.mid;

  return (
    <div className="landing-root">
      <AsciiTerrainCanvas />

      {/* Top Live Price Ribbon */}
      <div className="landing-ticker-bar" aria-label="Live Hyperliquid BTC Price Feed">
        <div className="landing-ticker-track">
          {tickerTape.map((px, idx) => (
            <span key={idx} className="landing-ticker-item">
              {px.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })}
            </span>
          ))}
        </div>
      </div>

      {/* Subtle Top-Right Network Badge */}
      <div className="landing-top-right">
        <button
          type="button"
          className="landing-globe-btn"
          onClick={onEnterTrade}
          title={`Netic · Elysium ${network === "mainnet" ? "Mainnet (99901)" : "Testnet (99801)"}`}
        >
          <span className="landing-live-dot" />
          <span>{network === "mainnet" ? "ELYSIUM 99901" : "TESTNET 99801"}</span>
        </button>
      </div>

      {/* Main Editorial Split Stage */}
      <main className="landing-stage">
        {/* Left Hero Typography & CTAs */}
        <section className="landing-hero">
          <div className="landing-wordmark-row">
            <h1 className="landing-wordmark">
              netic<span className="landing-underscore" aria-hidden="true" />
            </h1>
          </div>

          <ul className="landing-points">
            <li>1000x leverage</li>
            <li>4s elysium fast-bridge</li>
            <li>100ms safe-sl protection</li>
            <li className="landing-point-accent">
              <span className="landing-mini-bar" aria-hidden="true" />
              fully onchain on elysium &amp; hyperliquid
            </li>
          </ul>

          <div className="landing-cta-row">
            <button type="button" className="landing-btn landing-btn-primary" onClick={onEnterTrade}>
              [ TRADE ]
            </button>
            <button type="button" className="landing-btn" onClick={onEnterDocs}>
              [ DOCS ]
            </button>
          </div>
        </section>

        {/* Right Floating Live Terminal Preview */}
        <section
          className="landing-preview-wrap"
          onClick={onEnterTrade}
          role="button"
          tabIndex={0}
          aria-label="Open Netic Trading Terminal"
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onEnterTrade();
            }
          }}
        >
          <div className="landing-preview-card">
            {/* Miniature Top Bar */}
            <div className="lp-topbar">
              <div className="lp-topbar-left">
                <span className="lp-brand">
                  netic<span className="lp-brand-bar" />
                </span>
                <span className="lp-nav active">Trade</span>
                <span className="lp-nav">Wallet</span>
                <span className="lp-nav">Dashboard</span>
                <span className="lp-nav">Docs</span>
              </div>
              <div className="lp-topbar-right">
                <span className="lp-chip">Deposit</span>
                <span className="lp-chip lp-chip-accent">Launch App ↗</span>
              </div>
            </div>

            {/* Miniature Body: Live Chart + Order Ticket */}
            <div className="lp-body">
              <div className="lp-chart-col">
                <div className="lp-chart-head">
                  <span className="lp-pair">BTC</span>
                  <span className="lp-px">
                    ${lastPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span className={`lp-pct ${pctMove >= 0 ? "up" : "down"}`}>
                    {pctMove >= 0 ? "+" : ""}
                    {pctMove.toFixed(2)}%
                  </span>
                  <span className="lp-meta">
                    ETH ${eth.mid.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span className="lp-meta">HL 1:1 WS</span>
                </div>

                <div className="lp-chart-canvas">
                  <span className="lp-watermark" aria-hidden="true">
                    netic
                  </span>
                  <svg viewBox={`0 0 ${chartW} ${chartH}`} className="lp-svg" preserveAspectRatio="none">
                    {[0.2, 0.5, 0.8].map((f) => (
                      <line
                        key={f}
                        x1="0"
                        y1={chartH * f}
                        x2={chartW}
                        y2={chartH * f}
                        stroke="rgba(15, 55, 43, 0.08)"
                        strokeWidth="1"
                      />
                    ))}
                    {previewSeries.map((c, idx) => {
                      const step = chartW / Math.max(1, previewSeries.length);
                      const cx = idx * step + step * 0.5;
                      const bw = Math.max(1.8, step * 0.62);
                      const yH = pToY(c.h);
                      const yL = pToY(c.l);
                      const yO = pToY(c.o);
                      const yC = pToY(c.c);
                      const up = c.c >= c.o;
                      const color = up ? "#0F372B" : "#E8392B";
                      return (
                        <g key={c.t}>
                          <line x1={cx} y1={yH} x2={cx} y2={yL} stroke={color} strokeWidth="0.9" />
                          <rect
                            x={cx - bw / 2}
                            y={Math.min(yO, yC)}
                            width={bw}
                            height={Math.max(1.4, Math.abs(yC - yO))}
                            fill={color}
                          />
                        </g>
                      );
                    })}
                    {/* Live Price Line */}
                    <line
                      x1="0"
                      y1={pToY(lastPrice)}
                      x2={chartW}
                      y2={pToY(lastPrice)}
                      stroke="#E8392B"
                      strokeWidth="0.8"
                      strokeDasharray="3 3"
                    />
                  </svg>
                </div>
              </div>

              {/* Miniature Right Order Ticket */}
              <div className="lp-ticket">
                <div className="lp-kv">
                  <span>Rail</span>
                  <strong>Elysium 99901</strong>
                </div>
                <div className="lp-kv">
                  <span>Latency</span>
                  <strong>100ms Safe-SL</strong>
                </div>
                <div className="lp-sides">
                  <span className="lp-side long">Long</span>
                  <span className="lp-side">Short</span>
                </div>
                <div className="lp-kv">
                  <span>Leverage</span>
                  <strong>1000×</strong>
                </div>
                <div className="lp-slider-track">
                  <div className="lp-slider-fill" />
                </div>
                <div className="lp-kv">
                  <span>Slippage / Funding</span>
                  <strong>0% / 0%</strong>
                </div>
                <div className="lp-place-btn">Open Terminal</div>
              </div>
            </div>

            {/* Miniature Bottom Positions Strip */}
            <div className="lp-footer">
              <div className="lp-footer-row header">
                <span>MARKET</span>
                <span>NOTIONAL</span>
                <span>ENTRY</span>
                <span>SAFE-SL</span>
                <span>RAIL</span>
              </div>
              <div className="lp-footer-row">
                <span>
                  <strong>BTC</strong> 1000× L
                </span>
                <span>$50,000</span>
                <span>${lastPrice.toLocaleString("en-US", { maximumFractionDigits: 1 })}</span>
                <span className="up">100ms Active</span>
                <span>Elysium</span>
              </div>
              <div className="lp-footer-row">
                <span>
                  <strong>ETH</strong> 500× L
                </span>
                <span>$25,000</span>
                <span>${eth.mid.toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>
                <span className="up">100ms Active</span>
                <span>HyperEVM</span>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
