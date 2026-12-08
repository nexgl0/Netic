import { CHAINS, type NetworkMode } from "@epb/sdk";
import type { WalletState } from "../hooks/useWallet";

interface HeaderBarProps {
  network: NetworkMode;
  wallet: WalletState;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
  onConnect: () => void;
  onSwitchElysium: () => void;
  onRegisterSessionKey: () => void;
}

export function HeaderBar({
  network,
  wallet,
  onOpenDeposit,
  onOpenWithdraw,
  onConnect,
  onSwitchElysium,
  onRegisterSessionKey
}: HeaderBarProps) {
  const elysiumChain = network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;
  const wrongChain = wallet.address && wallet.chainId !== elysiumChain.id;

  return (
    <header className="header">
      <div className="header-inner">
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
                <span className="badge badge-cyan header-wallet-pill" title={wallet.address}>
                  <img
                    src="/netic-mascot.svg"
                    alt="Netic Mascot"
                    className="header-wallet-avatar"
                  />
                  <span className="header-wallet-addr">
                    {wallet.isDemo ? "DEMO " : ""}
                    {wallet.address.slice(0, 8)}…{wallet.address.slice(-6)}
                  </span>
                </span>
              </>
            ) : (
              <button className="btn btn-primary header-connect-btn" onClick={onConnect} disabled={wallet.connecting}>
                {wallet.connecting ? "Connecting…" : "Connect Wallet"}
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
