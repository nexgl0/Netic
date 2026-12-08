import { useEffect, useRef, useState } from "react";
import { CHAINS, type NetworkMode } from "@epb/sdk";
import type { WalletState } from "../hooks/useWallet";

interface HeaderBarProps {
  network: NetworkMode;
  wallet: WalletState;
  activeTab: "terminal" | "wallet" | "risk" | "docs";
  onSelectTab: (tab: "terminal" | "wallet" | "risk" | "docs") => void;
  onGoHome: () => void;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onSwitchElysium: () => void;
  onRegisterSessionKey: () => void;
}

export function HeaderBar({
  network,
  wallet,
  activeTab,
  onSelectTab,
  onGoHome,
  onOpenDeposit,
  onOpenWithdraw,
  onConnect,
  onDisconnect,
  onSwitchElysium,
  onRegisterSessionKey
}: HeaderBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const elysiumChain = network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;
  const wrongChain = wallet.address && wallet.chainId !== elysiumChain.id;

  useEffect(() => {
    if (!menuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!wallet.address) setMenuOpen(false);
  }, [wallet.address]);

  const handleCopy = async () => {
    if (!wallet.address) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard API failure
    }
  };

  return (
    <header className="header">
      <div className="header-inner">
        <div className="header-left-cluster">
          <a
            href="https://www.netictrade.xyz/"
            className="header-brand-wordmark"
            title="Netic"
            onClick={(e) => {
              if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
                e.preventDefault();
                onGoHome();
              }
            }}
          >
            Netic<span className="header-brand-dot" aria-hidden="true">.</span>
          </a>

          <nav className="header-nav" aria-label="Primary Navigation">
            <button
              type="button"
              className={`header-nav-item ${activeTab === "terminal" ? "active" : ""}`}
              onClick={() => onSelectTab("terminal")}
            >
              Trade
            </button>
            <button
              type="button"
              className={`header-nav-item ${activeTab === "wallet" ? "active" : ""}`}
              onClick={() => onSelectTab("wallet")}
            >
              Wallet
            </button>
            <button
              type="button"
              className={`header-nav-item ${activeTab === "risk" ? "active" : ""}`}
              onClick={() => onSelectTab("risk")}
            >
              Dashboard
            </button>
            <button
              type="button"
              className={`header-nav-item ${activeTab === "docs" ? "active" : ""}`}
              onClick={() => onSelectTab("docs")}
            >
              Docs
            </button>
          </nav>
        </div>

        <div className="header-right-cluster">
          <div className="header-fund-group">
            <button className="btn header-fund-btn header-deposit-btn" onClick={onOpenDeposit}>
              Deposit
            </button>
            <button className="btn header-fund-btn" onClick={onOpenWithdraw}>
              Withdraw
            </button>
          </div>

          <div className="header-actions">
            {wallet.address ? (
              <>
                {wrongChain && (
                  <button className="btn btn-sm badge-amber" onClick={onSwitchElysium}>
                    Switch ({elysiumChain.id})
                  </button>
                )}
                {!wallet.sessionKeyAddress && (
                  <button className="btn btn-sm btn-primary" onClick={onRegisterSessionKey}>
                    Sign Session Key
                  </button>
                )}
                <div className="header-wallet-wrap" ref={menuRef}>
                  <button
                    type="button"
                    className={`badge badge-cyan header-wallet-pill ${menuOpen ? "open" : ""}`}
                    title={wallet.address}
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((o) => !o)}
                  >
                    <img
                      src="/netic-mascot.svg"
                      alt="Netic Mascot"
                      className="header-wallet-avatar"
                    />
                    <span className="header-wallet-addr">
                      {wallet.isDemo ? "DEMO " : ""}
                      {wallet.address.slice(0, 8)}…{wallet.address.slice(-6)}
                    </span>
                    <svg
                      className="header-wallet-chevron"
                      viewBox="0 0 12 12"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M3 4.5L6 7.5L9 4.5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>

                  {menuOpen && (
                    <div className="header-wallet-menu" role="menu">
                      <div className="header-wallet-menu-addr mono">
                        {wallet.address.slice(0, 10)}…{wallet.address.slice(-8)}
                      </div>
                      <button
                        type="button"
                        className="header-wallet-menu-item"
                        onClick={() => void handleCopy()}
                      >
                        {copied ? "Copied Address ✓" : "Copy Address"}
                      </button>
                      <a
                        className="header-wallet-menu-item"
                        href={`${elysiumChain.explorerUrl}/address/${wallet.address}`}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => setMenuOpen(false)}
                      >
                        View on Explorer ↗
                      </a>
                      <div className="header-wallet-menu-divider" />
                      <button
                        type="button"
                        className="header-wallet-menu-item danger"
                        onClick={() => {
                          setMenuOpen(false);
                          onDisconnect();
                        }}
                      >
                        Disconnect Wallet
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <button
                className="btn btn-primary header-connect-btn"
                onClick={onConnect}
                disabled={wallet.connecting}
              >
                {wallet.connecting ? "Connecting…" : "Connect Wallet"}
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
