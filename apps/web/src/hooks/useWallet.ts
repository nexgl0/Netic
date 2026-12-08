import { useCallback, useEffect, useState } from "react";
import {
  CHAINS,
  PAPERTRADE_MAINNET_CONTRACTS,
  TRADE_INTENT_TTL_SECONDS,
  buildRegisterSessionKeyTypedData,
  deriveCreate2DepositProxy,
  type NetworkMode
} from "@epb/sdk";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ensureElysiumChain, readPapertradeDepositProxy } from "../lib/elysiumContracts";

/** Netic strict security default: 24-hour Session Key TTL (within Papertrade's 30-day max). */
export const NETIC_SESSION_TTL_SECONDS = 24 * 60 * 60;

const WALLET_AUTOCONNECT_KEY = "netic.wallet.autoconnect.v1";
const SESSION_STORAGE_KEY = "netic.session.v1";

interface PersistedSession {
  userAddress: Address;
  sessionKeyAddress: Address;
  sessionKeySignature: Hex;
  sessionKeyExpiresAt: number;
}

function loadValidSession(userAddress: Address): PersistedSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (
      !parsed.userAddress ||
      !parsed.sessionKeyAddress ||
      !parsed.sessionKeySignature ||
      typeof parsed.sessionKeyExpiresAt !== "number"
    ) {
      return null;
    }
    if (parsed.userAddress.toLowerCase() !== userAddress.toLowerCase()) {
      return null;
    }
    const remainingSec = (parsed.sessionKeyExpiresAt - Date.now()) / 1000;
    if (remainingSec <= TRADE_INTENT_TTL_SECONDS) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed as PersistedSession;
  } catch {
    return null;
  }
}

function saveSession(session: PersistedSession | null) {
  try {
    if (!session) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export interface WalletState {
  address: Address | null;
  chainId: number | null;
  isDemo: boolean;
  depositProxy: Address | null;
  sessionKeyAddress: Address | null;
  sessionKeySignature: Hex | null;
  sessionKeyExpiresAt: number | null;
  builderAddress: Address;
  connecting: boolean;
  signingSession: boolean;
  error: string | null;
}

const DEMO_INIT_CODE_HASH: Hex =
  "0x6b3a7f5f9e2c11d4a98f76c3185b8e30f92c1747a2f158c0c19d74b8c3b8e901";

const CONFIGURED_BUILDER = import.meta.env.VITE_PAPERTRADE_BUILDER_ADDRESS;
const BUILDER_ADDRESS: Address =
  CONFIGURED_BUILDER && CONFIGURED_BUILDER.startsWith("0x") && CONFIGURED_BUILDER.length === 42
    ? (CONFIGURED_BUILDER as Address)
    : "0x000000000000000000000000000000000000b01d";

export function useWallet(network: NetworkMode) {
  const [state, setState] = useState<WalletState>({
    address: null,
    chainId: null,
    isDemo: false,
    depositProxy: null,
    sessionKeyAddress: null,
    sessionKeySignature: null,
    sessionKeyExpiresAt: null,
    builderAddress: BUILDER_ADDRESS,
    connecting: false,
    signingSession: false,
    error: null
  });

  const targetElysium = network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;

  // Silently rehydrate authorized wallet & valid 24h Session Key across reloads / HMR updates
  useEffect(() => {
    let cancelled = false;

    const hydrateConnectedWallet = async () => {
      const eth = window.ethereum;
      if (!eth) return;
      if (window.localStorage.getItem(WALLET_AUTOCONNECT_KEY) === "false") return;

      try {
        const accounts = (await eth.request({ method: "eth_accounts" })) as Address[];
        if (cancelled || !Array.isArray(accounts) || accounts.length === 0) return;

        const addr = accounts[0];
        const chainHex = (await eth.request({ method: "eth_chainId" })) as string;
        if (cancelled) return;

        const savedSession = loadValidSession(addr);
        setState((s) => ({
          ...s,
          address: addr,
          chainId: parseInt(chainHex, 16),
          isDemo: false,
          depositProxy: deriveCreate2DepositProxy(addr, DEMO_INIT_CODE_HASH),
          sessionKeyAddress: savedSession?.sessionKeyAddress ?? s.sessionKeyAddress,
          sessionKeySignature: savedSession?.sessionKeySignature ?? s.sessionKeySignature,
          sessionKeyExpiresAt: savedSession?.sessionKeyExpiresAt ?? s.sessionKeyExpiresAt,
          error: null
        }));
      } catch {
        // Silent auto-reconnect should never surface an intrusive banner on load
      }
    };

    void hydrateConnectedWallet();
    // Retry once shortly after mount for wallet extensions (e.g. Rabby) that inject async
    const retryTimer = window.setTimeout(() => {
      if (!cancelled) void hydrateConnectedWallet();
    }, 300);

    const eth = window.ethereum;
    if (!eth?.on) {
      return () => {
        cancelled = true;
        window.clearTimeout(retryTimer);
      };
    }

    const handleChainChanged = (chainHex: unknown) => {
      if (typeof chainHex === "string") {
        setState((s) => ({ ...s, chainId: parseInt(chainHex, 16), error: null }));
      }
    };
    const handleAccountsChanged = (accounts: unknown) => {
      if (Array.isArray(accounts) && accounts.length > 0 && typeof accounts[0] === "string") {
        const addr = accounts[0] as Address;
        const savedSession = loadValidSession(addr);
        setState((s) => ({
          ...s,
          address: addr,
          isDemo: false,
          depositProxy: deriveCreate2DepositProxy(addr, DEMO_INIT_CODE_HASH),
          sessionKeyAddress: savedSession?.sessionKeyAddress ?? null,
          sessionKeySignature: savedSession?.sessionKeySignature ?? null,
          sessionKeyExpiresAt: savedSession?.sessionKeyExpiresAt ?? null,
          error: null
        }));
      } else if (Array.isArray(accounts) && accounts.length === 0) {
        setState((s) => ({
          ...s,
          address: null,
          depositProxy: null,
          sessionKeyAddress: null,
          sessionKeySignature: null,
          sessionKeyExpiresAt: null,
          error: null
        }));
      }
    };

    eth.on("chainChanged", handleChainChanged);
    eth.on("accountsChanged", handleAccountsChanged);
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      eth.removeListener?.("chainChanged", handleChainChanged);
      eth.removeListener?.("accountsChanged", handleAccountsChanged);
    };
  }, []);

  // Resolve the user's real on-chain Papertrade Deposit Proxy from HyperEVM Mainnet (999)
  // `DepositProxyFactory.computeProxyAddress(user)` so Mainnet deposits never use a demo hash.
  useEffect(() => {
    if (!state.address || state.isDemo || network !== "mainnet") return;
    let cancelled = false;
    void readPapertradeDepositProxy(state.address)
      .then((liveProxy) => {
        if (!cancelled) {
          setState((s) =>
            s.address && s.address.toLowerCase() === state.address?.toLowerCase()
              ? { ...s, depositProxy: liveProxy }
              : s
          );
        }
      })
      .catch(() => {
        // Keep current proxy if HyperEVM RPC transiently fails
      });
    return () => {
      cancelled = true;
    };
  }, [state.address, state.isDemo, network]);

  const connectWallet = useCallback(async (): Promise<Address | null> => {
    setState((s) => ({ ...s, connecting: true, error: null }));
    try {
      if (!window.ethereum) {
        const demoAddr: Address = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
        const proxy = deriveCreate2DepositProxy(demoAddr, DEMO_INIT_CODE_HASH);
        const savedSession = loadValidSession(demoAddr);
        setState((s) => ({
          ...s,
          address: demoAddr,
          chainId: targetElysium.id,
          isDemo: true,
          depositProxy: proxy,
          sessionKeyAddress: savedSession?.sessionKeyAddress ?? null,
          sessionKeySignature: savedSession?.sessionKeySignature ?? null,
          sessionKeyExpiresAt: savedSession?.sessionKeyExpiresAt ?? null,
          connecting: false
        }));
        return demoAddr;
      }

      const accounts = (await window.ethereum.request({
        method: "eth_requestAccounts"
      })) as Address[];
      const addr = accounts[0];
      const chainHex = (await window.ethereum.request({ method: "eth_chainId" })) as string;
      const proxy = deriveCreate2DepositProxy(addr, DEMO_INIT_CODE_HASH);
      const savedSession = loadValidSession(addr);

      try {
        window.localStorage.setItem(WALLET_AUTOCONNECT_KEY, "true");
      } catch {
        // Ignore storage errors
      }

      setState((s) => ({
        ...s,
        address: addr,
        chainId: parseInt(chainHex, 16),
        isDemo: false,
        depositProxy: proxy,
        sessionKeyAddress: savedSession?.sessionKeyAddress ?? null,
        sessionKeySignature: savedSession?.sessionKeySignature ?? null,
        sessionKeyExpiresAt: savedSession?.sessionKeyExpiresAt ?? null,
        connecting: false
      }));
      return addr;
    } catch (err) {
      setState((s) => ({
        ...s,
        connecting: false,
        error: err instanceof Error ? err.message : "Wallet connection failed"
      }));
      return null;
    }
  }, [targetElysium.id]);

  const switchToElysium = useCallback(async () => {
    if (!window.ethereum || state.isDemo) {
      setState((s) => ({ ...s, chainId: targetElysium.id, error: null }));
      return;
    }
    try {
      const id = await ensureElysiumChain(network);
      setState((s) => ({ ...s, chainId: id, error: null }));
    } catch (err) {
      setState((s) => ({
        ...s,
        error: err instanceof Error ? err.message : "Failed to switch to Elysium"
      }));
    }
  }, [network, state.isDemo, targetElysium.id]);

  // Auto-expire Session Key once < 1h remains (Papertrade trade intents require >= 1h validity)
  useEffect(() => {
    if (!state.sessionKeyExpiresAt) return;
    const checkExpiry = () => {
      const remainingSec = (state.sessionKeyExpiresAt! - Date.now()) / 1000;
      if (remainingSec <= TRADE_INTENT_TTL_SECONDS) {
        saveSession(null);
        setState((s) => ({
          ...s,
          sessionKeyAddress: null,
          sessionKeySignature: null,
          sessionKeyExpiresAt: null
        }));
      }
    };
    checkExpiry();
    const timer = window.setInterval(checkExpiry, 30_000);
    return () => window.clearInterval(timer);
  }, [state.sessionKeyExpiresAt]);

  const registerSessionKey = useCallback(async () => {
    setState((s) => ({ ...s, signingSession: true, error: null }));
    try {
      let activeAddress = state.address;
      if (!activeAddress) {
        activeAddress = await connectWallet();
        if (!activeAddress) {
          setState((s) => ({ ...s, signingSession: false }));
          return;
        }
      }

      // Generate a real ephemeral scoped session keypair in browser memory (24h expiry)
      const ephemeralPrivKey = generatePrivateKey();
      const ephemeralAccount = privateKeyToAccount(ephemeralPrivKey);
      const expirySec = BigInt(Math.floor(Date.now() / 1000) + NETIC_SESSION_TTL_SECONDS);

      let signature: Hex = "0xdemo000000000000000000000000000000000000000000000000000000000001";

      if (window.ethereum && !state.isDemo) {
        // Ensure wallet is on Elysium (99801 / 99901) so EIP-712 domain.chainId matches active chain
        const verifiedChainId = await ensureElysiumChain(network);
        const baseTypedData = buildRegisterSessionKeyTypedData(
          {
            user: activeAddress,
            sessionKey: ephemeralAccount.address,
            feeAddress: state.builderAddress,
            expiry: expirySec,
            nonce: BigInt(Date.now())
          },
          verifiedChainId,
          PAPERTRADE_MAINNET_CONTRACTS.sessionKeyManager
        );

        // EIP-712 v4 requires explicit EIP712Domain type definition for raw eth_signTypedData_v4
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
            sessionKey: baseTypedData.message.sessionKey,
            feeAddress: baseTypedData.message.feeAddress,
            expiry: baseTypedData.message.expiry.toString(),
            nonce: baseTypedData.message.nonce.toString()
          }
        };

        signature = (await window.ethereum.request({
          method: "eth_signTypedData_v4",
          params: [activeAddress, JSON.stringify(eip712Payload)]
        })) as Hex;
      }

      const expiresAtMs = Number(expirySec) * 1000;
      saveSession({
        userAddress: activeAddress,
        sessionKeyAddress: ephemeralAccount.address,
        sessionKeySignature: signature,
        sessionKeyExpiresAt: expiresAtMs
      });

      setState((s) => ({
        ...s,
        chainId: targetElysium.id,
        sessionKeyAddress: ephemeralAccount.address,
        sessionKeySignature: signature,
        sessionKeyExpiresAt: expiresAtMs,
        signingSession: false,
        error: null
      }));
    } catch (err) {
      setState((s) => ({
        ...s,
        signingSession: false,
        error: err instanceof Error ? err.message : "Session key signature rejected"
      }));
    }
  }, [connectWallet, network, state.address, state.builderAddress, state.isDemo, targetElysium.id]);

  const revokeLocalSessionKey = useCallback(() => {
    saveSession(null);
    setState((s) => ({
      ...s,
      sessionKeyAddress: null,
      sessionKeySignature: null,
      sessionKeyExpiresAt: null
    }));
  }, []);

  const disconnectWallet = useCallback(async () => {
    try {
      window.localStorage.setItem(WALLET_AUTOCONNECT_KEY, "false");
    } catch {
      // Ignore storage errors
    }
    saveSession(null);

    // Best-effort EIP-2255 permission revoke (supported by Rabby & MetaMask)
    if (window.ethereum) {
      try {
        await window.ethereum.request({
          method: "wallet_revokePermissions",
          params: [{ eth_accounts: {} }]
        });
      } catch {
        // Wallet may not implement wallet_revokePermissions; local disconnect still applies
      }
    }

    setState((s) => ({
      ...s,
      address: null,
      chainId: null,
      isDemo: false,
      depositProxy: null,
      sessionKeyAddress: null,
      sessionKeySignature: null,
      sessionKeyExpiresAt: null,
      connecting: false,
      signingSession: false,
      error: null
    }));
  }, []);

  return {
    wallet: state,
    connectWallet,
    disconnectWallet,
    switchToElysium,
    registerSessionKey,
    revokeLocalSessionKey
  };
}
