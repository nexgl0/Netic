import { useState } from "react";
import {
  CHAINS,
  simulatePapertradeClose,
  type MarketSymbol,
  type NetworkMode,
  type PayoutCurveMode
} from "@epb/sdk";
import type { Address } from "viem";
import type { LiveBboTick } from "../hooks/useMarketData";
import { cancelOrdersOnChain, getDeployedElysiumAddresses } from "../lib/elysiumContracts";
import type { OpenPosition } from "./TradingPanel";

export interface ClosedPositionRecord {
  id: string;
  market: MarketSymbol;
  isLong: boolean;
  entryPrice: number;
  exitPrice: number;
  marginUsd: number;
  leverage: number;
  netPnlUsd: number;
  mintedPaper: number;
  closeReason: "MANUAL_CLOSE" | "HARD_LIQUIDATION" | "ELYSIUM_TP" | "ELYSIUM_SL";
  closedAt: number;
}

interface PositionsTableProps {
  network: NetworkMode;
  walletAddress: Address | null;
  isDemoWallet: boolean;
  positions: OpenPosition[];
  history: ClosedPositionRecord[];
  ticks: Record<MarketSymbol, LiveBboTick>;
  curveMode: PayoutCurveMode;
  paperBalance: number;
  queuedBalance: number;
  onClosePosition: (id: string) => void;
  onUpdateTpSl: (
    id: string,
    nextTp: number | undefined,
    nextSl: number | undefined,
    clearOnChainLegs?: { clearTp?: boolean; clearSl?: boolean }
  ) => void;
}

function formatSignedUsd(value: number): string {
  const sign = value >= 0 ? "+" : "-";
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

export function PositionsTable({
  network,
  walletAddress,
  isDemoWallet,
  positions,
  history,
  ticks,
  curveMode,
  paperBalance,
  queuedBalance,
  onClosePosition,
  onUpdateTpSl
}: PositionsTableProps) {
  const [tab, setTab] = useState<"positions" | "orders" | "history" | "paper">("positions");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTpStr, setEditTpStr] = useState("");
  const [editSlStr, setEditSlStr] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const deployed = getDeployedElysiumAddresses(network);
  const explorerUrl =
    network === "mainnet" ? CHAINS.elysiumMainnet.explorerUrl : CHAINS.elysiumTestnet.explorerUrl;

  const activeBrackets = positions.filter((p) => p.tpPrice || p.slPrice);
  const displayedOrders = positions.filter((p) => p.tpPrice || p.slPrice || editingId === p.id);
  const unbracketedPositions = positions.filter((p) => !p.tpPrice && !p.slPrice && editingId !== p.id);

  const startEdit = (pos: OpenPosition) => {
    setTab("orders");
    setEditingId(pos.id);
    setEditTpStr(pos.tpPrice ? String(pos.tpPrice) : "");
    setEditSlStr(pos.slPrice ? String(pos.slPrice) : "");
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError(null);
  };

  const saveEdit = (pos: OpenPosition) => {
    const parsedTp = editTpStr.trim() === "" ? undefined : Number(editTpStr);
    const parsedSl = editSlStr.trim() === "" ? undefined : Number(editSlStr);

    if (parsedTp !== undefined && (!Number.isFinite(parsedTp) || parsedTp <= 0)) {
      setEditError("Take-Profit must be a valid positive price.");
      return;
    }
    if (parsedSl !== undefined && (!Number.isFinite(parsedSl) || parsedSl <= 0)) {
      setEditError("Stop-Loss must be a valid positive price.");
      return;
    }
    if (parsedSl !== undefined) {
      const slInsideBust = pos.isLong ? parsedSl <= pos.bustPrice : parsedSl >= pos.bustPrice;
      if (slInsideBust) {
        setEditError(
          `Stop-Loss is inside Papertrade's hard-bust zone. Set SL strictly ${
            pos.isLong ? "above" : "below"
          } $${pos.bustPrice.toLocaleString()}.`
        );
        return;
      }
    }

    onUpdateTpSl(
      pos.id,
      parsedTp !== undefined ? Number(parsedTp.toFixed(2)) : undefined,
      parsedSl !== undefined ? Number(parsedSl.toFixed(2)) : undefined
    );
    setEditingId(null);
    setEditError(null);
  };

  const cancelAllTpSl = async (pos: OpenPosition) => {
    setEditError(null);
    const ids = [pos.onChainTpOrderId, pos.onChainSlOrderId].filter(Boolean) as string[];
    if (ids.length > 0 && walletAddress && !isDemoWallet && deployed.orderRegistry) {
      setCancellingId(pos.id);
      try {
        await cancelOrdersOnChain({
          user: walletAddress,
          registryAddress: deployed.orderRegistry,
          orderIds: ids,
          network
        });
      } catch (err) {
        setEditError(
          err instanceof Error ? err.message : "On-chain cancelOrder tx rejected"
        );
        setCancellingId(null);
        return;
      } finally {
        setCancellingId(null);
      }
    }
    onUpdateTpSl(pos.id, undefined, undefined, { clearTp: true, clearSl: true });
    if (editingId === pos.id) {
      setEditingId(null);
      setEditError(null);
    }
  };

  const cancelSingleLeg = async (pos: OpenPosition, leg: "tp" | "sl") => {
    setEditError(null);
    const targetId = leg === "tp" ? pos.onChainTpOrderId : pos.onChainSlOrderId;
    if (targetId && walletAddress && !isDemoWallet && deployed.orderRegistry) {
      setCancellingId(pos.id);
      try {
        await cancelOrdersOnChain({
          user: walletAddress,
          registryAddress: deployed.orderRegistry,
          orderIds: [targetId],
          network
        });
      } catch (err) {
        setEditError(
          err instanceof Error ? err.message : "On-chain cancelOrder tx rejected"
        );
        setCancellingId(null);
        return;
      } finally {
        setCancellingId(null);
      }
    }
    onUpdateTpSl(
      pos.id,
      leg === "tp" ? undefined : pos.tpPrice,
      leg === "sl" ? undefined : pos.slPrice,
      { clearTp: leg === "tp", clearSl: leg === "sl" }
    );
  };

  return (
    <section className="panel" style={{ minHeight: 230 }}>
      <div className="panel-header" style={{ flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            className={`btn btn-sm ${tab === "positions" ? "btn-primary" : ""}`}
            onClick={() => setTab("positions")}
          >
            Open Positions ({positions.length})
          </button>
          <button
            className={`btn btn-sm ${tab === "orders" ? "btn-primary" : ""}`}
            onClick={() => setTab("orders")}
          >
            TP/SL Orders ({activeBrackets.length})
          </button>
          <button
            className={`btn btn-sm ${tab === "history" ? "btn-primary" : ""}`}
            onClick={() => setTab("history")}
          >
            History & Liquidations ({history.length})
          </button>
          <button
            className={`btn btn-sm ${tab === "paper" ? "btn-primary" : ""}`}
            onClick={() => setTab("paper")}
          >
            Queue & $PAPER
          </button>
        </div>
        <span className="badge badge-cyan">Curve: {curveMode}</span>
      </div>

      {tab === "positions" && (
        <div className="table-wrap">
          {positions.length === 0 ? (
            <div className="callout callout-cyan" style={{ marginTop: 8 }}>
              No open Papertrade positions. Open a 2×–1000× BTC/ETH position on the right —
              auto-liquidation (hard bust) and Elysium 100ms TP/SL keepers monitor every BBO tick.
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Size / Lev</th>
                  <th>Entry → BBO Mid</th>
                  <th>Hard-Bust</th>
                  <th>Net PnL (Impact + Fees)</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((pos) => {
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
                  const netPnl = hitBust ? -pos.marginUsd : sim.netTraderPnlUsd;

                  return (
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
                        ${(pos.marginUsd * pos.leverage).toLocaleString()}
                        <div className="text-muted" style={{ fontSize: 10 }}>
                          ${pos.marginUsd} @ {pos.leverage}×
                        </div>
                      </td>
                      <td className="mono">
                        ${pos.entryPrice.toLocaleString()} → ${mid.toLocaleString()}
                      </td>
                      <td className="mono text-coral">${pos.bustPrice.toLocaleString()}</td>
                      <td className={`mono ${netPnl >= 0 ? "text-mint" : "text-coral"}`}>
                        <strong>{formatSignedUsd(netPnl)}</strong>
                        <div className="text-muted" style={{ fontSize: 10 }}>
                          {hitBust
                            ? "LIQUIDATING (HARD BUST)…"
                            : sim.isWin
                              ? `Keep ${(sim.effectiveKeepRatioBeforeFees * 100).toFixed(1)}% · Builder $${sim.builderFeeUsd.toFixed(2)}`
                              : "Loss rebate → $PAPER"}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button className="btn btn-sm" onClick={() => startEdit(pos)}>
                            {pos.tpPrice || pos.slPrice ? "Edit TP/SL" : "+ TP/SL"}
                          </button>
                          <button className="btn btn-sm" onClick={() => onClosePosition(pos.id)}>
                            Close @ Mid
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "orders" && (
        <div className="table-wrap" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {editError && <div className="callout callout-coral">{editError}</div>}

          {displayedOrders.length === 0 ? (
            <div className="callout callout-cyan">
              No active conditional orders registered on Elysium's{" "}
              <code>ConditionalOrderRegistry</code>. Enable Bracket TP/SL when opening a trade or
              attach a new TP/SL to any open position below.
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Take-Profit (Elysium)</th>
                  <th>Safe Stop-Loss (Elysium)</th>
                  <th>Papertrade Bust Guard</th>
                  <th>Keeper Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {displayedOrders.map((p) => {
                  const isEditing = editingId === p.id;
                  return (
                    <tr key={p.id}>
                      <td className="mono">
                        {p.id} ({p.market} {p.isLong ? "LONG" : "SHORT"})
                      </td>
                      <td className="mono text-mint">
                        {isEditing ? (
                          <input
                            className="input"
                            type="number"
                            step="0.5"
                            placeholder="None (clear)"
                            value={editTpStr}
                            onChange={(e) => {
                              setEditTpStr(e.target.value);
                              setEditError(null);
                            }}
                            style={{ width: 122, padding: "4px 8px", fontSize: 12 }}
                          />
                        ) : p.tpPrice ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            <span>${p.tpPrice.toLocaleString()}</span>
                            <button
                              type="button"
                              className="inline-link-btn"
                              title="Cancel Take-Profit only"
                              onClick={() => cancelSingleLeg(p, "tp")}
                              style={{ fontSize: 11, opacity: 0.85 }}
                            >
                              ×
                            </button>
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="mono text-cyan">
                        {isEditing ? (
                          <input
                            className="input"
                            type="number"
                            step="0.5"
                            placeholder={p.isLong ? `> ${p.bustPrice}` : `< ${p.bustPrice}`}
                            value={editSlStr}
                            onChange={(e) => {
                              setEditSlStr(e.target.value);
                              setEditError(null);
                            }}
                            style={{ width: 122, padding: "4px 8px", fontSize: 12 }}
                          />
                        ) : p.slPrice ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            <span>${p.slPrice.toLocaleString()}</span>
                            <button
                              type="button"
                              className="inline-link-btn"
                              title="Cancel Stop-Loss only"
                              onClick={() => cancelSingleLeg(p, "sl")}
                              style={{ fontSize: 11, opacity: 0.85 }}
                            >
                              ×
                            </button>
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="mono text-coral">${p.bustPrice.toLocaleString()}</td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span className={`badge ${isEditing ? "badge-amber" : "badge-mint"}`}>
                            {isEditing ? "EDITING" : "WATCHING 100ms BBO"}
                          </span>
                          {p.onChainBracketTxHash && (
                            <a
                              href={`${explorerUrl}/tx/${p.onChainBracketTxHash}`}
                              target="_blank"
                              rel="noreferrer"
                              className="badge badge-cyan"
                              style={{ textDecoration: "none" }}
                              title={`Elysium ConditionalOrderRegistry tx: ${p.onChainBracketTxHash}`}
                            >
                              ON-CHAIN
                              {p.onChainTpOrderId || p.onChainSlOrderId
                                ? ` #${[p.onChainTpOrderId, p.onChainSlOrderId].filter(Boolean).join("/")}`
                                : ""}{" "}
                              ↗
                            </a>
                          )}
                        </div>
                      </td>
                      <td>
                        {isEditing ? (
                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() => saveEdit(p)}
                            >
                              Save
                            </button>
                            <button type="button" className="btn btn-sm" onClick={cancelEdit}>
                              Back
                            </button>
                          </div>
                        ) : (
                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => startEdit(p)}
                              disabled={cancellingId === p.id}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm badge-coral"
                              onClick={() => void cancelAllTpSl(p)}
                              disabled={cancellingId === p.id}
                            >
                              {cancellingId === p.id ? "Cancelling…" : "Cancel"}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {unbracketedPositions.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                paddingTop: 2
              }}
            >
              <span className="text-muted" style={{ fontSize: 12 }}>
                Open positions without TP/SL:
              </span>
              {unbracketedPositions.map((pos) => (
                <button
                  key={pos.id}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => startEdit(pos)}
                >
                  + Set TP/SL for {pos.id} ({pos.market} {pos.isLong ? "LONG" : "SHORT"})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "history" && (
        <div className="table-wrap">
          {history.length === 0 ? (
            <div className="callout callout-cyan">
              No closed or liquidated positions yet.
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Entry → Exit</th>
                  <th>Trigger</th>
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
      )}

      {tab === "paper" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-label">FIFO Queued Winnings</div>
              <div className="stat-value mono text-amber">${queuedBalance.toFixed(2)}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Accrued $PAPER (Loss Rebate)</div>
              <div className="stat-value mono text-cyan">{paperBalance.toFixed(4)}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Staker Fee Share</div>
              <div className="stat-value mono text-mint">1% PnL + &gt;$5M LP</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Builder Code Rate</div>
              <div className="stat-value mono">0.5% PnL</div>
            </div>
          </div>

          <div className="callout callout-cyan">
            <strong>Non-Custodial Reminder:</strong> Principal USDC margin on USD-funded positions
            returns immediately on close (never queued). Staking/unstaking <code>$PAPER</code> has
            no lockup and requires your main wallet signature (<code>stakeBySig</code> /{" "}
            <code>claimBySig</code>).
          </div>
        </div>
      )}
    </section>
  );
}
