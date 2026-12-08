import { useEffect, useState } from "react";
import {
  computePaperMint,
  simulatePapertradeClose,
  type MarketSymbol,
  type NetworkMode
} from "@epb/sdk";
import { HeaderBar } from "./components/HeaderBar";
import { FastBridgePanel } from "./components/FastBridgePanel";
import { TradingPanel, type OpenPosition } from "./components/TradingPanel";
import { PositionsTable, type ClosedPositionRecord } from "./components/PositionsTable";
import { RiskAnalyticsView } from "./components/RiskAnalyticsView";
import { WalletView } from "./components/WalletView";
import { DocsView } from "./components/DocsView";
import { HyperliquidChart } from "./components/HyperliquidChart";
import { WithdrawModal, type WithdrawChainId } from "./components/WithdrawModal";
import { LandingPage } from "./components/LandingPage";
import { useWallet } from "./hooks/useWallet";
import { useMarketData } from "./hooks/useMarketData";

type AppRoute = "landing" | "terminal" | "wallet" | "risk" | "docs";

function parsePathname(pathname: string): AppRoute {
  const clean = pathname.replace(/\/+$/, "").toLowerCase();
  if (clean === "/trade" || clean === "/terminal") return "terminal";
  if (clean === "/wallet") return "wallet";
  if (clean === "/dashboard" || clean === "/risk") return "risk";
  if (clean === "/docs") return "docs";
  return "landing";
}

function routeToPathname(route: AppRoute): string {
  switch (route) {
    case "terminal":
      return "/trade";
    case "wallet":
      return "/wallet";
    case "risk":
      return "/dashboard";
    case "docs":
      return "/docs";
    default:
      return "/";
  }
}

interface PersistedAccountState {
  elysiumUsdc: number;
  papertradeUsdc: number;
  paperTokens: number;
  positions: OpenPosition[];
  history: ClosedPositionRecord[];
}

const TESTNET_DEFAULT_ACCOUNT_STATE: PersistedAccountState = {
  elysiumUsdc: 5_000,
  papertradeUsdc: 1_250,
  paperTokens: 0,
  positions: [],
  history: []
};

const MAINNET_DEFAULT_ACCOUNT_STATE: PersistedAccountState = {
  elysiumUsdc: 0,
  papertradeUsdc: 0,
  paperTokens: 0,
  positions: [],
  history: []
};

function loadAccountState(
  storageKey: string,
  fallback: PersistedAccountState
): PersistedAccountState | null {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAccountState>;
    return {
      elysiumUsdc:
        typeof parsed.elysiumUsdc === "number" && Number.isFinite(parsed.elysiumUsdc)
          ? parsed.elysiumUsdc
          : fallback.elysiumUsdc,
      papertradeUsdc:
        typeof parsed.papertradeUsdc === "number" && Number.isFinite(parsed.papertradeUsdc)
          ? parsed.papertradeUsdc
          : fallback.papertradeUsdc,
      paperTokens:
        typeof parsed.paperTokens === "number" && Number.isFinite(parsed.paperTokens)
          ? parsed.paperTokens
          : fallback.paperTokens,
      positions: Array.isArray(parsed.positions) ? parsed.positions : [],
      history: Array.isArray(parsed.history) ? parsed.history : []
    };
  } catch {
    return null;
  }
}

export function App() {
  const network: NetworkMode =
    import.meta.env.VITE_EPB_NETWORK === "testnet" ? "testnet" : "mainnet";
  const initialAccountState =
    network === "mainnet" ? MAINNET_DEFAULT_ACCOUNT_STATE : TESTNET_DEFAULT_ACCOUNT_STATE;
  const [route, setRoute] = useState<AppRoute>(() => parsePathname(window.location.pathname));
  const [selectedMarket, setSelectedMarket] = useState<MarketSymbol>("BTC");
  const [depositModalOpen, setDepositModalOpen] = useState(false);
  const [withdrawModalOpen, setWithdrawModalOpen] = useState(false);

  const navigate = (next: AppRoute) => {
    setRoute(next);
    const targetPath = routeToPathname(next);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, "", targetPath);
    }
  };

  useEffect(() => {
    const onPopState = () => setRoute(parsePathname(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const activeTab: "terminal" | "wallet" | "risk" | "docs" =
    route === "landing" ? "terminal" : route;

  const [elysiumUsdc, setElysiumUsdc] = useState(initialAccountState.elysiumUsdc);
  const [papertradeUsdc, setPapertradeUsdc] = useState(initialAccountState.papertradeUsdc);
  const [queuedUsdc] = useState(0);
  const [paperTokens, setPaperTokens] = useState(initialAccountState.paperTokens);
  const [positions, setPositions] = useState<OpenPosition[]>(initialAccountState.positions);
  const [history, setHistory] = useState<ClosedPositionRecord[]>(initialAccountState.history);
  const [lastEventBanner, setLastEventBanner] = useState<{
    kind: "liq" | "tp" | "sl" | "manual";
    text: string;
  } | null>(null);

  const {
    wallet,
    connectWallet,
    disconnectWallet,
    switchToElysium,
    registerSessionKey,
    revokeLocalSessionKey
  } = useWallet(network);
  const { ticks, risk, solverApiUrl } = useMarketData();

  // Per-wallet localStorage persistence for balances, open positions, TP/SL brackets & trade history
  const accountStorageKey = wallet.address
    ? `netic.account.v1:${network}:${wallet.address.toLowerCase()}`
    : null;
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!accountStorageKey) {
      setHydratedKey(null);
      return;
    }
    const saved = loadAccountState(accountStorageKey, initialAccountState);
    if (saved) {
      setElysiumUsdc(saved.elysiumUsdc);
      setPapertradeUsdc(saved.papertradeUsdc);
      setPaperTokens(saved.paperTokens);
      setPositions(saved.positions);
      setHistory(saved.history);
    } else {
      setElysiumUsdc(initialAccountState.elysiumUsdc);
      setPapertradeUsdc(initialAccountState.papertradeUsdc);
      setPaperTokens(initialAccountState.paperTokens);
      setPositions(initialAccountState.positions);
      setHistory(initialAccountState.history);
    }
    setHydratedKey(accountStorageKey);
  }, [accountStorageKey]);

  useEffect(() => {
    if (!accountStorageKey || hydratedKey !== accountStorageKey) return;
    try {
      const payload: PersistedAccountState = {
        elysiumUsdc,
        papertradeUsdc,
        paperTokens,
        positions,
        history
      };
      window.localStorage.setItem(accountStorageKey, JSON.stringify(payload));
    } catch {
      // Ignore storage quota / private browsing errors
    }
  }, [accountStorageKey, hydratedKey, elysiumUsdc, papertradeUsdc, paperTokens, positions, history]);

  const settlePosition = (
    pos: OpenPosition,
    exitPrice: number,
    reason: ClosedPositionRecord["closeReason"]
  ) => {
    const isHardBust =
      reason === "HARD_LIQUIDATION" ||
      (pos.isLong ? exitPrice <= pos.bustPrice : exitPrice >= pos.bustPrice);

    let netPnl: number;
    let lossMintBasis = 0;

    if (isHardBust) {
      // Contract Set 2: crossing bust price (or closing at/past bust) forfeits 100% isolated margin,
      // charges 0 builder fee, and mints $PAPER on full lost margin.
      netPnl = -pos.marginUsd;
      lossMintBasis = pos.marginUsd;
    } else {
      const sim = simulatePapertradeClose({
        market: pos.market,
        isLong: pos.isLong,
        entryPrice: pos.entryPrice,
        exitPrice,
        marginUsd: pos.marginUsd,
        leverage: pos.leverage,
        curveMode: risk.activePayoutCurve,
        useBuilderCode: true,
        queueEmpty: !risk.lpHealth.isQueueActive
      });
      netPnl = sim.netTraderPnlUsd;
      lossMintBasis = sim.paperMintBasisUsd;
    }

    const mintedPaper =
      lossMintBasis > 0
        ? computePaperMint({
            currentSupply: 10_000_000,
            lossBasisUsd: lossMintBasis,
            trackedLpUsdBefore: risk.lpBuckets.trackedLpUsd,
            insolventDurationSeconds: risk.lpBuckets.insolventSinceTs
              ? Math.max(0, Math.floor(Date.now() / 1000) - risk.lpBuckets.insolventSinceTs)
              : 0
          }).mintedPaper
        : 0;

    const returnedMargin = Math.max(0, pos.marginUsd + netPnl);
    const finalReason: ClosedPositionRecord["closeReason"] = isHardBust
      ? "HARD_LIQUIDATION"
      : reason;

    const record: ClosedPositionRecord = {
      id: pos.id,
      market: pos.market,
      isLong: pos.isLong,
      entryPrice: pos.entryPrice,
      exitPrice,
      marginUsd: pos.marginUsd,
      leverage: pos.leverage,
      netPnlUsd: Number(netPnl.toFixed(2)),
      mintedPaper: Number(mintedPaper.toFixed(4)),
      closeReason: finalReason,
      closedAt: Date.now()
    };

    return { returnedMargin, mintedPaper, record };
  };

  // Real-time Liquidation Keeper + Elysium 100ms TP/SL Keeper loop
  useEffect(() => {
    if (positions.length === 0) return;

    const survivors: OpenPosition[] = [];
    const newlyClosed: ClosedPositionRecord[] = [];
    let totalReturned = 0;
    let totalMinted = 0;
    let banner: { kind: "liq" | "tp" | "sl"; text: string } | null = null;

    for (const pos of positions) {
      const mid = ticks[pos.market].mid;
      const hitBust = pos.isLong ? mid <= pos.bustPrice : mid >= pos.bustPrice;
      const hitSl =
        !hitBust &&
        pos.slPrice !== undefined &&
        (pos.isLong ? mid <= pos.slPrice : mid >= pos.slPrice);
      const hitTp =
        !hitBust &&
        pos.tpPrice !== undefined &&
        (pos.isLong ? mid >= pos.tpPrice : mid <= pos.tpPrice);

      if (hitBust) {
        const res = settlePosition(pos, mid, "HARD_LIQUIDATION");
        totalReturned += res.returnedMargin;
        totalMinted += res.mintedPaper;
        newlyClosed.push(res.record);
        banner = {
          kind: "liq",
          text: `AUTO-LIQUIDATED (HARD BUST): ${pos.id} (${pos.isLong ? "LONG" : "SHORT"} ${pos.market} ${pos.leverage}×) crossed bust $${pos.bustPrice.toLocaleString()} @ $${mid.toLocaleString()} — forfeited $${pos.marginUsd.toFixed(2)} margin, minted +${res.record.mintedPaper} $PAPER.`
        };
      } else if (hitSl) {
        const res = settlePosition(pos, mid, "ELYSIUM_SL");
        totalReturned += res.returnedMargin;
        totalMinted += res.mintedPaper;
        newlyClosed.push(res.record);
        banner = {
          kind: "sl",
          text: `ELYSIUM 100ms SAFE-SL EXECUTED: ${pos.id} closed @ $${mid.toLocaleString()} before bust $${pos.bustPrice.toLocaleString()} — salvaged $${res.returnedMargin.toFixed(2)} margin & minted +${res.record.mintedPaper} $PAPER.`
        };
      } else if (hitTp) {
        const res = settlePosition(pos, mid, "ELYSIUM_TP");
        totalReturned += res.returnedMargin;
        totalMinted += res.mintedPaper;
        newlyClosed.push(res.record);
        banner = {
          kind: "tp",
          text: `ELYSIUM 100ms TAKE-PROFIT HIT: ${pos.id} closed @ $${mid.toLocaleString()} for +$${res.record.netPnlUsd.toFixed(2)} net profit.`
        };
      } else {
        survivors.push(pos);
      }
    }

    if (newlyClosed.length > 0) {
      setPositions(survivors);
      setHistory((prev) => [...newlyClosed, ...prev].slice(0, 200));
      if (totalReturned > 0) {
        setPapertradeUsdc((b) => Number((b + totalReturned).toFixed(2)));
      }
      if (totalMinted > 0) {
        setPaperTokens((p) => Number((p + totalMinted).toFixed(4)));
      }
      if (banner) {
        setLastEventBanner(banner);
      }
    }
  }, [ticks, positions]);

  const handleBridgeComplete = (grossUsdc: number, netTradingUsdc: number) => {
    setElysiumUsdc((b) => Math.max(0, Number((b - grossUsdc).toFixed(2))));
    setPapertradeUsdc((b) => Number((b + netTradingUsdc).toFixed(2)));
  };

  const handleWithdrawComplete = (chain: WithdrawChainId, grossUsdc: number, netUsdc: number) => {
    setPapertradeUsdc((b) => Math.max(0, Number((b - grossUsdc).toFixed(2))));
    if (chain === "elysium") {
      setElysiumUsdc((b) => Number((b + netUsdc).toFixed(2)));
    }
  };

  const handleOpenPosition = (pos: OpenPosition) => {
    setPapertradeUsdc((b) => Math.max(0, Number((b - pos.marginUsd).toFixed(2))));
    setPositions((prev) => [pos, ...prev]);
    setLastEventBanner(null);
  };

  const handleManualClose = (id: string) => {
    const pos = positions.find((p) => p.id === id);
    if (!pos) return;
    const mid = ticks[pos.market].mid;
    const res = settlePosition(pos, mid, "MANUAL_CLOSE");
    setPositions((prev) => prev.filter((p) => p.id !== id));
    setHistory((prev) => [res.record, ...prev].slice(0, 200));
    setPapertradeUsdc((b) => Number((b + res.returnedMargin).toFixed(2)));
    if (res.mintedPaper > 0) {
      setPaperTokens((p) => Number((p + res.mintedPaper).toFixed(4)));
    }
    setLastEventBanner({
      kind: res.record.closeReason === "HARD_LIQUIDATION" ? "liq" : "manual",
      text: `Closed ${pos.id} @ $${mid.toLocaleString()} (${res.record.netPnlUsd >= 0 ? "+" : "-"}$${Math.abs(res.record.netPnlUsd).toFixed(2)}).`
    });
  };

  const handleUpdateTpSl = (
    id: string,
    nextTp: number | undefined,
    nextSl: number | undefined,
    clearOnChainLegs?: { clearTp?: boolean; clearSl?: boolean }
  ) => {
    setPositions((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const nextOnChainTp = clearOnChainLegs?.clearTp ? undefined : p.onChainTpOrderId;
        const nextOnChainSl = clearOnChainLegs?.clearSl ? undefined : p.onChainSlOrderId;
        return {
          ...p,
          tpPrice: nextTp,
          slPrice: nextSl,
          onChainTpOrderId: nextOnChainTp,
          onChainSlOrderId: nextOnChainSl,
          onChainBracketTxHash:
            nextOnChainTp || nextOnChainSl ? p.onChainBracketTxHash : undefined
        };
      })
    );
  };

  if (route === "landing") {
    return (
      <LandingPage
        network={network}
        ticks={ticks}
        onEnterTrade={(sym) => {
          if (sym) setSelectedMarket(sym);
          navigate("terminal");
        }}
        onEnterWallet={() => navigate("wallet")}
        onEnterDashboard={() => navigate("risk")}
        onEnterDocs={() => navigate("docs")}
      />
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Primary Navigation">
        <div className="sidebar-brand" onClick={() => navigate("landing")} title="Back to Netic Home">
          <img src="/netic-logo.jpg" alt="Netic Logo" className="sidebar-logo" />
        </div>

        <nav className="sidebar-nav">
          <button
            className={`sidebar-item ${activeTab === "terminal" ? "active" : ""}`}
            onClick={() => navigate("terminal")}
          >
            <svg
              className="sidebar-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <polyline points="8 10 11 12.5 8 15" />
              <line x1="13" y1="15" x2="16.5" y2="15" />
            </svg>
            <span className="sidebar-label">Trade</span>
          </button>

          <button
            className={`sidebar-item ${activeTab === "wallet" ? "active" : ""}`}
            onClick={() => navigate("wallet")}
          >
            <svg
              className="sidebar-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 7a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v2h-5a3 3 0 0 0 0 6h5v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
              <path d="M15 12h6" />
              <circle cx="15.5" cy="12" r="0.8" fill="currentColor" />
            </svg>
            <span className="sidebar-label">Wallet</span>
          </button>

          <button
            className={`sidebar-item ${activeTab === "risk" ? "active" : ""}`}
            onClick={() => navigate("risk")}
          >
            <svg
              className="sidebar-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="6" y1="20" x2="6" y2="13" />
              <line x1="12" y1="20" x2="12" y2="6" />
              <line x1="18" y1="20" x2="18" y2="10" />
              <line x1="3" y1="20" x2="21" y2="20" />
            </svg>
            <span className="sidebar-label">Dashboard</span>
          </button>

          <button
            className={`sidebar-item ${activeTab === "docs" ? "active" : ""}`}
            onClick={() => navigate("docs")}
          >
            <svg
              className="sidebar-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H10a3 3 0 0 1 2 0.8A3 3 0 0 1 14 3h5.5A2.5 2.5 0 0 1 22 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14a3 3 0 0 0-2 0.8 3 3 0 0 0-2-0.8H3.5A1.5 1.5 0 0 1 2 18.5v-13z" />
              <line x1="12" y1="4" x2="12" y2="20.5" />
            </svg>
            <span className="sidebar-label">Docs</span>
          </button>
        </nav>
      </aside>

      <div className="app-content">
        <HeaderBar
          network={network}
          wallet={wallet}
          onOpenDeposit={() => setDepositModalOpen(true)}
          onOpenWithdraw={() => setWithdrawModalOpen(true)}
          onConnect={connectWallet}
          onDisconnect={disconnectWallet}
          onSwitchElysium={switchToElysium}
          onRegisterSessionKey={registerSessionKey}
        />

        {lastEventBanner && (
          <div style={{ padding: "10px 18px 0", maxWidth: 1680, width: "100%", margin: "0 auto" }}>
            <div
              className={`callout ${
                lastEventBanner.kind === "liq"
                  ? "callout-coral"
                  : lastEventBanner.kind === "sl"
                    ? "callout-amber"
                    : "callout-cyan"
              }`}
              style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}
            >
              <span>{lastEventBanner.text}</span>
              <button className="btn btn-sm" onClick={() => setLastEventBanner(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}

        {activeTab === "terminal" ? (
          <main className="main-grid">
            <div className="trade-center-col">
              <HyperliquidChart
                network={network}
                market={selectedMarket}
                onSelectMarket={setSelectedMarket}
                ticks={ticks}
                positions={positions}
              />

              <PositionsTable
                network={network}
                walletAddress={wallet.address}
                isDemoWallet={wallet.isDemo}
                positions={positions}
                history={history}
                ticks={ticks}
                curveMode={risk.activePayoutCurve}
                paperBalance={paperTokens}
                queuedBalance={queuedUsdc}
                onClosePosition={handleManualClose}
                onUpdateTpSl={handleUpdateTpSl}
              />
            </div>

            <TradingPanel
              network={network}
              walletAddress={wallet.address}
              isDemoWallet={wallet.isDemo}
              market={selectedMarket}
              midPrice={ticks[selectedMarket].mid}
              curveMode={risk.activePayoutCurve}
              papertradeBalance={papertradeUsdc}
              isWalletConnected={Boolean(wallet.address)}
              hasSessionKey={Boolean(wallet.sessionKeyAddress)}
              signingSession={wallet.signingSession}
              walletError={wallet.error}
              onConnectWallet={connectWallet}
              onOpenPosition={handleOpenPosition}
              onRegisterSessionKey={registerSessionKey}
            />
          </main>
        ) : activeTab === "wallet" ? (
          <WalletView
            network={network}
            wallet={wallet}
            elysiumUsdc={elysiumUsdc}
            papertradeUsdc={papertradeUsdc}
            queuedUsdc={queuedUsdc}
            paperTokens={paperTokens}
            positions={positions}
            history={history}
            ticks={ticks}
            curveMode={risk.activePayoutCurve}
            onConnectWallet={connectWallet}
            onRegisterSessionKey={registerSessionKey}
            onRevokeSessionKey={revokeLocalSessionKey}
            onClosePosition={handleManualClose}
          />
        ) : activeTab === "risk" ? (
          <RiskAnalyticsView
            risk={risk}
            solverApiUrl={solverApiUrl}
            sessionVolumeUsd={
              positions.reduce((s, p) => s + p.marginUsd * p.leverage, 0) +
              history.reduce((s, h) => s + h.marginUsd * h.leverage, 0)
            }
            sessionTvlContributionUsd={
              positions.reduce((s, p) => s + p.marginUsd, 0) + papertradeUsdc
            }
            isUserActive={Boolean(wallet.address)}
          />
        ) : (
          <DocsView />
        )}
      </div>

      <FastBridgePanel
        isOpen={depositModalOpen}
        onClose={() => setDepositModalOpen(false)}
        network={network}
        walletAddress={wallet.address}
        isDemoWallet={wallet.isDemo}
        elysiumUsdcBalance={elysiumUsdc}
        depositProxy={wallet.depositProxy}
        solverApiUrl={solverApiUrl}
        onMintTestnetUsdc={(amt) => setElysiumUsdc((b) => Number((b + amt).toFixed(2)))}
        onBridgeComplete={handleBridgeComplete}
      />

      <WithdrawModal
        isOpen={withdrawModalOpen}
        onClose={() => setWithdrawModalOpen(false)}
        walletAddress={wallet.address}
        isDemoWallet={wallet.isDemo}
        availableBalanceUsd={papertradeUsdc}
        queuedBalanceUsd={queuedUsdc}
        onWithdrawComplete={handleWithdrawComplete}
      />
    </div>
  );
}
