import type { MarketSymbol, NetworkMode } from "@epb/sdk";
import type { LiveBboTick } from "../hooks/useMarketData";

interface LandingPageProps {
  network: NetworkMode;
  ticks: Record<MarketSymbol, LiveBboTick>;
  onEnterTrade: () => void;
  onEnterWallet: () => void;
  onEnterDashboard: () => void;
}

export function LandingPage({
  network,
  ticks,
  onEnterTrade,
  onEnterWallet,
  onEnterDashboard
}: LandingPageProps) {
  const btc = ticks.BTC;
  const eth = ticks.ETH;

  const formattedBtc =
    btc.mid > 0
      ? `$${Math.round(btc.mid).toLocaleString("en-US")}`
      : "$—";
  const formattedEth =
    eth.mid > 0
      ? `$${eth.mid.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "$—";

  return (
    <div className="hero-root">
      {/* Full-bleed atmospheric Bone-to-Bottle-Green cliffside backdrop */}
      <div className="hero-bg-layer" aria-hidden="true">
        <div className="hero-bg-photo" />
        <div className="hero-bg-scrim" />
      </div>

      {/* Top Navigation Bar */}
      <header className="hero-nav">
        <button type="button" className="hero-brand" onClick={onEnterTrade} title="Netic">
          <img src="/netic-mascot.svg" alt="Netic" className="hero-brand-icon" />
          <span className="hero-brand-name">Netic</span>
        </button>

        <nav className="hero-nav-links" aria-label="Landing Navigation">
          <button type="button" className="hero-nav-link" onClick={onEnterTrade}>
            Trade
          </button>
          <button type="button" className="hero-nav-link" onClick={onEnterWallet}>
            Wallet
          </button>
          <button type="button" className="hero-nav-link" onClick={onEnterDashboard}>
            Dashboard
          </button>
        </nav>

        <button type="button" className="hero-nav-cta" onClick={onEnterTrade}>
          Trade
        </button>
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
            <span>{network === "mainnet" ? "ELYSIUM 99901" : "TESTNET 99801"}</span>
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
              <button type="button" className="hero-primary-pill" onClick={onEnterTrade}>
                <span>Start trading</span>
                <span className="hero-arrow" aria-hidden="true">
                  →
                </span>
              </button>
              <button type="button" className="hero-secondary-link" onClick={onEnterDashboard}>
                View live telemetry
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

        {/* Right Floating Frosted Glass Telemetry */}
        <aside className="hero-right">
          <button
            type="button"
            className="hero-status-pill"
            onClick={onEnterTrade}
            title="Live Elysium Mainnet 100ms block rail"
          >
            <span className="hero-dot-live" aria-hidden="true" />
            <span>
              {network === "mainnet" ? "Elysium 99901 · 100ms live" : "Testnet 99801 · 100ms"}
            </span>
          </button>

          <button
            type="button"
            className="hero-glass-card"
            onClick={onEnterTrade}
            aria-label="Open BTC 1000x Perpetual Terminal"
          >
            <div className="hero-card-eyebrow">
              <span>LIVE</span>
              <span>·</span>
              <span>BTC-PERP</span>
              <span>·</span>
              <span>HL 1:1</span>
            </div>

            <div className="hero-card-price-row">
              <span className="hero-card-price">{formattedBtc}</span>
              <span className="hero-card-unit">/ 1000×</span>
            </div>

            <div className="hero-card-foot">
              <span className="hero-dot-soft" aria-hidden="true" />
              <span>ETH {formattedEth} · Safe-SL active</span>
            </div>
          </button>
        </aside>
      </main>
    </div>
  );
}
