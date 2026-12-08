import {
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  formatUnits,
  http,
  parseUnits,
  type Address,
  type Hex
} from "viem";
import {
  CHAINS,
  CONDITIONAL_ORDER_REGISTRY_ABI,
  ELYSIUM_FAST_BRIDGE_ABI,
  ELYSIUM_MAINNET_CONTRACTS,
  PAPERTRADE_DEPOSIT_PROXY_FACTORY_ABI,
  PAPERTRADE_MAINNET_CONTRACTS,
  type MarketSymbol,
  type NetworkMode
} from "@epb/sdk";

export interface DeployedElysiumAddresses {
  usdc: Address | null;
  fastBridge: Address | null;
  orderRegistry: Address | null;
  builderTracker: Address | null;
}

const ZERO = "0x0000000000000000000000000000000000000000";

function parseAddr(val: string | undefined): Address | null {
  if (!val || val.toLowerCase() === ZERO || !val.startsWith("0x") || val.length !== 42) {
    return null;
  }
  return val as Address;
}

export function getDeployedElysiumAddresses(
  network: NetworkMode = "mainnet"
): DeployedElysiumAddresses {
  if (network === "mainnet") {
    return {
      // Strictly Mainnet-only env vars falling back to live deployed Elysium Mainnet (99901) contracts
      usdc:
        parseAddr(import.meta.env.VITE_ELYSIUM_MAINNET_USDC_ADDRESS) ??
        (ELYSIUM_MAINNET_CONTRACTS.usdc as Address),
      fastBridge:
        parseAddr(import.meta.env.VITE_ELYSIUM_MAINNET_FAST_BRIDGE_ADDRESS) ??
        (ELYSIUM_MAINNET_CONTRACTS.fastBridge as Address),
      orderRegistry:
        parseAddr(import.meta.env.VITE_ELYSIUM_MAINNET_CONDITIONAL_ORDER_REGISTRY_ADDRESS) ??
        (ELYSIUM_MAINNET_CONTRACTS.conditionalOrderRegistry as Address),
      builderTracker:
        parseAddr(import.meta.env.VITE_ELYSIUM_MAINNET_BUILDER_FEE_TRACKER_ADDRESS) ??
        (ELYSIUM_MAINNET_CONTRACTS.builderFeeTracker as Address)
    };
  }
  return {
    usdc: parseAddr(import.meta.env.VITE_ELYSIUM_USDC_ADDRESS),
    fastBridge: parseAddr(import.meta.env.VITE_ELYSIUM_FAST_BRIDGE_ADDRESS),
    orderRegistry: parseAddr(import.meta.env.VITE_ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS),
    builderTracker: parseAddr(import.meta.env.VITE_ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS)
  };
}

const ERC20_USDC_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }]
  },
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" }
    ],
    outputs: []
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" }
    ],
    outputs: [{ name: "", type: "bool" }]
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" }
    ],
    outputs: [{ name: "", type: "bool" }]
  }
] as const;
const MOCK_USDC_ABI = ERC20_USDC_ABI;

export function getTargetElysiumChain(network: NetworkMode) {
  return network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;
}

/**
 * Strictly ensures the browser wallet (Rabby / MetaMask) is switched to Elysium (99801 / 99901)
 * BEFORE any transaction is ever proposed. Hard-throws if still on Ethereum or any other chain.
 */
export async function ensureElysiumChain(network: NetworkMode): Promise<number> {
  if (!window.ethereum) {
    throw new Error("No browser wallet detected");
  }
  const target = getTargetElysiumChain(network);
  const currentHex = (await window.ethereum.request({ method: "eth_chainId" })) as string;
  if (parseInt(currentHex, 16) === target.id) {
    return target.id;
  }

  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: target.hexId }]
    });
  } catch {
    await window.ethereum.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: target.hexId,
          chainName: target.name,
          nativeCurrency: target.nativeCurrency,
          rpcUrls: [target.rpcUrl],
          blockExplorerUrls: [target.explorerUrl]
        }
      ]
    });
    // Explicitly switch again after adding (required by Rabby & some EIP-1193 wallets)
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: target.hexId }]
      });
    } catch {
      // Fall through to strict verification check below
    }
  }

  const verifiedHex = (await window.ethereum.request({ method: "eth_chainId" })) as string;
  const verifiedId = parseInt(verifiedHex, 16);
  if (verifiedId !== target.id) {
    throw new Error(
      `Wallet is still connected to chainId ${verifiedId} instead of ${target.name} (${target.id}). Please switch to ${target.name} (Chain ID: ${target.id}, RPC: ${target.rpcUrl}) in your wallet first.`
    );
  }
  return verifiedId;
}

async function sendEip1193Tx(
  from: Address,
  to: Address,
  data: Hex,
  network: NetworkMode
): Promise<Hex> {
  await ensureElysiumChain(network);
  const target = getTargetElysiumChain(network);
  const hash = (await window.ethereum!.request({
    method: "eth_sendTransaction",
    params: [{ from, to, data, chainId: target.hexId }]
  })) as Hex;
  return hash;
}

export async function readOnChainUsdcBalance(
  user: Address,
  usdcAddress: Address,
  network: NetworkMode
): Promise<number> {
  const target = getTargetElysiumChain(network);
  const client = createPublicClient({ transport: http(target.rpcUrl) });
  const bal = await client.readContract({
    address: usdcAddress,
    abi: MOCK_USDC_ABI,
    functionName: "balanceOf",
    args: [user]
  });
  return Number(formatUnits(bal, 6));
}

export async function mintTestnetUsdcOnChain(
  user: Address,
  usdcAddress: Address,
  network: NetworkMode,
  amountUsdc = 1000
): Promise<Hex> {
  const data = encodeFunctionData({
    abi: MOCK_USDC_ABI,
    functionName: "mint",
    args: [user, parseUnits(String(amountUsdc), 6)]
  });
  return sendEip1193Tx(user, usdcAddress, data, network);
}

export async function executeFastBridgeOnChain(params: {
  user: Address;
  usdcAddress: Address;
  bridgeAddress: Address;
  depositProxy: Address;
  grossUsdc: number;
  maxFeeBps: number;
  network: NetworkMode;
  deadlineSec?: number;
}): Promise<{ approveTx: Hex; bridgeTx: Hex }> {
  const grossUnits = parseUnits(params.grossUsdc.toFixed(6), 6);
  const approveData = encodeFunctionData({
    abi: MOCK_USDC_ABI,
    functionName: "approve",
    args: [params.bridgeAddress, grossUnits]
  });
  const approveTx = await sendEip1193Tx(
    params.user,
    params.usdcAddress,
    approveData,
    params.network
  );

  const deadline = BigInt(Math.floor(Date.now() / 1000) + (params.deadlineSec ?? 600));
  const bridgeData = encodeFunctionData({
    abi: ELYSIUM_FAST_BRIDGE_ABI,
    functionName: "requestBridgeToPapertrade",
    args: [grossUnits, params.depositProxy, params.maxFeeBps, deadline]
  });
  const bridgeTx = await sendEip1193Tx(
    params.user,
    params.bridgeAddress,
    bridgeData,
    params.network
  );

  return { approveTx, bridgeTx };
}

function marketToId(market: MarketSymbol): number {
  return market === "BTC" ? 0 : 1;
}

function priceToE8(price: number): bigint {
  return BigInt(Math.max(1, Math.round(price * 1e8)));
}

/**
 * Registers an atomic Take-Profit + Stop-Loss bracket on Elysium's live `ConditionalOrderRegistry`.
 */
export async function createBracketOrderOnChain(params: {
  user: Address;
  registryAddress: Address;
  market: MarketSymbol;
  isLong: boolean;
  positionNumericId: number;
  tpPrice: number;
  slPrice: number;
  bustPrice: number;
  network: NetworkMode;
  expirySeconds?: number;
}): Promise<{ txHash: Hex; tpOrderId?: string; slOrderId?: string }> {
  const expiry = BigInt(Math.floor(Date.now() / 1000) + (params.expirySeconds ?? 7 * 24 * 3600));
  const data = encodeFunctionData({
    abi: CONDITIONAL_ORDER_REGISTRY_ABI,
    functionName: "createBracketOrder",
    args: [
      marketToId(params.market),
      params.isLong,
      BigInt(params.positionNumericId),
      priceToE8(params.tpPrice),
      priceToE8(params.slPrice),
      priceToE8(params.bustPrice),
      expiry
    ]
  });

  const txHash = await sendEip1193Tx(params.user, params.registryAddress, data, params.network);

  // Wait for 100ms Elysium block receipt and parse emitted OrderCreated IDs
  const target = getTargetElysiumChain(params.network);
  const publicClient = createPublicClient({ transport: http(target.rpcUrl) });
  let tpOrderId: string | undefined;
  let slOrderId: string | undefined;

  try {
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 25_000 });
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== params.registryAddress.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({
          abi: CONDITIONAL_ORDER_REGISTRY_ABI,
          data: log.data,
          topics: log.topics
        });
        if (decoded.eventName === "OrderCreated") {
          const orderType = Number(decoded.args.orderType);
          const idStr = decoded.args.orderId.toString();
          if (orderType === 0) tpOrderId = idStr;
          if (orderType === 1) slOrderId = idStr;
        }
      } catch {
        // Ignore non-matching logs
      }
    }
  } catch {
    // Receipt parse timeout should not fail the submitted transaction
  }

  return { txHash, tpOrderId, slOrderId };
}

/**
 * Cancels one or more active conditional orders on Elysium's `ConditionalOrderRegistry`.
 */
export async function cancelOrdersOnChain(params: {
  user: Address;
  registryAddress: Address;
  orderIds: string[];
  network: NetworkMode;
}): Promise<Hex | null> {
  const ids = params.orderIds.filter((x) => /^\d+$/.test(x)).map((x) => BigInt(x));
  if (ids.length === 0) return null;

  const data =
    ids.length === 1
      ? encodeFunctionData({
          abi: CONDITIONAL_ORDER_REGISTRY_ABI,
          functionName: "cancelOrder",
          args: [ids[0]]
        })
      : encodeFunctionData({
          abi: CONDITIONAL_ORDER_REGISTRY_ABI,
          functionName: "batchCancelOrders",
          args: [ids]
        });

  return sendEip1193Tx(params.user, params.registryAddress, data, params.network);
}

/**
 * Resolves the user's real deterministic Papertrade Deposit Proxy address directly from
 * `DepositProxyFactory.computeProxyAddress(user)` on HyperEVM Mainnet (Chain 999).
 */
export async function readPapertradeDepositProxy(user: Address): Promise<Address> {
  const client = createPublicClient({ transport: http(CHAINS.hyperEvmMainnet.rpcUrl) });
  const proxy = (await client.readContract({
    address: PAPERTRADE_MAINNET_CONTRACTS.depositProxyFactory as Address,
    abi: PAPERTRADE_DEPOSIT_PROXY_FACTORY_ABI,
    functionName: "computeProxyAddress",
    args: [user]
  })) as Address;
  return proxy;
}

/**
 * Reads the user's live native USDC (6 decimals) balance on HyperEVM Mainnet (Chain 999).
 */
export async function readHyperEvmUsdcBalance(user: Address): Promise<number> {
  const client = createPublicClient({ transport: http(CHAINS.hyperEvmMainnet.rpcUrl) });
  const raw = (await client.readContract({
    address: PAPERTRADE_MAINNET_CONTRACTS.usdc as Address,
    abi: ERC20_USDC_ABI,
    functionName: "balanceOf",
    args: [user]
  })) as bigint;
  return Number(formatUnits(raw, 6));
}

/**
 * Strictly ensures the browser wallet is switched to HyperEVM Mainnet (Chain 999) before
 * executing any direct Mainnet Papertrade USDC deposit.
 */
export async function ensureHyperEvmMainnetChain(): Promise<number> {
  if (!window.ethereum) {
    throw new Error("No browser wallet detected");
  }
  const target = CHAINS.hyperEvmMainnet;
  const currentHex = (await window.ethereum.request({ method: "eth_chainId" })) as string;
  if (parseInt(currentHex, 16) === target.id) {
    return target.id;
  }

  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: target.hexId }]
    });
  } catch {
    await window.ethereum.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: target.hexId,
          chainName: target.name,
          nativeCurrency: target.nativeCurrency,
          rpcUrls: [target.rpcUrl],
          blockExplorerUrls: [target.explorerUrl]
        }
      ]
    });
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: target.hexId }]
      });
    } catch {
      // Verified strictly below
    }
  }

  const verifyHex = (await window.ethereum.request({ method: "eth_chainId" })) as string;
  const activeId = parseInt(verifyHex, 16);
  if (activeId !== target.id) {
    throw new Error(
      `Wallet must be on ${target.name} (Chain ${target.id}) before signing. Current chain: ${activeId}.`
    );
  }
  return activeId;
}

/**
 * Executes a real non-custodial Mainnet USDC transfer on HyperEVM (Chain 999) directly
 * to the user's verified Papertrade DepositProxyFactory address.
 */
export async function depositUsdcDirectOnHyperEvm(params: {
  user: Address;
  depositProxy: Address;
  grossUsdc: number;
}): Promise<Hex> {
  if (!window.ethereum) {
    throw new Error("No browser wallet detected");
  }
  await ensureHyperEvmMainnetChain();
  const units = parseUnits(params.grossUsdc.toFixed(6), 6);
  const transferData = encodeFunctionData({
    abi: ERC20_USDC_ABI,
    functionName: "transfer",
    args: [params.depositProxy, units]
  });

  const txHash = (await window.ethereum.request({
    method: "eth_sendTransaction",
    params: [
      {
        from: params.user,
        to: PAPERTRADE_MAINNET_CONTRACTS.usdc,
        data: transferData
      }
    ]
  })) as Hex;

  const client = createPublicClient({ transport: http(CHAINS.hyperEvmMainnet.rpcUrl) });
  await client.waitForTransactionReceipt({ hash: txHash, timeout: 45_000 });
  return txHash;
}
