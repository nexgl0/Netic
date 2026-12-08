import { useState } from "react";
import {
  PAPERTRADE_MARKETS,
  computeLiquidationMetrics,
  simulatePapertradeClose,
  type MarketSymbol,
  type NetworkMode,
  type PayoutCurveMode
} from "@epb/sdk";
import type { Address } from "viem";
import {
  createBracketOrderOnChain,
  getDeployedElysiumAddresses
} from "../lib/elysiumContracts";

export interface OpenPosition {
  id: string;
  market: MarketSymbol;
  isLong: boolean;
  entryPrice: number;
  marginUsd: number;
  leverage: number;
  bustPrice: number;
  tpPrice?: number;
  slPrice?: number;
  onChainTpOrderId?: string;
  onChainSlOrderId?: string;
  onChainBracketTxHash?: string;
  openedAt: number;
}

interface TradingPanelProps {
  network: NetworkMode;
  walletAddress: Address | null;
  isDemoWallet: boolean;
  market: MarketSymbol;
  midPrice: number;
  curveMode: PayoutCurveMode;
  papertradeBalance: number;
  isWalletConnected: boolean;
  hasSessionKey: boolean;
  signingSession: boolean;
  walletError: string | null;
  onConnectWallet: () => void;
  onOpenPosition: (pos: OpenPosition) => void;
  onRegisterSessionKey: () => void;
}

export function TradingPanel({
  network,
  walletAddress,
  isDemoWallet,
  market,
  midPrice,
  curveMode,
  papertradeBalance,
  isWalletConnected,
  hasSessionKey,
  signingSession,
  walletError,
  onConnectWallet,
  onOpenPosition,
  onRegisterSessionKey
}: TradingPanelProps) {
  const [isLong, setIsLong] = useState(true);
  const [marginStr, setMarginStr] = useState("100");
  const [leverage, setLeverage] = useState(250);
  const [enableBracket, setEnableBracket] = useState(true);
  const [recordBracketOnChain, setRecordBracketOnChain] = useState(false);
  const [submittingOnChain, setSubmittingOnChain] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [tpPctStr, setTpPctStr] = useState("0.50");
  const [customSlStr, setCustomSlStr] = useState("");

  const deployed = getDeployedElysiumAddresses(network);
  const canRecordOnChain = Boolean(deployed.orderRegistry && walletAddress && !isDemoWallet);

  const marketCfg = PAPERTRADE_MARKETS[market];
  const marginUsd = Number(marginStr) || 0;
  const notionalUsd = marginUsd * leverage;
  const liq = computeLiquidationMetrics(midPrice, isLong, marginUsd, leverage);

  const tpPct = Number(tpPctStr) || 0;
  const tpPrice =
    tpPct > 0
      ? Number((isLong ? midPrice * (1 + tpPct / 100) : midPrice * (1 - tpPct / 100)).toFixed(2))
      : undefined;

  const slPrice = customSlStr
    ? Number(customSlStr)
    : Number(liq.recommendedSafeSlPrice.toFixed(2));

  const slInsideBust =
    enableBracket &&
    slPrice > 0 &&
    (isLong ? slPrice <= liq.bustPrice : slPrice >= liq.bustPrice);

  const tpPreview =
    tpPrice && marginUsd > 0
      ? simulatePapertradeClose({
          market,
          isLong,
          entryPrice: midPrice,
          exitPrice: tpPrice,
          marginUsd,
          leverage,
          curveMode,
          useBuilderCode: true
        })
      : null;

  const exceedsNotionalCap = notionalUsd > marketCfg.maxNotionalUsd;
  const insufficientBal = marginUsd > papertradeBalance;
  const canSubmit =
    marginUsd >= 1 && !exceedsNotionalCap && !insufficientBal && !slInsideBust;

  const handleSubmit = async () => {
    if (!canSubmit || submittingOnChain) return;
    setOrderError(null);

    const posNum = Math.floor(1000 + Math.random() * 9000);
    let onChainTpOrderId: string | undefined;
    let onChainSlOrderId: string | undefined;
    let onChainBracketTxHash: string | undefined;

    if (
      enableBracket &&
      recordBracketOnChain &&
      canRecordOnChain &&
      walletAddress &&
      deployed.orderRegistry &&
      tpPrice &&
      slPrice > 0
    ) {
      setSubmittingOnChain(true);
      try {
        const res = await createBracketOrderOnChain({
          user: walletAddress,
          registryAddress: deployed.orderRegistry,
          market,
          isLong,
          positionNumericId: posNum,
          tpPrice,
          slPrice,
          bustPrice: Number(liq.bustPrice.toFixed(2)),
          network
        });
        onChainBracketTxHash = res.txHash;
        onChainTpOrderId = res.tpOrderId;
        onChainSlOrderId = res.slOrderId;
      } catch (err) {
        setOrderError(
          err instanceof Error ? err.message : "On-chain createBracketOrder tx rejected"
        );
        setSubmittingOnChain(false);
        return;
      } finally {
        setSubmittingOnChain(false);
      }
    }

    const pos: OpenPosition = {
      id: `PT-${posNum}`,
      market,
      isLong,
      entryPrice: midPrice,
      marginUsd,
      leverage,
      bustPrice: Number(liq.bustPrice.toFixed(2)),
      tpPrice: enableBracket ? tpPrice : undefined,
      slPrice: enableBracket ? slPrice : undefined,
      onChainTpOrderId,
      onChainSlOrderId,
      onChainBracketTxHash,
      openedAt: Date.now()
    };
    onOpenPosition(pos);
  };

  return (
    <section className="panel order-ticket-dark">
      <div className="seg-control">
        <button
          className={`seg-btn ${isLong ? "long-active" : ""}`}
          onClick={() => {
            setIsLong(true);
            setCustomSlStr("");
          }}
        >
          LONG {market}
        </button>
        <button
          className={`seg-btn ${!isLong ? "short-active" : ""}`}
          onClick={() => {
            setIsLong(false);
            setCustomSlStr("");
          }}
        >
          SHORT {market}
        </button>
      </div>

      <div className="field">
        <label>
          <span>Isolated Margin (USDC)</span>
          <span className="mono">Avail: ${papertradeBalance.toLocaleString()}</span>
        </label>
        <input
          className="input"
          type="number"
          min="1"
          value={marginStr}
          onChange={(e) => setMarginStr(e.target.value)}
        />
      </div>

      <div className="field">
        <label>
          <span>Leverage</span>
          <strong className="mono text-cyan">{leverage}×</strong>
        </label>
        <input
          type="range"
          min="2"
          max="1000"
          step="1"
          value={leverage}
          onChange={(e) => {
            setLeverage(Number(e.target.value));
            setCustomSlStr("");
          }}
        />
        <div className="preset-row">
          {[10, 50, 100, 500, 1000].map((lv) => (
            <button
              key={lv}
              className={`preset-btn ${leverage === lv ? "active" : ""}`}
              onClick={() => {
                setLeverage(lv);
                setCustomSlStr("");
              }}
            >
              {lv}×
            </button>
          ))}
        </div>
      </div>

      <div className="kv-list">
        <div className="kv-row">
          <span>Execution Price (HL BBO Mid)</span>
          <span className="mono">${midPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
        </div>
        <div className="kv-row">
          <span>Position Notional (Max $10M)</span>
          <span className={`mono ${exceedsNotionalCap ? "text-coral" : ""}`}>
            ${notionalUsd.toLocaleString()}
          </span>
        </div>
        <div className="kv-row">
          <span>Hard-Bust Trigger (~5 bps buffer)</span>
          <strong className="mono text-coral">
            ${liq.bustPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ({liq.bustDistancePct.toFixed(3)}%)
          </strong>
        </div>
        <div className="kv-row">
          <span>Equity Salvageable via Elysium SL</span>
          <span className="mono text-mint">~${liq.salvageableEquityJustBeforeBustUsd.toFixed(2)}</span>
        </div>
      </div>

      {leverage >= 500 && (
        <div className="callout callout-amber">
          <strong>High-Leverage Bust Buffer Notice:</strong> At {leverage}×, Papertrade's ~5 bps
          hard-bust buffer covers ~{liq.bufferShareOfMarginPct.toFixed(0)}% of isolated margin.
          Crossing bust forfeits 100% margin — enable the <strong>Elysium 100ms Safe-SL</strong>{" "}
          below to close voluntarily before bust.
        </div>
      )}

      <div className="kv-list">
        <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer" }}>
          <span style={{ fontWeight: 600 }}>TP/SL Orders</span>
          <input
            type="checkbox"
            checked={enableBracket}
            onChange={(e) => setEnableBracket(e.target.checked)}
          />
        </label>

        {enableBracket && (
          <>
            <div className="field">
              <label>
                <span>Take-Profit Move (%)</span>
                <span className="mono text-mint">{tpPrice ? `$${tpPrice.toLocaleString()}` : "—"}</span>
              </label>
              <input
                className="input"
                type="number"
                step="0.05"
                value={tpPctStr}
                onChange={(e) => setTpPctStr(e.target.value)}
              />
            </div>

            <div className="field">
              <label>
                <span>Safe Stop-Loss Price (auto outside bust)</span>
                <span className="mono text-cyan">Safe ≥ ${liq.recommendedSafeSlPrice.toFixed(2)}</span>
              </label>
              <input
                className="input"
                type="number"
                step="0.5"
                placeholder={liq.recommendedSafeSlPrice.toFixed(2)}
                value={customSlStr}
                onChange={(e) => setCustomSlStr(e.target.value)}
              />
            </div>

            {tpPreview && (
              <div className="kv-row">
                <span>Est. Net TP Payout (after Impact + 2% + 0.5%)</span>
                <strong className="mono text-mint">+${tpPreview.netTraderPnlUsd.toFixed(2)}</strong>
              </div>
            )}

            {canRecordOnChain && (
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  cursor: "pointer",
                  paddingTop: 4,
                  borderTop: "1px solid var(--border)"
                }}
              >
                <span className="text-muted" style={{ fontSize: 11.5 }}>
                  Write Bracket On-Chain (Elysium {network === "mainnet" ? "99901" : "99801"})
                </span>
                <input
                  type="checkbox"
                  checked={recordBracketOnChain}
                  onChange={(e) => setRecordBracketOnChain(e.target.checked)}
                />
              </label>
            )}
          </>
        )}
      </div>

      {slInsideBust && (
        <div className="callout callout-coral">
          Stop-Loss is inside Papertrade's hard-bust zone (`StopLossInsideBustZone`). Move SL
          strictly {isLong ? "above" : "below"} ${liq.bustPrice.toFixed(2)}.
        </div>
      )}

      {(orderError || walletError) && (
        <div className="callout callout-coral">{orderError || walletError}</div>
      )}

      {!isWalletConnected ? (
        <button className="btn btn-primary" onClick={onConnectWallet}>
          Connect Wallet to Trade
        </button>
      ) : !hasSessionKey ? (
        <button
          className="btn btn-primary"
          onClick={onRegisterSessionKey}
          disabled={signingSession}
        >
          {signingSession
            ? "Waiting for Wallet EIP-712 Signature…"
            : "Sign Session Key First (1-Click Trading + 0.5% Builder)"}
        </button>
      ) : (
        <button
          className={`btn ${isLong ? "btn-long" : "btn-short"}`}
          disabled={!canSubmit || submittingOnChain}
          onClick={() => void handleSubmit()}
        >
          {submittingOnChain
            ? "Writing Bracket on Elysium…"
            : `${isLong ? "Open Long" : "Open Short"} ${market} · ${leverage}× ($${notionalUsd.toLocaleString()})`}
        </button>
      )}
    </section>
  );
}
