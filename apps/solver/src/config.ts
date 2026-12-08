import { CHAINS, HYPERLIQUID_ENDPOINTS, type NetworkMode } from "@epb/sdk";

export interface SolverConfig {
  network: NetworkMode;
  port: number;
  elysiumRpcUrl: string;
  hyperEvmRpcUrl: string;
  hyperliquidApiUrl: string;
  papertradeRelayerUrl: string;
  builderAddress: string;
  elysiumFastBridgeAddress?: `0x${string}`;
  conditionalOrderRegistryAddress?: `0x${string}`;
  elysiumUsdcAddress?: `0x${string}`;
  builderFeeTrackerAddress?: `0x${string}`;
  solverPrivateKey?: `0x${string}`;
  solverFeeBps: number;
  minBridgeUsdc: number;
  maxOrderUsdc: number;
  dryRun: boolean;
  watcherPollMs: number;
  allowedOrigins: string[];
  apiAuthToken?: string;
  minFillDeadlineBufferSecs: number;
}

const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

function parseAddress(val: string | undefined): `0x${string}` | undefined {
  if (!val || !val.startsWith("0x") || val.length !== 42 || val.toLowerCase() === ZERO_ADDR) {
    return undefined;
  }
  return val as `0x${string}`;
}

function parsePrivateKey(val: string | undefined): `0x${string}` | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  const prefixed = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (prefixed.length !== 66) return undefined;
  return prefixed as `0x${string}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SolverConfig {
  const network: NetworkMode = env.EPB_NETWORK === "mainnet" ? "mainnet" : "testnet";
  const elysiumChain = network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;
  const hyperEvmChain = network === "mainnet" ? CHAINS.hyperEvmMainnet : CHAINS.hyperEvmTestnet;
  // Always default market price oracle to Hyperliquid Mainnet so solver/keeper ticks
  // stay 1:1 with app.hyperliquid.xyz (still overridable via HYPERLIQUID_API_URL).
  const hl = HYPERLIQUID_ENDPOINTS.mainnet;

  const solverPrivateKey =
    parsePrivateKey(env.SOLVER_PRIVATE_KEY) ??
    parsePrivateKey(env.ATTESTOR_PRIVATE_KEY) ??
    parsePrivateKey(env.KEEPER_PRIVATE_KEY) ??
    parsePrivateKey(env.DEPLOYER_PRIVATE_KEY);

  const allowedOrigins = (
    env.ALLOWED_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173"
  )
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  return {
    network,
    port: Number(env.SOLVER_PORT ?? 8787),
    elysiumRpcUrl: env.ELYSIUM_RPC_URL || elysiumChain.rpcUrl,
    hyperEvmRpcUrl: env.HYPEREVM_RPC_URL || hyperEvmChain.rpcUrl,
    hyperliquidApiUrl: env.HYPERLIQUID_API_URL || hl.info.replace(/\/info$/, ""),
    papertradeRelayerUrl: env.PAPERTRADE_RELAYER_URL || "https://api.papertrade.xyz",
    builderAddress: env.PAPERTRADE_BUILDER_ADDRESS || "0x000000000000000000000000000000000000b01d",
    elysiumFastBridgeAddress: parseAddress(env.ELYSIUM_FAST_BRIDGE_ADDRESS),
    conditionalOrderRegistryAddress: parseAddress(env.ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS),
    elysiumUsdcAddress: parseAddress(env.ELYSIUM_USDC_ADDRESS),
    builderFeeTrackerAddress: parseAddress(env.ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS),
    solverPrivateKey,
    solverFeeBps: Number(env.SOLVER_FEE_BPS ?? 15),
    minBridgeUsdc: Number(env.SOLVER_MIN_USDC ?? 10),
    maxOrderUsdc: Number(env.SOLVER_MAX_ORDER_USDC ?? 25_000),
    dryRun: env.SOLVER_DRY_RUN !== "false",
    watcherPollMs: Number(env.SOLVER_WATCHER_POLL_MS ?? 1500),
    allowedOrigins,
    apiAuthToken: env.SOLVER_API_AUTH_TOKEN?.trim() || undefined,
    minFillDeadlineBufferSecs: Number(env.SOLVER_MIN_DEADLINE_BUFFER_SECS ?? 120)
  };
}
