import { useEffect, useState } from "react";
import { CHAINS, type NetworkMode } from "@epb/sdk";
import type { Address } from "viem";
import {
  depositUsdcDirectOnHyperEvm,
  executeFastBridgeOnChain,
  getDeployedElysiumAddresses,
  mintTestnetUsdcOnChain,
  readHyperEvmUsdcBalance,
  readOnChainUsdcBalance
} from "../lib/elysiumContracts";

export interface BridgeHistoryItem {
  orderId: string;
  grossUsdc: number;
  netUsdc: number;
  feeBps: number;
  rail: "hyperevm-direct" | "elysium-fast-bridge";
  state: "FILLING_HYPERCORE" | "FILLED";
  txHash?: string;
  elysiumFillTxHash?: string;
  createdAt: number;
}

type MainnetDepositRail = "hyperevm" | "elysium";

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
  const deployed = getDeployedElysiumAddresses(network);
  const hasElysiumBridge = Boolean(deployed.usdc && deployed.fastBridge);

  const [rail, setRail] = useState<MainnetDepositRail>(
    network === "mainnet" && hasElysiumBridge ? "elysium" : "hyperevm"
  );
  const [amountStr, setAmountStr] = useState("50");
  const [isFirstDeposit, setIsFirstDeposit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [minting, setMinting] = useState(false);
  const [copiedProxy, setCopiedProxy] = useState(false);
  const [history, setHistory] = useState<BridgeHistoryItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [elysiumOnChainBal, setElysiumOnChainBal] = useState<number | null>(null);
  const [hyperEvmOnChainBal, setHyperEvmOnChainBal] = useState<number | null>(null);

  const isMainnet = network === "mainnet";
  const activeRail: MainnetDepositRail = isMainnet ? rail : "elysium";
  const isRealWallet = Boolean(walletAddress) && !isDemoWallet;
  const canUseElysiumOnChain = hasElysiumBridge && isRealWallet;
  const elysiumExplorer = isMainnet
    ? CHAINS.elysiumMainnet.explorerUrl
    : CHAINS.elysiumTestnet.explorerUrl;
  const hyperEvmExplorer = CHAINS.hyperEvmMainnet.explorerUrl;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  // Poll live on-chain USDC balances on Elysium (99901 / 99801) and HyperEVM Mainnet (999)
  useEffect(() => {
    if (!isOpen || !isRealWallet || !walletAddress) {
      setElysiumOnChainBal(null);
      setHyperEvmOnChainBal(null);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      if (deployed.usdc) {
        try {
          const bal = await readOnChainUsdcBalance(walletAddress, deployed.usdc, network);
          if (!cancelled) setElysiumOnChainBal(bal);
        } catch {
          // Ignore transient RPC read errors
        }
      }
      if (isMainnet) {
        try {
          const hBal = await readHyperEvmUsdcBalance(walletAddress);
          if (!cancelled) setHyperEvmOnChainBal(hBal);
        } catch {
          // Ignore transient RPC read errors
        }
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOpen, isRealWallet, walletAddress, deployed.usdc, network, isMainnet]);

  if (!isOpen) return null;

  const effectiveBalance =
    activeRail === "hyperevm"
      ? hyperEvmOnChainBal ?? 0
      : isMainnet
        ? elysiumOnChainBal ?? 0
        : elysiumOnChainBal !== null
          ? elysiumOnChainBal
          : elysiumUsdcBalance;

  const gross = Number(amountStr) || 0;
  const feeBps = activeRail === "hyperevm" ? 0 : 15;
  const feeUsdc = Number(((gross * feeBps) / 10_000).toFixed(4));
  const activationFee = isFirstDeposit ? 1 : 0;
  const netToProxy = gross - feeUsdc;
  const netBalance = Math.max(0, netToProxy - activationFee);
  const minRequired = 10 + activationFee;

  const mainnetRailBlocked =
    isMainnet &&
    (!isRealWallet ||
      !depositProxy ||
      (activeRail === "elysium" && !hasElysiumBridge));

  const isValid =
    !mainnetRailBlocked &&
    gross > 0 &&
    gross <= effectiveBalance &&
    netToProxy >= minRequired;

  const handleCopyProxy = () => {
    if (!depositProxy) return;
    void navigator.clipboard?.writeText(depositProxy);
    setCopiedProxy(true);
    window.setTimeout(() => setCopiedProxy(false), 1800);
  };

  const handleMintTestnetUsdc = async () => {
    if (isMainnet) return;
    setError(null);
    setStatusMsg(null);
    if (canUseElysiumOnChain && walletAddress && deployed.usdc) {
      setMinting(true);
      try {
        const tx = await mintTestnetUsdcOnChain(walletAddress, deployed.usdc, network, 1000);
        setStatusMsg(`Minted 1,000 MockUSDC on Elysium Testnet (tx ${tx.slice(0, 10)}…)`);
        onMintTestnetUsdc(1000);
        setTimeout(() => {
          void readOnChainUsdcBalance(walletAddress, deployed.usdc!, network).then(
            setElysiumOnChainBal
          );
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

  const handleDeposit = async () => {
    if (!isValid) return;
    setError(null);
    setStatusMsg(null);
    setSubmitting(true);

    // 1) Mainnet Direct HyperEVM (Chain 999) Non-Custodial USDC Deposit -> Papertrade Proxy
    if (isMainnet && activeRail === "hyperevm") {
      if (!walletAddress || !depositProxy) {
        setError("Connect a real wallet to resolve your Papertrade Deposit Proxy.");
        setSubmitting(false);
        return;
      }
      try {
        const txHash = await depositUsdcDirectOnHyperEvm({
          user: walletAddress,
          depositProxy,
          grossUsdc: gross
        });
        const orderId = `HVM-${String(history.length + 1).padStart(4, "0")}`;
        setHistory((prev) => [
          {
            orderId,
            grossUsdc: gross,
            netUsdc: Number(netBalance.toFixed(2)),
            feeBps: 0,
            rail: "hyperevm-direct",
            state: "FILLED",
            txHash,
            createdAt: Date.now()
          },
          ...prev.slice(0, 4)
        ]);
        setStatusMsg(
          `Confirmed on HyperEVM Mainnet (999)! Tx ${txHash.slice(0, 10)}… sent to Papertrade Deposit Proxy.`
        );
        void readHyperEvmUsdcBalance(walletAddress)
          .then(setHyperEvmOnChainBal)
          .catch(() => undefined);
        onBridgeComplete(gross, Number(netBalance.toFixed(2)));
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "HyperEVM Mainnet USDC transfer rejected"
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // 2) Elysium Fast-Bridge (Mainnet 99901 when deployed, or Testnet 99801)
    if (isMainnet && !canUseElysiumOnChain) {
      setError("Elysium Mainnet Fast-Bridge contract is not yet deployed on Chain 99901.");
      setSubmitting(false);
      return;
    }

    const proxy = depositProxy || "0x000000000000000000000000000000000000c2ea";
    let elysiumTxHash: string | undefined;

    if (canUseElysiumOnChain && walletAddress && deployed.usdc && deployed.fastBridge) {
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
        setStatusMsg(
          `Escrowed on Elysium ${isMainnet ? "Mainnet (99901)" : "Testnet (99801)"}! Tx ${res.bridgeTx.slice(0, 10)}…`
        );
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
      // Solver may be offline in preview mode
    }

    const item: BridgeHistoryItem = {
      orderId,
      grossUsdc: gross,
      netUsdc: Number(netBalance.toFixed(2)),
      feeBps,
      rail: "elysium-fast-bridge",
      state: "FILLING_HYPERCORE",
      txHash: elysiumTxHash,
      createdAt: Date.now()
    };
    setHistory((prev) => [item, ...prev.slice(0, 4)]);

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
          .then(setElysiumOnChainBal)
          .catch(() => undefined);
      }
      onBridgeComplete(gross, Number(netBalance.toFixed(2)));
      setSubmitting(false);
      return;
    }

    // Simulated completion is strictly allowed on Testnet only
    if (!isMainnet) {
      setTimeout(() => {
        setHistory((prev) =>
          prev.map((x) => (x.orderId === orderId ? { ...x, state: "FILLED" } : x))
        );
        onBridgeComplete(gross, Number(netBalance.toFixed(2)));
        setSubmitting(false);
      }, 900);
    } else {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <section className="panel modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="panel-title" style={{ fontSize: 15 }}>
              Deposit USDC
            </span>
            <span className="badge badge-mint">
              {isMainnet
                ? activeRail === "hyperevm"
                  ? "HyperEVM Mainnet · 999"
                  : "Elysium Mainnet · 99901"
                : "Fast-Bridge · ~4s"}
            </span>
          </div>
          <button className="btn btn-sm" onClick={onClose} aria-label="Close modal">
            ✕
          </button>
        </div>

        {isMainnet && (
          <div className="preset-row">
            <button
              type="button"
              className={`preset-btn ${activeRail === "hyperevm" ? "active" : ""}`}
              style={{ padding: "7px 8px", fontSize: 11.5 }}
              onClick={() => {
                setRail("hyperevm");
                setError(null);
                setStatusMsg(null);
              }}
            >
              HyperEVM (999) · Direct
            </button>
            <button
              type="button"
              className={`preset-btn ${activeRail === "elysium" ? "active" : ""}`}
              style={{ padding: "7px 8px", fontSize: 11.5 }}
              onClick={() => {
                setRail("elysium");
                setError(null);
                setStatusMsg(null);
              }}
            >
              Elysium (99901) · Fast-Bridge
            </button>
          </div>
        )}

        {!isMainnet && (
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

        {isMainnet && depositProxy && (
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
            <div style={{ minWidth: 0 }}>
              <div className="text-muted" style={{ fontSize: 10.5 }}>
                Papertrade CREATE2 Deposit Proxy{" "}
                {walletAddress
                  ? `(credits ${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)})`
                  : "(Chain 999 / HyperCore)"}
              </div>
              <div
                className="mono"
                style={{
                  fontSize: 11.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                }}
                title={depositProxy}
              >
                {depositProxy}
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={handleCopyProxy}>
              {copiedProxy ? "Copied ✓" : "Copy"}
            </button>
          </div>
        )}

        <div className="field">
          <label>
            <span>
              Amount (
              {activeRail === "hyperevm"
                ? "HyperEVM USDC"
                : isMainnet
                  ? "Elysium Mainnet USDC"
                  : "Elysium USDC"}
              )
            </span>
            <span className="mono">
              Avail: ${effectiveBalance.toLocaleString(undefined, { maximumFractionDigits: 2 })}
              {isMainnet && isRealWallet ? " (on-chain)" : elysiumOnChainBal !== null ? " (on-chain)" : ""}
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
              onClick={() => setAmountStr(String(Math.floor(effectiveBalance)))}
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
            <span>{activeRail === "hyperevm" ? "Bridge Fee (Direct)" : "Fast-Bridge Fee (0.15%)"}</span>
            <span className="mono">${feeUsdc.toFixed(3)} USDC</span>
          </div>
          <div className="kv-row">
            <span>You Receive (Trading Margin)</span>
            <strong className="mono text-mint">${netBalance.toFixed(2)} USDC</strong>
          </div>
          <div className="kv-row">
            <span>Estimated Arrival</span>
            <span className="mono">{activeRail === "hyperevm" ? "~2–5 seconds" : "~4 seconds"}</span>
          </div>
        </div>

        {isMainnet && !isRealWallet && (
          <div className="callout callout-amber">
            Connect your wallet (MetaMask / Rabby) to read your live Mainnet USDC balance and
            deposit directly to your Papertrade Deposit Proxy.
          </div>
        )}

        {isMainnet && isRealWallet && activeRail === "elysium" && !hasElysiumBridge && (
          <div className="callout callout-amber">
            Elysium Mainnet (99901) Fast-Bridge contract deployment is pending. Switch to{" "}
            <strong>HyperEVM (999) · Direct</strong> above to deposit real Mainnet USDC now, or
            send HyperCore USDC directly to your Deposit Proxy.
          </div>
        )}

        {!mainnetRailBlocked && !isValid && gross > 0 && (
          <div className="callout callout-coral">
            {gross > effectiveBalance
              ? isMainnet
                ? activeRail === "hyperevm"
                  ? "Insufficient HyperEVM Mainnet (999) USDC balance in connected wallet."
                  : "Insufficient Elysium Mainnet (99901) USDC balance in connected wallet."
                : "Insufficient Elysium USDC balance. Click +1,000 Testnet USDC first."
              : `Minimum ${minRequired} USDC net required for Papertrade deposit sweep.`}
          </div>
        )}
        {error && <div className="callout callout-coral">{error}</div>}
        {statusMsg && <div className="callout callout-cyan">{statusMsg}</div>}

        <button
          className="btn btn-primary"
          disabled={!isValid || submitting}
          onClick={handleDeposit}
        >
          {submitting
            ? activeRail === "hyperevm"
              ? "Confirming on HyperEVM Mainnet…"
              : "Escrowing on Elysium & Filling…"
            : activeRail === "hyperevm"
              ? `Deposit $${gross || 0} USDC (HyperEVM 999)`
              : `Deposit $${gross || 0} USDC`}
        </button>

        {history.length > 0 && (
          <div className="kv-list">
            <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 600 }}>
              Recent Deposits
            </div>
            {history.map((h) => {
              const itemExplorer =
                h.rail === "hyperevm-direct" ? hyperEvmExplorer : elysiumExplorer;
              return (
                <div key={h.orderId} className="kv-row">
                  <span className="mono">
                    {h.txHash ? (
                      <a
                        href={`${itemExplorer}/tx/${h.txHash}`}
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
                        href={`${elysiumExplorer}/tx/${h.elysiumFillTxHash}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: "inherit", textDecoration: "none" }}
                        title={`Solver confirmFill tx: ${h.elysiumFillTxHash}`}
                      >
                        FILLED ON-CHAIN ↗
                      </a>
                    ) : h.txHash && h.state === "FILLED" ? (
                      <a
                        href={`${itemExplorer}/tx/${h.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: "inherit", textDecoration: "none" }}
                      >
                        CONFIRMED ↗
                      </a>
                    ) : h.state === "FILLED" ? (
                      "CREDITED"
                    ) : (
                      "FILLING"
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
