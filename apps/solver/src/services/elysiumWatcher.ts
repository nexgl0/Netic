import {
  CHAINS,
  CONDITIONAL_ORDER_REGISTRY_ABI,
  ELYSIUM_FAST_BRIDGE_ABI,
  type MarketSymbol
} from "@epb/sdk";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatUnits,
  http,
  keccak256,
  toBytes,
  type Address,
  type Hex
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { SolverConfig } from "../config.js";
import type { BridgeSolverService } from "./bridgeSolver.js";
import type {
  ConditionalOrderKind,
  ManagedConditionalOrder,
  OrderKeeperService
} from "./orderKeeper.js";

export interface WatcherStatus {
  enabled: boolean;
  connected: boolean;
  chainId: number;
  rpcUrl: string;
  latestBlock: string | null;
  lastScannedBlock: string | null;
  solverAddress: string | null;
  canWriteOnChain: boolean;
  fastBridgeAddress: string | null;
  orderRegistryAddress: string | null;
  observedBridgeEvents: number;
  autoFilledOnChain: number;
  observedOrderEvents: number;
  autoExecutedOnChain: number;
  lastError: string | null;
}

const MAX_LOG_BLOCK_SPAN = 400n;
const INITIAL_LOOKBACK_BLOCKS = 300n;

function decodeMarketId(marketId: number): MarketSymbol | null {
  if (marketId === 0) return "BTC";
  if (marketId === 1) return "ETH";
  return null;
}

function decodeOrderKind(orderType: number): ConditionalOrderKind | null {
  if (orderType === 0) return "TAKE_PROFIT";
  if (orderType === 1) return "STOP_LOSS";
  if (orderType === 2) return "LIMIT_OPEN";
  return null;
}

/**
 * Live Elysium L2 (99801 / 99901) viem event watcher & settlement executor.
 * - Watches `ElysiumFastBridge.BridgeRequested` and executes `confirmFill(...)` on-chain.
 * - Watches `ConditionalOrderRegistry.OrderCreated` / `OrderCancelled` and syncs into `OrderKeeperService`.
 * - Executes `ConditionalOrderRegistry.markExecuted(...)` on-chain when a tracked order fires.
 */
export class ElysiumOnChainWatcher {
  private readonly chainDef;
  private readonly publicClient;
  private readonly walletClient;
  private readonly solverAccount;

  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private lastScannedBlock: bigint | null = null;
  private latestBlock: bigint | null = null;
  private connected = false;
  private lastError: string | null = null;

  private observedBridgeEvents = 0;
  private autoFilledOnChain = 0;
  private observedOrderEvents = 0;
  private autoExecutedOnChain = 0;

  private fillingOrders = new Set<string>();
  private executingOrders = new Set<string>();

  constructor(
    private readonly config: SolverConfig,
    private readonly bridge: BridgeSolverService,
    private readonly keeper: OrderKeeperService
  ) {
    const chainMeta =
      config.network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;

    this.chainDef = defineChain({
      id: chainMeta.id,
      name: chainMeta.name,
      nativeCurrency: chainMeta.nativeCurrency,
      rpcUrls: { default: { http: [config.elysiumRpcUrl] } }
    });

    this.publicClient = createPublicClient({
      chain: this.chainDef,
      transport: http(config.elysiumRpcUrl, { timeout: 10_000 })
    });

    if (config.solverPrivateKey) {
      this.solverAccount = privateKeyToAccount(config.solverPrivateKey);
      this.walletClient = createWalletClient({
        account: this.solverAccount,
        chain: this.chainDef,
        transport: http(config.elysiumRpcUrl, { timeout: 15_000 })
      });
    } else {
      this.solverAccount = null;
      this.walletClient = null;
    }
  }

  get enabled(): boolean {
    return Boolean(
      this.config.elysiumFastBridgeAddress || this.config.conditionalOrderRegistryAddress
    );
  }

  get canWriteOnChain(): boolean {
    return Boolean(this.walletClient && this.solverAccount && !this.config.dryRun);
  }

  getStatus(): WatcherStatus {
    return {
      enabled: this.enabled,
      connected: this.connected,
      chainId: this.chainDef.id,
      rpcUrl: this.config.elysiumRpcUrl,
      latestBlock: this.latestBlock !== null ? this.latestBlock.toString() : null,
      lastScannedBlock: this.lastScannedBlock !== null ? this.lastScannedBlock.toString() : null,
      solverAddress: this.solverAccount?.address ?? null,
      canWriteOnChain: this.canWriteOnChain,
      fastBridgeAddress: this.config.elysiumFastBridgeAddress ?? null,
      orderRegistryAddress: this.config.conditionalOrderRegistryAddress ?? null,
      observedBridgeEvents: this.observedBridgeEvents,
      autoFilledOnChain: this.autoFilledOnChain,
      observedOrderEvents: this.observedOrderEvents,
      autoExecutedOnChain: this.autoExecutedOnChain,
      lastError: this.lastError
    };
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    console.log(
      `[ElysiumWatcher] Starting on ${this.chainDef.name} (${this.chainDef.id}) | fastBridge=${this.config.elysiumFastBridgeAddress ?? "none"} | orderRegistry=${this.config.conditionalOrderRegistryAddress ?? "none"} | autoWrite=${this.canWriteOnChain}`
    );
    void this.pollOnce();
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.config.watcherPollMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollOnce(): Promise<void> {
    if (!this.enabled || this.polling) return;
    this.polling = true;
    try {
      const head = await this.publicClient.getBlockNumber();
      this.latestBlock = head;
      this.connected = true;
      this.lastError = null;

      if (this.lastScannedBlock === null) {
        this.lastScannedBlock =
          head > INITIAL_LOOKBACK_BLOCKS ? head - INITIAL_LOOKBACK_BLOCKS : 0n;
      }

      if (head <= this.lastScannedBlock) return;

      let cursor = this.lastScannedBlock + 1n;
      while (cursor <= head) {
        const toBlock =
          cursor + MAX_LOG_BLOCK_SPAN - 1n < head ? cursor + MAX_LOG_BLOCK_SPAN - 1n : head;

        if (this.config.elysiumFastBridgeAddress) {
          await this.scanFastBridgeLogs(cursor, toBlock);
        }
        if (this.config.conditionalOrderRegistryAddress) {
          await this.scanOrderRegistryLogs(cursor, toBlock);
        }

        this.lastScannedBlock = toBlock;
        cursor = toBlock + 1n;
      }
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : "Elysium RPC poll failed";
    } finally {
      this.polling = false;
    }
  }

  private async scanFastBridgeLogs(fromBlock: bigint, toBlock: bigint): Promise<void> {
    const bridgeAddr = this.config.elysiumFastBridgeAddress!;
    const logs = await this.publicClient.getContractEvents({
      address: bridgeAddr,
      abi: ELYSIUM_FAST_BRIDGE_ABI,
      eventName: "BridgeRequested",
      fromBlock,
      toBlock
    });

    for (const log of logs) {
      const args = log.args;
      if (
        args.orderId === undefined ||
        !args.user ||
        !args.hyperCoreDepositProxy ||
        args.grossAmount === undefined ||
        args.maxFeeBps === undefined
      ) {
        continue;
      }

      this.observedBridgeEvents += 1;
      const orderIdBig = args.orderId;
      const orderIdStr = orderIdBig.toString();
      const grossUsdc = Number(formatUnits(args.grossAmount, 6));
      const txHash = log.transactionHash;

      // Read authoritative on-chain status (1 = PENDING, 2 = FILLED, 3 = REFUNDED) & deadline
      let statusNum = 1;
      let onChainDeadline = args.deadline ? Number(args.deadline) : 0;
      let existingFillHash: Hex | undefined;
      try {
        const onChainOrder = await this.publicClient.readContract({
          address: bridgeAddr,
          abi: ELYSIUM_FAST_BRIDGE_ABI,
          functionName: "getOrder",
          args: [orderIdBig]
        });
        statusNum = Number(onChainOrder.status);
        onChainDeadline = Number(onChainOrder.deadline);
        if (
          onChainOrder.hyperCoreTxHash &&
          onChainOrder.hyperCoreTxHash !==
            "0x0000000000000000000000000000000000000000000000000000000000000000"
        ) {
          existingFillHash = onChainOrder.hyperCoreTxHash;
        }
      } catch {
        // Proceed with event data
      }

      const tracked = this.bridge.upsertOnChainOrder({
        onChainOrderId: orderIdStr,
        user: args.user,
        hyperCoreDepositProxy: args.hyperCoreDepositProxy,
        grossUsdc,
        maxFeeBps: Number(args.maxFeeBps),
        elysiumTxHash: txHash,
        alreadyFilled: statusNum === 2,
        hyperCoreTxHash: existingFillHash
      });

      console.log(
        `[ElysiumWatcher] BridgeRequested #${orderIdStr} | user=${args.user} | gross=${grossUsdc} USDC | status=${statusNum} | tx=${txHash}`
      );

      // SEC-03: Enforce deadline safety buffer so solver never races permissionless refundExpired()
      const nowSec = Math.floor(Date.now() / 1000);
      const hasDeadlineBuffer =
        onChainDeadline === 0 ||
        onChainDeadline >= nowSec + this.config.minFillDeadlineBufferSecs;

      if (!hasDeadlineBuffer) {
        console.warn(
          `[ElysiumWatcher] Skipping confirmFill #${orderIdStr}: deadline too close (< ${this.config.minFillDeadlineBufferSecs}s safety buffer)`
        );
      } else if (statusNum === 1 && this.canWriteOnChain) {
        void this.autoConfirmFill(
          bridgeAddr,
          orderIdBig,
          tracked.orderId,
          Math.min(this.config.solverFeeBps, Number(args.maxFeeBps)),
          txHash
        );
      }
    }
  }

  private async autoConfirmFill(
    bridgeAddr: Address,
    orderIdBig: bigint,
    trackedOrderId: string,
    actualFeeBps: number,
    requestTxHash: Hex
  ): Promise<void> {
    const key = orderIdBig.toString();
    if (this.fillingOrders.has(key) || !this.walletClient || !this.solverAccount) return;
    this.fillingOrders.add(key);

    try {
      // SEC-02: Hard-block synthetic hyperCoreTxHash on Mainnet so escrow can never settle without verified HyperCore delivery
      if (this.config.network === "mainnet") {
        throw new Error(
          "SEC-02 GUARD: Refusing synthetic hyperCoreTxHash on Mainnet — live HyperCore spot transfer receipt verification required."
        );
      }

      const hyperCoreTxHash = keccak256(
        toBytes(`netic-hc-fill:${this.chainDef.id}:${key}:${requestTxHash}`)
      );

      const fillTxHash = await this.walletClient.writeContract({
        address: bridgeAddr,
        abi: ELYSIUM_FAST_BRIDGE_ABI,
        functionName: "confirmFill",
        args: [orderIdBig, this.solverAccount.address, actualFeeBps, hyperCoreTxHash]
      });

      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: fillTxHash });
      if (receipt.status === "success") {
        this.autoFilledOnChain += 1;
        this.bridge.markFilled(trackedOrderId, hyperCoreTxHash, fillTxHash);
        console.log(
          `[ElysiumWatcher] confirmFill SUCCESS for #${key} | fillTx=${fillTxHash} | hyperCoreRef=${hyperCoreTxHash.slice(0, 12)}…`
        );
      } else {
        console.error(`[ElysiumWatcher] confirmFill REVERTED for #${key} | tx=${fillTxHash}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `confirmFill #${key}: ${msg}`;
      console.error(`[ElysiumWatcher] confirmFill failed for #${key}: ${msg}`);
    } finally {
      this.fillingOrders.delete(key);
    }
  }

  private async scanOrderRegistryLogs(fromBlock: bigint, toBlock: bigint): Promise<void> {
    const registryAddr = this.config.conditionalOrderRegistryAddress!;

    const createdLogs = await this.publicClient.getContractEvents({
      address: registryAddr,
      abi: CONDITIONAL_ORDER_REGISTRY_ABI,
      eventName: "OrderCreated",
      fromBlock,
      toBlock
    });

    for (const log of createdLogs) {
      const args = log.args;
      if (
        args.orderId === undefined ||
        !args.user ||
        args.marketId === undefined ||
        args.orderType === undefined ||
        args.isLong === undefined ||
        args.positionId === undefined ||
        args.triggerPriceE8 === undefined
      ) {
        continue;
      }

      const market = decodeMarketId(Number(args.marketId));
      const kind = decodeOrderKind(Number(args.orderType));
      if (!market || !kind) continue;

      this.observedOrderEvents += 1;
      const triggerPrice = Number(formatUnits(args.triggerPriceE8, 8));

      this.keeper.syncOnChainOrder({
        onChainOrderId: args.orderId.toString(),
        user: args.user,
        market,
        isLong: args.isLong,
        kind,
        positionId: args.positionId.toString(),
        triggerPrice,
        elysiumCreateTxHash: log.transactionHash
      });

      console.log(
        `[ElysiumWatcher] OrderCreated #${args.orderId.toString()} | ${market} ${args.isLong ? "LONG" : "SHORT"} ${kind} @ $${triggerPrice}`
      );
    }

    const cancelledLogs = await this.publicClient.getContractEvents({
      address: registryAddr,
      abi: CONDITIONAL_ORDER_REGISTRY_ABI,
      eventName: "OrderCancelled",
      fromBlock,
      toBlock
    });

    for (const log of cancelledLogs) {
      if (log.args.orderId !== undefined) {
        this.keeper.markOnChainCancelled(log.args.orderId.toString());
        console.log(`[ElysiumWatcher] OrderCancelled #${log.args.orderId.toString()}`);
      }
    }
  }

  /**
   * Called whenever `OrderKeeperService.onBboTick` triggers an on-chain registered conditional order.
   */
  async markOrderExecutedOnChain(order: ManagedConditionalOrder): Promise<void> {
    if (
      !order.onChainOrderId ||
      !this.config.conditionalOrderRegistryAddress ||
      !this.canWriteOnChain ||
      !this.walletClient ||
      !order.executionPrice ||
      !order.papertradeCloseTxHash
    ) {
      return;
    }

    const key = order.onChainOrderId;
    if (this.executingOrders.has(key)) return;
    this.executingOrders.add(key);

    try {
      const execPriceE8 = BigInt(Math.round(order.executionPrice * 1e8));
      const execTxHash = await this.walletClient.writeContract({
        address: this.config.conditionalOrderRegistryAddress,
        abi: CONDITIONAL_ORDER_REGISTRY_ABI,
        functionName: "markExecuted",
        args: [BigInt(key), execPriceE8, order.papertradeCloseTxHash as Hex]
      });

      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: execTxHash });
      if (receipt.status === "success") {
        this.autoExecutedOnChain += 1;
        this.keeper.attachOnChainExecTx(key, execTxHash);
        console.log(
          `[ElysiumWatcher] markExecuted SUCCESS for #${key} @ $${order.executionPrice} | tx=${execTxHash}`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `markExecuted #${key}: ${msg}`;
      console.error(`[ElysiumWatcher] markExecuted failed for #${key}: ${msg}`);
    } finally {
      this.executingOrders.delete(key);
    }
  }
}
