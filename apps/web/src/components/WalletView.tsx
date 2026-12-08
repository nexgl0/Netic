import {
  CHAINS,
  simulatePapertradeClose,
  type MarketSymbol,
  type NetworkMode,
  type PayoutCurveMode
} from "@epb/sdk";
import type { LiveBboTick } from "../hooks/useMarketData";
import type { WalletState } from "../hooks/useWallet";
import type { OpenPosition } from "./TradingPanel";
import type { ClosedPositionRecord } from "./PositionsTable";

interface WalletViewProps {
  network: NetworkMode;
  wallet: WalletState;
  elysiumUsdc: number;
  papertradeUsdc: number;
  queuedUsdc: number;
  paperTokens: number;
  positions: OpenPosition[];
  history: ClosedPositionRecord[];
  ticks: Record<MarketSymbol, LiveBboTick>;
  curveMode: PayoutCurveMode;
  onConnectWallet: () => void;
  onRegisterSessionKey: () => void;
  onRevokeSessionKey: () => void;
  onClosePosition: (id: string) => void;
}

function formatSignedUsd(value: number): string {
  const sign = value >= 0 ? "+" : "-";
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

function computeTier(notionalUsd: number): "BRONZE" | "SILVER" | "GOLD" | "INSTITUTIONAL" {
  if (notionalUsd >= 10_000_000) return "INSTITUTIONAL";
  if (notionalUsd >= 1_000_000) return "GOLD";
  if (notionalUsd >= 100_000) return "SILVER";
  return "BRONZE";
}

export function WalletView({
  network,
  wallet,
  elysiumUsdc,
  papertradeUsdc,
  queuedUsdc,
  paperTokens,
  positions,
  history,
  ticks,
  curveMode,
  onConnectWallet,
  onRegisterSessionKey,
  onRevokeSessionKey,
  onClosePosition
}: WalletViewProps) {
  const chain = network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;

  // Live unrealized PnL across all open positions
  const openEvaluations = positions.map((pos) => {
    const mid = ticks[pos.market].mid;
    const sim = simulatePapertradeClose({
      market: pos.market,
      isLong: pos.isLong,
      entryPrice: pos.entryPrice,
      exitPrice: mid,
      marginUsd: pos.marginUsd,
      leverage: pos.leverage,
      curveMode,
      useBuilderCode: true
    });
    const hitBust = pos.isLong ? mid <= pos.bustPrice : mid >= pos.bustPrice;
    const unrealizedPnl = hitBust ? -pos.marginUsd : sim.netTraderPnlUsd;
    return { pos, mid, sim, hitBust, unrealizedPnl };
  });

  const lockedMarginUsd = positions.reduce((sum, p) => sum + p.marginUsd, 0);
  const totalUnrealizedPnl = openEvaluations.reduce((sum, x) => sum + x.unrealizedPnl, 0);
  const totalEquityUsd = elysiumUsdc + papertradeUsdc + lockedMarginUsd + totalUnrealizedPnl + queuedUsdc;

  // Closed trade Win / Loss analytics
  const totalClosed = history.length;
  const wins = history.filter((h) => h.netPnlUsd > 0);
  const losses = history.filter((h) => h.netPnlUsd <= 0);
  const winCount = wins.length;
  const lossCount = losses.length;
  const winRatePct = totalClosed > 0 ? (winCount / totalClosed) * 100 : 0;

  const grossProfit = wins.reduce((s, h) => s + h.netPnlUsd, 0);
  const grossLoss = Math.abs(losses.reduce((s, h) => s + h.netPnlUsd, 0));
  const realizedPnl = grossProfit - grossLoss;
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;

  const avgWin = winCount > 0 ? grossProfit / winCount : 0;
  const avgLoss = lossCount > 0 ? grossLoss / lossCount : 0;
  const bestTrade = history.reduce((max, h) => Math.max(max, h.netPnlUsd), 0);
  const worstTrade = history.reduce((min, h) => Math.min(min, h.netPnlUsd), 0);

  const closedNotional = history.reduce((s, h) => s + h.marginUsd * h.leverage, 0);
  const openNotional = positions.reduce((s, p) => s + p.marginUsd * p.leverage, 0);
  const totalNotional = closedNotional + openNotional;
  const traderTier = computeTier(totalNotional);

  return (
    <div className="wallet-page">
      {/* Top Wallet Identity & Equity Summary */}
      <section className="panel">
        <div className="panel-header" style={{ flexWrap: "wrap" }}>
          <div>
            <div className="panel-title">Wallet & Portfolio Overview</div>
            <div className="text-muted" style={{ fontSize: 11, marginTop: 2 }}>
              {wallet.address
                ? `${wallet.address} · ${chain.name} (${chain.id})`
                : "Connect your wallet to sync on-chain Elysium & Papertrade positions"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className="badge badge-amber">TIER: {traderTier}</span>
            {!wallet.address ? (
              <button className="btn btn-sm btn-primary" onClick={onConnectWallet}>
                Connect Wallet
              </button>
            ) : !wallet.sessionKeyAddress ? (
              <button className="btn btn-sm btn-primary" onClick={onRegisterSessionKey}>
                Sign 1-Click Session Key
              </button>
            ) : (
              <>
                <span className="badge badge-mint">
                  ● 1-Click Active
                  {wallet.sessionKeyExpiresAt
                    ? ` (${Math.max(0, Math.floor((wallet.sessionKeyExpiresAt - Date.now()) / 3_600_000))}h ${Math.max(0, Math.floor(((wallet.sessionKeyExpiresAt - Date.now()) % 3_600_000) / 60_000))}m left)`
                    : " (24h)"}
                </span>
                <button className="btn btn-sm" onClick={onRevokeSessionKey}>
                  Revoke Session
                </button>
              </>
            )}
          </div>
        </div>

        <div className="stat-grid">
          <div className="stat-card">
            <div className="stat-label">Total Estimated Equity</div>
            <div className="stat-value mono">${totalEquityUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            <div className="text-muted mono" style={{ fontSize: 10, marginTop: 3 }}>
              Elysium ${elysiumUsdc.toLocaleString()} + Papertrade ${papertradeUsdc.toLocaleString()}
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Locked Open Margin</div>
            <div className="stat-value mono">${lockedMarginUsd.toFixed(2)}</div>
            <div className="text-muted mono" style={{ fontSize: 10, marginTop: 3 }}>
              {positions.length} active · ${openNotional.toLocaleString()} notional
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Unrealized / Realized PnL</div>
            <div
              className={`stat-value mono ${
                totalUnrealizedPnl + realizedPnl >= 0 ? "text-mint" : "text-coral"
              }`}
            >
              {formatSignedUsd(totalUnrealizedPnl + realizedPnl)}
            </div>
            <div className="text-muted mono" style={{ fontSize: 10, marginTop: 3 }}>
              Open {formatSignedUsd(totalUnrealizedPnl)} · Closed {formatSignedUsd(realizedPnl)}
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">$PAPER Rebate / Queued</div>
            <div className="stat-value mono text-cyan">{paperTokens.toFixed(4)} PAPER</div>
            <div className="text-muted mono" style={{ fontSize: 10, marginTop: 3 }}>
              FIFO Queued: ${queuedUsdc.toFixed(2)} USDC
            </div>
          </div>
        </div>
      </section>

      {/* Win & Loss Statistics */}
      <section className="panel">
        <div className="panel-header">
          <span className="panel-title">Win & Loss Performance</span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span className="badge badge-cyan">Cumulative Vol: ${totalNotional.toLocaleString()}</span>
            <span className={`badge ${winRatePct >= 50 ? "badge-mint" : "badge-coral"}`}>
              Win Rate: {winRatePct.toFixed(1)}%
            </span>
          </div>
        </div>

        <div className="field">
          <label>
            <span className="text-mint mono">
              Wins: {winCount} ({totalClosed > 0 ? winRatePct.toFixed(1) : "0.0"}%)
            </span>
            <span className="text-coral mono">
              Losses: {lossCount} ({totalClosed > 0 ? (100 - winRatePct).toFixed(1) : "0.0"}%)
            </span>
          </label>
          <div className="wl-bar">
            <div
              className="wl-bar-win"
              style={{
                width: `${totalClosed > 0 ? winRatePct : 50}%`,
                opacity: totalClosed > 0 ? 1 : 0.25
              }}
            />
            <div
              className="wl-bar-loss"
              style={{
                width: `${totalClosed > 0 ? 100 - winRatePct : 50}%`,
                opacity: totalClosed > 0 ? 1 : 0.25
              }}
            />
          </div>
        </div>

        <div className="kv-list">
          <div className="kv-row">
            <span>Total Settled Trades</span>
            <strong className="mono">{totalClosed}</strong>
          </div>
          <div className="kv-row">
            <span>Gross Profit / Gross Loss</span>
            <span className="mono">
              <span className="text-mint">+${grossProfit.toFixed(2)}</span> /{" "}
              <span className="text-coral">-${grossLoss.toFixed(2)}</span>
            </span>
          </div>
          <div className="kv-row">
            <span>Net Realized PnL</span>
            <strong className={`mono ${realizedPnl >= 0 ? "text-mint" : "text-coral"}`}>
              {formatSignedUsd(realizedPnl)}
            </strong>
          </div>
          <div className="kv-row">
            <span>Profit Factor</span>
            <span className="mono">
              {profitFactor === Infinity ? "∞" : profitFactor.toFixed(2)}
            </span>
          </div>
          <div className="kv-row">
            <span>Average Win / Average Loss</span>
            <span className="mono">
              <span className="text-mint">+${avgWin.toFixed(2)}</span> /{" "}
              <span className="text-coral">-${avgLoss.toFixed(2)}</span>
            </span>
          </div>
          <div className="kv-row">
            <span>Best Trade / Worst Trade</span>
            <span className="mono">
              <span className="text-mint">+${bestTrade.toFixed(2)}</span> /{" "}
              <span className="text-coral">{formatSignedUsd(worstTrade)}</span>
            </span>
          </div>
        </div>
      </section>

      {/* All Open Positions */}
      <section className="panel">
        <div className="panel-header">
          <span className="panel-title">All Open Positions ({positions.length})</span>
          <span className="badge badge-cyan">Live BBO Valuation</span>
        </div>

        <div className="table-wrap">
          {openEvaluations.length === 0 ? (
            <div className="callout callout-cyan">
              No active open positions right now. Switch to the <strong>Trade</strong> tab to open a
              position.
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Margin / Leverage</th>
                  <th>Entry → BBO Mid</th>
                  <th>TP / Safe-SL</th>
                  <th>Hard-Bust</th>
                  <th>Unrealized Net PnL</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {openEvaluations.map(({ pos, mid, unrealizedPnl }) => (
                  <tr key={pos.id}>
                    <td>
                      <strong className={pos.isLong ? "text-mint" : "text-coral"}>
                        {pos.isLong ? "LONG" : "SHORT"} {pos.market}
                      </strong>
                      <div className="mono text-muted" style={{ fontSize: 10 }}>
                        {pos.id}
                      </div>
                    </td>
                    <td className="mono">
                      ${pos.marginUsd} @ {pos.leverage}×
                      <div className="text-muted" style={{ fontSize: 10 }}>
                        ${(pos.marginUsd * pos.leverage).toLocaleString()} notional
                      </div>
                    </td>
                    <td className="mono">
                      ${pos.entryPrice.toLocaleString()} → ${mid.toLocaleString()}
                    </td>
                    <td className="mono">
                      <span className="text-mint">{pos.tpPrice ? `$${pos.tpPrice.toLocaleString()}` : "—"}</span>
                      {" / "}
                      <span className="text-amber">{pos.slPrice ? `$${pos.slPrice.toLocaleString()}` : "—"}</span>
                    </td>
                    <td className="mono text-coral">${pos.bustPrice.toLocaleString()}</td>
                    <td className={`mono ${unrealizedPnl >= 0 ? "text-mint" : "text-coral"}`}>
                      <strong>{formatSignedUsd(unrealizedPnl)}</strong>
                    </td>
                    <td>
                      <button className="btn btn-sm" onClick={() => onClosePosition(pos.id)}>
                        Close @ Mid
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Complete Closed & Liquidated Trade History */}
      <section className="panel">
        <div className="panel-header">
          <span className="panel-title">Settled Trade & Liquidation Log ({history.length})</span>
          <span className="badge badge-amber">
            {winCount}W / {lossCount}L
          </span>
        </div>

        <div className="table-wrap">
          {history.length === 0 ? (
            <div className="callout callout-cyan">
              No closed or liquidated trades recorded in this session yet.
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Notional</th>
                  <th>Entry → Exit</th>
                  <th>Outcome</th>
                  <th>Net PnL</th>
                  <th>$PAPER Minted</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={`${h.id}-${h.closedAt}`}>
                    <td>
                      <strong className={h.isLong ? "text-mint" : "text-coral"}>
                        {h.isLong ? "LONG" : "SHORT"} {h.market}
                      </strong>
                      <div className="mono text-muted" style={{ fontSize: 10 }}>
                        {h.id} · ${h.marginUsd} @ {h.leverage}×
                      </div>
                    </td>
                    <td className="mono">${(h.marginUsd * h.leverage).toLocaleString()}</td>
                    <td className="mono">
                      ${h.entryPrice.toLocaleString()} → ${h.exitPrice.toLocaleString()}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          h.closeReason === "HARD_LIQUIDATION"
                            ? "badge-coral"
                            : h.closeReason === "ELYSIUM_TP"
                              ? "badge-mint"
                              : h.closeReason === "ELYSIUM_SL"
                                ? "badge-amber"
                                : "badge-cyan"
                        }`}
                      >
                        {h.closeReason.replace("_", " ")}
                      </span>
                    </td>
                    <td className={`mono ${h.netPnlUsd >= 0 ? "text-mint" : "text-coral"}`}>
                      <strong>{formatSignedUsd(h.netPnlUsd)}</strong>
                    </td>
                    <td className="mono text-cyan">
                      {h.mintedPaper > 0 ? `+${h.mintedPaper.toFixed(4)}` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
