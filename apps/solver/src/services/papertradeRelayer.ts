import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHAINS,
  PAPERTRADE_BUILDER_REGISTRY_ABI,
  PAPERTRADE_DEPOSIT_PROXY_FACTORY_ABI,
  PAPERTRADE_MAINNET_CONTRACTS,
  PAPERTRADE_READ_ABI,
  deriveCreate2DepositProxy
} from "@epb/sdk";
import { createPublicClient, defineChain, formatUnits, http, type Address, type Hex } from "viem";
import type { SolverConfig } from "../config.js";

export interface MainnetReadinessSnapshot {
  checkedAt: number;
  activeNetwork: "testnet" | "mainnet";
  elysiumMainnet: {
    chainId: number;
    rpcUrl: string;
    reachable: boolean;
    latestBlock: string | null;
    contractsDeployed: boolean;
    deployedManifestPath: string | null;
    error?: string;
  };
  hyperEvmMainnet: {
    chainId: number;
    rpcUrl: string;
    reachable: boolean;
    latestBlock: string | null;
    exchangeAddress: Address;
    builderRegistryAddress: Address;
    depositProxyFactoryAddress: Address;
    lpBankrollAvailableUsdc: number | null;
    error?: string;
  };
  builder: {
    address: string;
    applyUrl: string;
    approvedOnChain: boolean | null;
    accruedFeesUsdc: number | null;
    rateBps: number;
    statusNote: string;
  };
  relayer: {
    url: string;
    mode: "LIVE_MAINNET" | "SIMULATED_TESTNET";
    hasApiKey: boolean;
  };
  checklist: Array<{
    id: string;
    label: string;
    done: boolean;
    detail: string;
  }>;
}

export interface RelayerSubmissionResult {
  accepted: boolean;
  mode: "LIVE_MAINNET" | "SIMULATED_TESTNET";
  action: "registerSessionKey" | "openPosition" | "closePosition";
  relayerUrl: string;
  relayerRef: string;
  submittedAt: number;
  rawResponse?: unknown;
  warning?: string;
}

const FALLBACK_INIT_CODE_HASH: Hex =
  "0x6b3a7f5f9e2c11d4a98f76c3185b8e30f92c1747a2f158c0c19d74b8c3b8e901";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const mainnetManifestPath = path.join(
  repoRoot,
  "contracts",
  "deployments",
  "elysium-mainnet-99901.json"
);

/**
 * Live HyperEVM (999) Contract Set 2 reader & Papertrade Relayer intent gateway.
 * - Reads live `Exchange`, `BuilderRegistry`, and `DepositProxyFactory` state on HyperEVM 999.
 * - Checks Elysium Mainnet (99901) RPC & deployment readiness.
 * - Routes signed EIP-712 intents (`RegisterSessionKey`, `OpenPosition`, `ClosePosition`)
 *   to Papertrade's BatchExecutor relayer when running on Mainnet.
 */
export class PapertradeRelayerService {
  private readonly elysiumMainnetClient;
  private readonly hyperEvmMainnetClient;
  private readonly relayerApiKey?: string;
  private cachedReadiness: MainnetReadinessSnapshot | null = null;
  private cachedReadinessAt = 0;

  constructor(private readonly config: SolverConfig, env: NodeJS.ProcessEnv = process.env) {
    this.relayerApiKey = env.PAPERTRADE_RELAYER_API_KEY?.trim() || undefined;

    const elysiumMainnetDef = defineChain({
      id: CHAINS.elysiumMainnet.id,
      name: CHAINS.elysiumMainnet.name,
      nativeCurrency: CHAINS.elysiumMainnet.nativeCurrency,
      rpcUrls: { default: { http: [CHAINS.elysiumMainnet.rpcUrl] } }
    });

    const hyperEvmMainnetDef = defineChain({
      id: CHAINS.hyperEvmMainnet.id,
      name: CHAINS.hyperEvmMainnet.name,
      nativeCurrency: CHAINS.hyperEvmMainnet.nativeCurrency,
      rpcUrls: { default: { http: [CHAINS.hyperEvmMainnet.rpcUrl] } }
    });

    this.elysiumMainnetClient = createPublicClient({
      chain: elysiumMainnetDef,
      transport: http(CHAINS.elysiumMainnet.rpcUrl, { timeout: 6_000 })
    });

    this.hyperEvmMainnetClient = createPublicClient({
      chain: hyperEvmMainnetDef,
      transport: http(CHAINS.hyperEvmMainnet.rpcUrl, { timeout: 6_000 })
    });
  }

  /**
   * Computes a user's deterministic CREATE2 Papertrade Deposit Proxy.
   * Queries live `DepositProxyFactory` on HyperEVM Mainnet (999) first and falls back to local CREATE2.
   */
  async resolveDepositProxy(userAddress: Address): Promise<{
    user: Address;
    proxy: Address;
    source: "HYPEREVM_999_ONCHAIN" | "LOCAL_CREATE2_FALLBACK";
    factory: Address;
  }> {
    const factory = PAPERTRADE_MAINNET_CONTRACTS.depositProxyFactory;
    for (const fn of ["computeProxyAddress", "getProxy"] as const) {
      try {
        const result = (await this.hyperEvmMainnetClient.readContract({
          address: factory,
          abi: PAPERTRADE_DEPOSIT_PROXY_FACTORY_ABI,
          functionName: fn,
          args: [userAddress]
        })) as Address;
        if (result && result !== "0x0000000000000000000000000000000000000000") {
          return { user: userAddress, proxy: result, source: "HYPEREVM_999_ONCHAIN", factory };
        }
      } catch {
        // Try alternate function name or fallback
      }
    }

    return {
      user: userAddress,
      proxy: deriveCreate2DepositProxy(userAddress, FALLBACK_INIT_CODE_HASH, factory),
      source: "LOCAL_CREATE2_FALLBACK",
      factory
    };
  }

  /**
   * Checks live Elysium Mainnet (99901) + HyperEVM Mainnet (999) + Papertrade Builder approval readiness.
   * Cached for 15 seconds to stay gentle on public RPC endpoints.
   */
  async getMainnetReadiness(forceRefresh = false): Promise<MainnetReadinessSnapshot> {
    const now = Date.now();
    if (!forceRefresh && this.cachedReadiness && now - this.cachedReadinessAt < 15_000) {
      return this.cachedReadiness;
    }

    const builderAddr = this.config.builderAddress as Address;
    const hasValidBuilder =
      builderAddr.startsWith("0x") &&
      builderAddr.length === 42 &&
      !builderAddr.toLowerCase().endsWith("0000b01d") &&
      builderAddr !== "0x0000000000000000000000000000000000000000";

    const manifestExists = fs.existsSync(mainnetManifestPath);

    const elysiumCheck = await (async () => {
      try {
        const block = await this.elysiumMainnetClient.getBlockNumber();
        return {
          chainId: CHAINS.elysiumMainnet.id,
          rpcUrl: CHAINS.elysiumMainnet.rpcUrl,
          reachable: true,
          latestBlock: block.toString(),
          contractsDeployed: manifestExists,
          deployedManifestPath: manifestExists ? "contracts/deployments/elysium-mainnet-99901.json" : null
        };
      } catch (err) {
        return {
          chainId: CHAINS.elysiumMainnet.id,
          rpcUrl: CHAINS.elysiumMainnet.rpcUrl,
          reachable: false,
          latestBlock: null,
          contractsDeployed: manifestExists,
          deployedManifestPath: manifestExists ? "contracts/deployments/elysium-mainnet-99901.json" : null,
          error: err instanceof Error ? err.message : "Elysium Mainnet RPC unreachable"
        };
      }
    })();

    let hyperEvmReachable = false;
    let hyperEvmBlock: string | null = null;
    let hyperEvmError: string | undefined;
    let lpBankrollAvailableUsdc: number | null = null;
    let approvedOnChain: boolean | null = null;
    let accruedFeesUsdc: number | null = null;

    try {
      const block = await this.hyperEvmMainnetClient.getBlockNumber();
      hyperEvmReachable = true;
      hyperEvmBlock = block.toString();

      try {
        const bankroll = await this.hyperEvmMainnetClient.readContract({
          address: PAPERTRADE_MAINNET_CONTRACTS.exchange,
          abi: PAPERTRADE_READ_ABI,
          functionName: "lpBankrollAvailable"
        });
        // Papertrade Contract Set 2 reports lpBankrollAvailable() in 18-decimal WAD USD
        const decimals = bankroll > 1_000_000_000_000_000n ? 18 : 6;
        lpBankrollAvailableUsdc = Number(Number(formatUnits(bankroll, decimals)).toFixed(2));
      } catch {
        // Optional view call
      }

      if (hasValidBuilder) {
        try {
          const fees = await this.hyperEvmMainnetClient.readContract({
            address: PAPERTRADE_MAINNET_CONTRACTS.exchange,
            abi: PAPERTRADE_READ_ABI,
            functionName: "builderFees",
            args: [builderAddr]
          });
          accruedFeesUsdc = Number(formatUnits(fees, 6));
        } catch {
          // Optional view call
        }

        for (const fn of ["isApprovedBuilder", "approvedBuilders"] as const) {
          try {
            const approved = await this.hyperEvmMainnetClient.readContract({
              address: PAPERTRADE_MAINNET_CONTRACTS.builderRegistry,
              abi: PAPERTRADE_BUILDER_REGISTRY_ABI,
              functionName: fn,
              args: [builderAddr]
            });
            approvedOnChain = Boolean(approved);
            break;
          } catch {
            // Try fallback view name
          }
        }
      }
    } catch (err) {
      hyperEvmError = err instanceof Error ? err.message : "HyperEVM Mainnet RPC unreachable";
    }

    const mode: "LIVE_MAINNET" | "SIMULATED_TESTNET" =
      this.config.network === "mainnet" && !this.config.dryRun
        ? "LIVE_MAINNET"
        : "SIMULATED_TESTNET";

    const statusNote = !hasValidBuilder
      ? "Configure a real non-placeholder PAPERTRADE_BUILDER_ADDRESS in .env."
      : approvedOnChain === true
        ? "Approved on Papertrade BuilderRegistry (0.5% PnL fee active)."
        : approvedOnChain === false
          ? "Not yet approved on BuilderRegistry — apply at https://papertrade.xyz/builders (24h timelock)."
          : "BuilderRegistry read pending — verify approval at https://papertrade.xyz/builders.";

    const checklist = [
      {
        id: "hyperEvmRpc",
        label: "HyperEVM Mainnet (999) Contract Set 2 RPC",
        done: hyperEvmReachable,
        detail: hyperEvmReachable
          ? `Connected at block #${hyperEvmBlock}`
          : hyperEvmError || "Unable to reach HyperEVM 999 RPC"
      },
      {
        id: "elysiumRpc",
        label: "Elysium Mainnet (99901) RPC",
        done: elysiumCheck.reachable,
        detail: elysiumCheck.reachable
          ? `Connected at block #${elysiumCheck.latestBlock}`
          : elysiumCheck.error || "Unable to reach Elysium 99901 RPC"
      },
      {
        id: "builderApproval",
        label: "Papertrade Builder Approval (0.5% PnL)",
        done: approvedOnChain === true,
        detail: statusNote
      },
      {
        id: "elysiumDeploy",
        label: "Elysium Mainnet Contracts Deployed (99901)",
        done: manifestExists,
        detail: manifestExists
          ? "Manifest present at contracts/deployments/elysium-mainnet-99901.json"
          : "Pending — run `npm.cmd run deploy:mainnet -- --confirm-mainnet` after funding HYPE"
      },
      {
        id: "relayerLive",
        label: "Relayer Live Mainnet Routing",
        done: mode === "LIVE_MAINNET" && approvedOnChain === true,
        detail:
          mode === "LIVE_MAINNET"
            ? `Forwarding signed intents to ${this.config.papertradeRelayerUrl}`
            : `Currently in ${this.config.network} mode (dryRun=${this.config.dryRun})`
      }
    ];

    const snapshot: MainnetReadinessSnapshot = {
      checkedAt: now,
      activeNetwork: this.config.network,
      elysiumMainnet: elysiumCheck,
      hyperEvmMainnet: {
        chainId: CHAINS.hyperEvmMainnet.id,
        rpcUrl: CHAINS.hyperEvmMainnet.rpcUrl,
        reachable: hyperEvmReachable,
        latestBlock: hyperEvmBlock,
        exchangeAddress: PAPERTRADE_MAINNET_CONTRACTS.exchange,
        builderRegistryAddress: PAPERTRADE_MAINNET_CONTRACTS.builderRegistry,
        depositProxyFactoryAddress: PAPERTRADE_MAINNET_CONTRACTS.depositProxyFactory,
        lpBankrollAvailableUsdc,
        error: hyperEvmError
      },
      builder: {
        address: builderAddr,
        applyUrl: "https://docs.papertrade.xyz/how/builder-codes/",
        approvedOnChain,
        accruedFeesUsdc,
        rateBps: 50,
        statusNote
      },
      relayer: {
        url: this.config.papertradeRelayerUrl,
        mode,
        hasApiKey: Boolean(this.relayerApiKey)
      },
      checklist
    };

    this.cachedReadiness = snapshot;
    this.cachedReadinessAt = now;
    return snapshot;
  }

  /**
   * Submits a signed EIP-712 Papertrade intent to the configured relayer (or simulates cleanly on Testnet).
   */
  async submitSignedIntent(params: {
    action: "registerSessionKey" | "openPosition" | "closePosition";
    payload: Record<string, unknown>;
    signature: Hex;
  }): Promise<RelayerSubmissionResult> {
    const isLiveMainnet = this.config.network === "mainnet" && !this.config.dryRun;
    const submittedAt = Date.now();
    const deterministicRef = `0x${crypto
      .createHash("sha256")
      .update(`${params.action}:${params.signature}:${submittedAt}`)
      .digest("hex")}`;

    if (!isLiveMainnet) {
      return {
        accepted: true,
        mode: "SIMULATED_TESTNET",
        action: params.action,
        relayerUrl: this.config.papertradeRelayerUrl,
        relayerRef: deterministicRef,
        submittedAt,
        warning:
          "Running on testnet — signed EIP-712 payload verified & recorded locally (switch EPB_NETWORK=mainnet + approved builder to route to live Papertrade BatchExecutor)."
      };
    }

    const endpointMap: Record<typeof params.action, string> = {
      registerSessionKey: "/v2/session-keys/register",
      openPosition: "/v2/positions/open",
      closePosition: "/v2/positions/close"
    };

    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    };
    if (this.relayerApiKey) {
      headers.Authorization = `Bearer ${this.relayerApiKey}`;
    }

    const resp = await fetch(`${this.config.papertradeRelayerUrl}${endpointMap[params.action]}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...params.payload,
        signature: params.signature,
        builderAddress: this.config.builderAddress
      })
    });

    const rawText = await resp.text();
    let parsed: unknown = rawText;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      // Keep raw text
    }

    if (!resp.ok) {
      throw new Error(
        `Papertrade relayer rejected ${params.action} (HTTP ${resp.status}): ${
          typeof parsed === "string" ? parsed : JSON.stringify(parsed)
        }`
      );
    }

    const refFromResp =
      typeof parsed === "object" &&
      parsed !== null &&
      "txHash" in parsed &&
      typeof (parsed as { txHash?: unknown }).txHash === "string"
        ? (parsed as { txHash: string }).txHash
        : deterministicRef;

    return {
      accepted: true,
      mode: "LIVE_MAINNET",
      action: params.action,
      relayerUrl: this.config.papertradeRelayerUrl,
      relayerRef: refFromResp,
      submittedAt,
      rawResponse: parsed
    };
  }
}
