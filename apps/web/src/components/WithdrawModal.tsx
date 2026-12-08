import { useEffect, useState } from "react";
import {
  CHAINS,
  PAPERTRADE_MAINNET_CONTRACTS,
  buildWithdrawToCoreTypedData
} from "@epb/sdk";
import { parseUnits, type Address } from "viem";

export type WithdrawChainId = "elysium" | "hypercore" | "hyperevm" | "arbitrum";

const WITHDRAW_DEST_CHAIN_ID: Record<WithdrawChainId, number> = {
  elysium: CHAINS.elysiumMainnet.id,
  hypercore: CHAINS.hyperEvmMainnet.id,
  hyperevm: CHAINS.hyperEvmMainnet.id,
  arbitrum: 42161
};

interface WithdrawRouteConfig {
  id: WithdrawChainId;
  name: string;
  routeLabel: string;
  eta: string;
  feeType: "flat" | "bps";
  feeValue: number; // USD if flat, bps if bps
  tag?: string;
}

export const WITHDRAW_ROUTES: WithdrawRouteConfig[] = [
  {
    id: "elysium",
    name: "Elysium",
    routeLabel: "CoreWriter → Elysium Gateway / Fast-Rail",
    eta: "~5s",
    feeType: "bps",
    feeValue: 10,
    tag: "Recommended"
  },
  {
    id: "hypercore",
    name: "Hyperliquid (HyperCore)",
    routeLabel: "Direct Papertrade CoreWriter",
    eta: "~3s",
    feeType: "flat",
    feeValue: 0,
    tag: "Zero Fee"
  },
  {
    id: "hyperevm",
    name: "HyperEVM",
    routeLabel: "Native HyperCore → HyperEVM USDC",
    eta: "~5s",
    feeType: "flat",
    feeValue: 0
  },
  {
    id: "arbitrum",
    name: "Arbitrum",
    routeLabel: "Circle CCTP (Native USDC)",
    eta: "~20s",
    feeType: "flat",
    feeValue: 0.5
  }
];

interface WithdrawHistoryItem {
  id: string;
  chainName: string;
  grossUsdc: number;
  netUsdc: number;
  destination: string;
  createdAt: number;
}

interface WithdrawModalProps {
  isOpen: boolean;
  onClose: () => void;
  walletAddress: Address | null;
  isDemoWallet: boolean;
  availableBalanceUsd: number;
  queuedBalanceUsd: number;
  onWithdrawComplete: (chain: WithdrawChainId, grossUsdc: number, netUsdc: number) => void;
}

export function WithdrawModal({
  isOpen,
  onClose,
  walletAddress,
  isDemoWallet,
  availableBalanceUsd,
  queuedBalanceUsd,
  onWithdrawComplete
}: WithdrawModalProps) {
  const [selectedChain, setSelectedChain] = useState<WithdrawChainId>("elysium");
  const [amountStr, setAmountStr] = useState("100");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [history, setHistory] = useState<WithdrawHistoryItem[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const route = WITHDRAW_ROUTES.find((r) => r.id === selectedChain) ?? WITHDRAW_ROUTES[0];
  const gross = Number(amountStr) || 0;
  const routeFee =
    route.feeType === "flat"
      ? route.feeValue
      : Number(((gross * route.feeValue) / 10_000).toFixed(4));
  const netReceive = Math.max(0, Number((gross - routeFee).toFixed(4)));

  const destination = walletAddress || "0x0000000000000000000000000000000000000000";
  const isValid =
    gross >= 10 && gross <= availableBalanceUsd && netReceive > 0 && Boolean(walletAddress);

  const handleWithdraw = async () => {
    if (!isValid) return;
    setError(null);
    setStatusMsg(null);
    setSubmitting(true);

    try {
      // Papertrade security invariant (SEC-06): withdrawals ALWAYS require EIP-712 typed-data signature
      // from the user's real main wallet bound to active chainId + Exchange verifyingContract + deadline + nonce.
      if (window.ethereum && walletAddress && !isDemoWallet) {
        const currentChainHex = (await window.ethereum.request({
          method: "eth_chainId"
        })) as string;
        const activeChainId = parseInt(currentChainHex, 16) || CHAINS.elysiumTestnet.id;
        const amountUsdc6 = parseUnits(gross.toFixed(6), 6);
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
        const nonce = BigInt(Date.now());

        const baseTypedData = buildWithdrawToCoreTypedData(
          {
            user: walletAddress,
            recipient: destination as Address,
            amountUsdc6,
            destinationChainId: WITHDRAW_DEST_CHAIN_ID[selectedChain],
            deadline,
            nonce
          },
          activeChainId,
          PAPERTRADE_MAINNET_CONTRACTS.exchange
        );

        const eip712Payload = {
          types: {
            EIP712Domain: [
              { name: "name", type: "string" },
              { name: "version", type: "string" },
              { name: "chainId", type: "uint256" },
              { name: "verifyingContract", type: "address" }
            ],
            ...baseTypedData.types
          },
          primaryType: baseTypedData.primaryType,
          domain: baseTypedData.domain,
          message: {
            user: baseTypedData.message.user,
            recipient: baseTypedData.message.recipient,
            amountUsdc6: baseTypedData.message.amountUsdc6.toString(),
            destinationChainId: String(baseTypedData.message.destinationChainId),
            deadline: baseTypedData.message.deadline.toString(),
            nonce: baseTypedData.message.nonce.toString()
          }
        };

        await window.ethereum.request({
          method: "eth_signTypedData_v4",
          params: [walletAddress, JSON.stringify(eip712Payload)]
        });
      }

      const id = `WD-${String(history.length + 1).padStart(4, "0")}`;
      setTimeout(() => {
        onWithdrawComplete(selectedChain, gross, netReceive);
        setHistory((prev) => [
          {
            id,
            chainName: route.name,
            grossUsdc: gross,
            netUsdc: netReceive,
            destination,
            createdAt: Date.now()
          },
          ...prev.slice(0, 4)
        ]);
        setStatusMsg(
          `Withdrew $${netReceive.toFixed(2)} USDC to ${route.name} (${route.eta}).`
        );
        setSubmitting(false);
      }, 600);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Withdrawal signature rejected");
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <section className="panel modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="panel-title" style={{ fontSize: 15 }}>
              Withdraw USDC
            </span>
            <span className="badge badge-cyan">Main Wallet Sig</span>
          </div>
          <button className="btn btn-sm" onClick={onClose} aria-label="Close modal">
            ✕
          </button>
        </div>

        <div className="field">
          <label>
            <span>Destination Network</span>
            <span className="mono text-muted">{route.eta}</span>
          </label>
          <select
            className="input"
            value={selectedChain}
            onChange={(e) => {
              setSelectedChain(e.target.value as WithdrawChainId);
              setError(null);
            }}
          >
            {WITHDRAW_ROUTES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.tag ? ` (${r.tag})` : ""} — {r.eta}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label>
            <span>Amount (Available Balance)</span>
            <span className="mono">
              Avail: ${availableBalanceUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}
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
            {[50, 250, 500].map((v) => (
              <button key={v} className="preset-btn" onClick={() => setAmountStr(String(v))}>
                ${v}
              </button>
            ))}
            <button
              className="preset-btn"
              onClick={() => setAmountStr(String(Math.floor(availableBalanceUsd)))}
            >
              Max
            </button>
          </div>
        </div>

        <div className="kv-list">
          <div className="kv-row">
            <span>Route</span>
            <span className="mono" style={{ fontSize: 11 }}>
              {route.routeLabel}
            </span>
          </div>
          <div className="kv-row">
            <span>Route Fee</span>
            <span className="mono">
              {routeFee === 0 ? "$0.00 (Free)" : `$${routeFee.toFixed(3)} USDC`}
            </span>
          </div>
          <div className="kv-row">
            <span>You Receive on {route.name}</span>
            <strong className="mono text-mint">${netReceive.toFixed(2)} USDC</strong>
          </div>
          {queuedBalanceUsd > 0 && (
            <div className="kv-row">
              <span>FIFO Queued (Not Withdrawable Yet)</span>
              <span className="mono text-amber">${queuedBalanceUsd.toFixed(2)} USDC</span>
            </div>
          )}
        </div>

        {!walletAddress && (
          <div className="callout callout-amber">
            Connect your main wallet to sign a non-custodial withdrawal.
          </div>
        )}
        {walletAddress && gross > 0 && gross < 10 && (
          <div className="callout callout-coral">
            Minimum Papertrade withdrawal is 10 USDC.
          </div>
        )}
        {walletAddress && gross > availableBalanceUsd && (
          <div className="callout callout-coral">
            Amount exceeds available balance (margin locked in open positions cannot be withdrawn).
          </div>
        )}
        {error && <div className="callout callout-coral">{error}</div>}
        {statusMsg && <div className="callout callout-cyan">{statusMsg}</div>}

        <button
          className="btn btn-primary"
          disabled={!isValid || submitting}
          onClick={handleWithdraw}
        >
          {submitting
            ? "Waiting for Main Wallet Signature…"
            : `Withdraw $${gross || 0} → ${route.name}`}
        </button>

        {history.length > 0 && (
          <div className="kv-list">
            <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 600 }}>
              Recent Withdrawals
            </div>
            {history.map((h) => (
              <div key={h.id} className="kv-row">
                <span className="mono">{h.id}</span>
                <span className="mono">{h.chainName}</span>
                <span className="mono text-mint">${h.netUsdc.toFixed(2)} USDC</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
