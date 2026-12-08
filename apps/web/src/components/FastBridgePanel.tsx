import { useEffect, useState } from "react";
import { CHAINS, type NetworkMode } from "@epb/sdk";
import type { Address } from "viem";
import {
  executeFastBridgeOnChain,
  getDeployedElysiumAddresses,
  mintTestnetUsdcOnChain,
  readOnChainUsdcBalance
} from "../lib/elysiumContracts";

export interface BridgeHistoryItem {
  orderId: string;
  grossUsdc: number;
  netUsdc: number;
  feeBps: number;
  state: "FILLING_HYPERCORE" | "FILLED";
  elysiumTxHash?: string;
  elysiumFillTxHash?: string;
  createdAt: number;
}

interface FastBridgeModalProps {
  isOpen: boolean;
  onClose: () => void;
  network: NetworkMode;
  walletAddress: Address | null;
  isDemoWallet: boolean;
  elysiumUsdcBalance: number;
  depositProxy: Address | null;
  solverApiUrl: string;
  onMintTestnetUsdc: (amount: number) => void;
  onBridgeComplete: (grossUsdc: number, netTradingUsdc: number) => void;
}

export function FastBridgePanel({
  isOpen,
  onClose,
  network,
  walletAddress,
  isDemoWallet,
  elysiumUsdcBalance,
  depositProxy,
  solverApiUrl,
  onMintTestnetUsdc,
  onBridgeComplete
}: FastBridgeModalProps) {
  const [amountStr, setAmountStr] = useState("250");
  const [isFirstDeposit, setIsFirstDeposit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [minting, setMinting] = useState(false);
  const [history, setHistory] = useState<BridgeHistoryItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [onChainUsdcBal, setOnChainUsdcBal] = useState<number | null>(null);

  const deployed = getDeployedElysiumAddresses();
  const hasLiveContracts = Boolean(deployed.usdc && deployed.fastBridge);
  const canUseOnChain = hasLiveContracts && Boolean(walletAddress) && !isDemoWallet;
  const explorerUrl =
    network === "mainnet" ? CHAINS.elysiumMainnet.explorerUrl : CHAINS.elysiumTestnet.explorerUrl;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!canUseOnChain || !walletAddress || !deployed.usdc) {
      setOnChainUsdcBal(null);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const bal = await readOnChainUsdcBalance(walletAddress, deployed.usdc!, network);
        if (!cancelled) setOnChainUsdcBal(bal);
      } catch {
        // ignore transient RPC read error
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [canUseOnChain, deployed.usdc, network, walletAddress, isOpen]);

  if (!isOpen) return null;

  const effectiveElysiumBalance = onChainUsdcBal !== null ? onChainUsdcBal : elysiumUsdcBalance;
  const gross = Number(amountStr) || 0;
  const feeBps = 15;
  const feeUsdc = Number(((gross * feeBps) / 10_000).toFixed(4));
  const activationFee = isFirstDeposit ? 1 : 0;
  const netToProxy = gross - feeUsdc;
  const netBalance = Math.max(0, netToProxy - activationFee);
  const minRequired = 10 + activationFee;
  const isValid = gross > 0 && gross <= effectiveElysiumBalance && netToProxy >= minRequired;

  const handleMintTestnetUsdc = async () => {
    setError(null);
    setStatusMsg(null);
    if (canUseOnChain && walletAddress && deployed.usdc) {
      setMinting(true);
      try {
        const tx = await mintTestnetUsdcOnChain(walletAddress, deployed.usdc, network, 1000);
        setStatusMsg(`Minted 1,000 MockUSDC on Elysium Testnet (tx ${tx.slice(0, 10)}…)`);
        onMintTestnetUsdc(1000);
        setTimeout(() => {
          void readOnChainUsdcBalance(walletAddress, deployed.usdc!, network).then(setOnChainUsdcBal);
        }, 1500);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Mint transaction failed");
      } finally {
        setMinting(false);
      }
    } else {
      onMintTestnetUsdc(1000);
      setStatusMsg("Added 1,000 simulated Testnet USDC.");
    }
  };

  const handleBridge = async () => {
    if (!isValid) return;
    setError(null);
    setStatusMsg(null);
    setSubmitting(true);

    const proxy = depositProxy || "0x000000000000000000000000000000000000c2ea";
    let elysiumTxHash: string | undefined;

    if (canUseOnChain && walletAddress && deployed.usdc && deployed.fastBridge) {
      try {
        const res = await executeFastBridgeOnChain({
          user: walletAddress,
          usdcAddress: deployed.usdc,
          bridgeAddress: deployed.fastBridge,
          depositProxy: proxy,
          grossUsdc: gross,
          maxFeeBps: 20,
          network
        });
        elysiumTxHash = res.bridgeTx;
        setStatusMsg(`Escrowed on Elysium! Tx ${res.bridgeTx.slice(0, 10)}…`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "On-chain ElysiumFastBridge tx rejected");
        setSubmitting(false);
        return;
      }
    }

    let orderId = `NTC-${String(history.length + 1).padStart(4, "0")}`;

    try {
      const resp = await fetch(`${solverApiUrl}/api/bridge/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user: walletAddress || proxy,
          hyperCoreDepositProxy: proxy,
          grossUsdc: gross,
          isFirstDeposit,
          elysiumTxHash
        })
      });
      if (resp.ok) {
        const json = (await resp.json()) as { order: { orderId: string } };
        orderId = json.order.orderId;
      }
    } catch {
      // Continue in local preview mode
    }

    const item: BridgeHistoryItem = {
      orderId,
      grossUsdc: gross,
      netUsdc: Number(netBalance.toFixed(2)),
      feeBps,
      state: "FILLING_HYPERCORE",
      elysiumTxHash,
      createdAt: Date.now()
    };
    setHistory((prev) => [item, ...prev.slice(0, 4)]);

    // If this was a real on-chain ElysiumFastBridge deposit, poll solver for live on-chain confirmFill
    if (elysiumTxHash) {
      let confirmedFillTx: string | undefined;
      let resolvedOrderId = orderId;

      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise((r) => setTimeout(r, 1000));
        try {
          const pollResp = await fetch(
            `${solverApiUrl}/api/bridge/orders?tx=${encodeURIComponent(elysiumTxHash)}`
          );
          if (pollResp.ok) {
            const pollJson = (await pollResp.json()) as {
              order: {
                orderId: string;
                state: string;
                elysiumFillTxHash?: string;
              } | null;
            };
            if (pollJson.order?.state === "FILLED") {
              resolvedOrderId = pollJson.order.orderId;
              confirmedFillTx = pollJson.order.elysiumFillTxHash;
              break;
            }
          }
        } catch {
          // Keep polling until timeout
        }
      }

      setHistory((prev) =>
        prev.map((x) =>
          x.orderId === orderId
            ? {
                ...x,
                orderId: resolvedOrderId,
                state: "FILLED",
                elysiumFillTxHash: confirmedFillTx
              }
            : x
        )
      );
      if (confirmedFillTx) {
        setStatusMsg(
          `On-chain confirmFill settled on Elysium! Fill tx ${confirmedFillTx.slice(0, 10)}…`
        );
      }
      if (walletAddress && deployed.usdc) {
        void readOnChainUsdcBalance(walletAddress, deployed.usdc, network)
          .then(setOnChainUsdcBal)
          .catch(() => undefined);
      }
      onBridgeComplete(gross, Number(netBalance.toFixed(2)));
      setSubmitting(false);
      return;
    }

    setTimeout(() => {
      setHistory((prev) =>
        prev.map((x) => (x.orderId === orderId ? { ...x, state: "FILLED" } : x))
      );
      onBridgeComplete(gross, Number(netBalance.toFixed(2)));
      setSubmitting(false);
    }, 900);
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <section className="panel modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="panel-title" style={{ fontSize: 15 }}>
              Deposit USDC
            </span>
            <span className="badge badge-mint">Fast-Bridge · ~4s</span>
          </div>
          <button className="btn btn-sm" onClick={onClose} aria-label="Close modal">
            ✕
          </button>
        </div>

        {network === "testnet" && (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
              padding: "8px 10px",
              borderRadius: 7,
              background: "var(--input-bg)",
              border: "1px solid var(--border)"
            }}
          >
            <span className="text-muted" style={{ fontSize: 11.5 }}>
              Elysium Testnet Faucet (MockUSDC)
            </span>
            <button className="btn btn-sm" onClick={handleMintTestnetUsdc} disabled={minting}>
              {minting ? "Minting…" : "+1,000 Testnet USDC"}
            </button>
          </div>
        )}

        <div className="field">
          <label>
            <span>Amount (Elysium USDC)</span>
            <span className="mono">
              Avail: ${effectiveElysiumBalance.toLocaleString()}
              {onChainUsdcBal !== null ? " (on-chain)" : ""}
            </span>
          </label>
          <input
            className="input"
            type="number"
            min="10"
            step="10"
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
          />
          <div className="preset-row">
            {[50, 250, 1000].map((v) => (
              <button key={v} className="preset-btn" onClick={() => setAmountStr(String(v))}>
                ${v}
              </button>
            ))}
            <button
              className="preset-btn"
              onClick={() => setAmountStr(String(Math.floor(effectiveElysiumBalance)))}
            >
              Max
            </button>
          </div>
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={isFirstDeposit}
            onChange={(e) => setIsFirstDeposit(e.target.checked)}
          />
          <span className="text-muted">First-time Papertrade deposit (+1 USDC activation)</span>
        </label>

        <div className="kv-list">
          <div className="kv-row">
            <span>Fast-Bridge Fee (0.15%)</span>
            <span className="mono">${feeUsdc.toFixed(3)} USDC</span>
          </div>
          <div className="kv-row">
            <span>You Receive (Trading Margin)</span>
            <strong className="mono text-mint">${netBalance.toFixed(2)} USDC</strong>
          </div>
          <div className="kv-row">
            <span>Estimated Arrival</span>
            <span className="mono">~4 seconds</span>
          </div>
        </div>

        {!isValid && gross > 0 && (
          <div className="callout callout-coral">
            {gross > effectiveElysiumBalance
              ? network === "testnet"
                ? "Insufficient Elysium USDC balance. Click +1,000 Testnet USDC first."
                : "Insufficient Elysium USDC balance."
              : `Minimum ${minRequired} USDC net required for Papertrade HyperCore sweep.`}
          </div>
        )}
        {error && <div className="callout callout-coral">{error}</div>}
        {statusMsg && <div className="callout callout-cyan">{statusMsg}</div>}

        <button
          className="btn btn-primary"
          disabled={!isValid || submitting}
          onClick={handleBridge}
        >
          {submitting
            ? "Escrowing on Elysium & Filling…"
            : `Deposit $${gross || 0} USDC`}
        </button>

        {history.length > 0 && (
          <div className="kv-list">
            <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 600 }}>
              Recent Deposits
            </div>
            {history.map((h) => (
              <div key={h.orderId} className="kv-row">
                <span className="mono">
                  {h.elysiumTxHash ? (
                    <a
                      href={`${explorerUrl}/tx/${h.elysiumTxHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-cyan"
                    >
                      {h.orderId} ↗
                    </a>
                  ) : (
                    h.orderId
                  )}
                </span>
                <span className="mono">${h.netUsdc} USDC</span>
                <span className={`badge ${h.state === "FILLED" ? "badge-mint" : "badge-amber"}`}>
                  {h.elysiumFillTxHash ? (
                    <a
                      href={`${explorerUrl}/tx/${h.elysiumFillTxHash}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: "inherit", textDecoration: "none" }}
                      title={`Solver confirmFill tx: ${h.elysiumFillTxHash}`}
                    >
                      FILLED ON-CHAIN ↗
                    </a>
                  ) : h.state === "FILLED" ? (
                    "CREDITED"
                  ) : (
                    "FILLING"
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
