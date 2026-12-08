import { useEffect, useState } from "react";
import { HYPERLIQUID_ENDPOINTS, type MarketSymbol, type NetworkMode } from "@epb/sdk";
import type { LiveBboTick } from "../hooks/useMarketData";

interface LandingPageProps {
  network: NetworkMode;
  ticks: Record<MarketSymbol, LiveBboTick>;
  onEnterTrade: (market?: MarketSymbol) => void;
  onEnterWallet: () => void;
  onEnterDashboard: () => void;
  onEnterDocs: () => void;
}

export function LandingPage({
  network,
  ticks,
  onEnterTrade,
  onEnterWallet,
  onEnterDashboard,
  onEnterDocs
}: LandingPageProps) {
  const btc = ticks.BTC;
  const eth = ticks.ETH;
  const [dayChangePct, setDayChangePct] = useState<Record<MarketSymbol, number | null>>({
    BTC: null,
    ETH: null
  });

  // Live 24h % change for BTC & ETH straight from Hyperliquid Mainnet metaAndAssetCtxs
  useEffect(() => {
    let cancelled = false;
    const load24h = async () => {
      try {
        const resp = await fetch(HYPERLIQUID_ENDPOINTS.mainnet.info, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "metaAndAssetCtxs" })
        });
        if (!resp.ok || cancelled) return;
        const json = (await resp.json()) as [
          { universe: Array<{ name: string }> },
          Array<{ prevDayPx?: string; midPx?: string; markPx?: string }>
        ];
        const universe = json?.[0]?.universe ?? [];
        const ctxs = json?.[1] ?? [];
        const next: Record<MarketSymbol, number | null> = { BTC: null, ETH: null };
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
    void load24h();
    const timer = window.setInterval(() => void load24h(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const formattedBtc =
    btc.mid > 0
      ? `$${btc.mid.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`
      : "$—";
  const formattedEth =
    eth.mid > 0
      ? `$${eth.mid.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "$—";

  const formatPct = (val: number | null) => {
    if (val === null || !Number.isFinite(val)) return "—";
    return `${val >= 0 ? "+" : ""}${val.toFixed(2)}%`;
  };

  return (
    <div className="hero-root">
      {/* Full-bleed atmospheric Bone-to-Bottle-Green cliffside backdrop */}
      <div className="hero-bg-layer" aria-hidden="true">
        <div className="hero-bg-photo" />
        <div className="hero-bg-scrim" />
      </div>

      {/* Top Navigation Bar */}
      <header className="hero-nav">
        <a
          href="https://www.netictrade.xyz/"
          className="hero-brand"
          title="Netic"
        >
          <span className="hero-brand-name">
            Netic<span className="hero-brand-dot" aria-hidden="true">.</span>
          </span>
        </a>

        <nav className="hero-nav-links" aria-label="Landing Navigation">
          <button type="button" className="hero-nav-link" onClick={() => onEnterTrade()}>
            Trade
          </button>
          <button type="button" className="hero-nav-link" onClick={onEnterWallet}>
            Wallet
          </button>
          <button type="button" className="hero-nav-link" onClick={onEnterDashboard}>
            Dashboard
          </button>
          <button type="button" className="hero-nav-link" onClick={onEnterDocs}>
            Docs
          </button>
        </nav>

        <div aria-hidden="true" />
      </header>

      {/* Main Split Editorial Stage */}
      <main className="hero-stage">
        {/* Left Atmospheric Editorial Column */}
        <section className="hero-left">
          <div className="hero-eyebrow">
            <span className="hero-dot" aria-hidden="true" />
            <span>1000X PERPETUALS</span>
            <span className="hero-sep">·</span>
            <span>4-SECOND RAIL</span>
            <span className="hero-sep">·</span>
            <span>{network === "mainnet" ? "ELYSIUM" : "ELYSIUM TESTNET"}</span>
          </div>

          <h1 className="hero-headline">
            Trade where
            <br />
            latency ends.
          </h1>

          <div className="hero-bottom-block">
            <p className="hero-lead">
              1000x perpetuals bolted to Elysium&apos;s 100ms blocks. 4-second liquidity rail and
              automated protection, built natively on Elysium.
            </p>

            <div className="hero-cta-row">
              <button type="button" className="hero-primary-pill" onClick={() => onEnterTrade()}>
                <span>Start trading</span>
                <span className="hero-arrow" aria-hidden="true">
                  →
                </span>
              </button>
            </div>

            <div className="hero-metrics">
              <span>
                <strong>100ms</strong> Elysium blocks
              </span>
              <span className="hero-metric-dot">·</span>
              <span>
                <strong>~4s</strong> liquidity rail
              </span>
              <span className="hero-metric-dot">·</span>
              <span>
                <strong>0%</strong> slippage &amp; funding
              </span>
            </div>
          </div>
        </section>

        {/* Right Floating Frosted Glass Dual Market Card (Versi 1) */}
        <aside className="hero-right">
          <div className="hero-markets-card" aria-label="Live Perpetual Markets">
            <div className="hero-markets-head">
              <span>LIVE MARKETS</span>
              <span className="hero-markets-badge">
                <span className="hero-markets-dot" aria-hidden="true" />
                1000×
              </span>
            </div>

            <button
              type="button"
              className="hero-market-row hero-market-row-divider"
              onClick={() => onEnterTrade("BTC")}
            >
              <div className="hero-market-left">
                <span className="hero-market-pair">BTC-PERP</span>
                <span className="hero-market-sub">0% funding</span>
              </div>
              <div className="hero-market-right">
                <span className="hero-market-px">{formattedBtc}</span>
                <span
                  className={`hero-market-pct ${
                    (dayChangePct.BTC ?? 0) >= 0 ? "up" : "down"
                  }`}
                >
                  {formatPct(dayChangePct.BTC)}
                </span>
              </div>
            </button>

            <button
              type="button"
              className="hero-market-row"
              onClick={() => onEnterTrade("ETH")}
            >
              <div className="hero-market-left">
                <span className="hero-market-pair">ETH-PERP</span>
                <span className="hero-market-sub">0% slippage</span>
              </div>
              <div className="hero-market-right">
                <span className="hero-market-px">{formattedEth}</span>
                <span
                  className={`hero-market-pct ${
                    (dayChangePct.ETH ?? 0) >= 0 ? "up" : "down"
                  }`}
                >
                  {formatPct(dayChangePct.ETH)}
                </span>
              </div>
            </button>
          </div>
        </aside>
      </main>
    </div>
  );
}
