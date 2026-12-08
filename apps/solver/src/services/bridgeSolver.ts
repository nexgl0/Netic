import crypto from "node:crypto";
import type { SolverConfig } from "../config.js";

export interface BridgeQuoteRequest {
  grossUsdc: number;
  isFirstDeposit?: boolean;
}

export interface BridgeQuote {
  grossUsdc: number;
  feeBps: number;
  feeUsdc: number;
  papertradeActivationFeeUsdc: number;
  estimatedNetTradingBalanceUsdc: number;
  instantEtaSeconds: number;
  canonicalBridgeEtaHours: string;
  meetsMinimum: boolean;
  reason?: string;
}

export type BridgeOrderState = "PENDING_ESCROW" | "FILLING_HYPERCORE" | "FILLED" | "REFUNDED";

export interface TrackedBridgeOrder {
  orderId: string;
  onChainOrderId?: string;
  source: "API" | "ONCHAIN";
  user: string;
  hyperCoreDepositProxy: string;
  grossUsdc: number;
  feeBps: number;
  netUsdc: number;
  state: BridgeOrderState;
  createdAt: number;
  filledAt?: number;
  elysiumTxHash: string;
  elysiumFillTxHash?: string;
  hyperCoreTxHash?: string;
}

export interface SolverInventory {
  hyperCoreUsdcAvailable: number;
  elysiumUsdcEscrowed: number;
  solverBondUsdc: number;
  totalFilledOrders: number;
  totalFilledVolumeUsdc: number;
  avgFillLatencyMs: number;
}

const MAX_TRACKED_BRIDGE_ORDERS = 2_000;

/**
 * Handles quoting, validation, and instant HyperCore fulfillment for ElysiumFastBridge intents.
 */
export class BridgeSolverService {
  private orders = new Map<string, TrackedBridgeOrder>();
  private hyperCoreLiquidityUsdc = 125_000;
  private elysiumUsdcHeld = 42_500;
  private solverBondUsdc = 25_000;
  private totalFilledVolumeUsdc = 482_150;
  private totalFilledOrders = 138;
  private nextSeq = 1;

  constructor(private readonly config: SolverConfig) {}

  private evictIfOverCapacity() {
    if (this.orders.size < MAX_TRACKED_BRIDGE_ORDERS) return;
    for (const [id, ord] of this.orders.entries()) {
      if (ord.state === "FILLED" || ord.state === "REFUNDED") {
        this.orders.delete(id);
        if (this.orders.size < MAX_TRACKED_BRIDGE_ORDERS) return;
      }
    }
    const oldestKey = this.orders.keys().next().value;
    if (oldestKey) this.orders.delete(oldestKey);
  }

  quote(req: BridgeQuoteRequest): BridgeQuote {
    const grossUsdc = Number(req.grossUsdc);
    const feeBps = this.config.solverFeeBps;
    const feeUsdc = Number(((grossUsdc * feeBps) / 10_000).toFixed(4));
    const netToProxy = grossUsdc - feeUsdc;
    const activationFee = req.isFirstDeposit ? 1 : 0;
    const netTradingBalance = Math.max(0, Number((netToProxy - activationFee).toFixed(4)));

    const minRequiredAtProxy = this.config.minBridgeUsdc + activationFee;
    let meetsMinimum = true;
    let reason: string | undefined;

    if (!Number.isFinite(grossUsdc) || grossUsdc <= 0) {
      meetsMinimum = false;
      reason = "Amount must be greater than 0 USDC";
    } else if (netToProxy < minRequiredAtProxy) {
      meetsMinimum = false;
      reason = req.isFirstDeposit
        ? `First Papertrade deposit requires >= ${minRequiredAtProxy} USDC after bridge fee (10 USDC min sweep + 1 USDC account activation).`
        : `Papertrade requires at least ${this.config.minBridgeUsdc} USDC arriving at your CREATE2 deposit proxy after fees.`;
    } else if (grossUsdc > this.config.maxOrderUsdc) {
      meetsMinimum = false;
      reason = `Single instant bridge order capped at $${this.config.maxOrderUsdc.toLocaleString()} USDC.`;
    } else if (netToProxy > this.hyperCoreLiquidityUsdc) {
      meetsMinimum = false;
      reason = `Insufficient instant solver HyperCore inventory ($${this.hyperCoreLiquidityUsdc.toLocaleString()} available).`;
    }

    return {
      grossUsdc,
      feeBps,
      feeUsdc,
      papertradeActivationFeeUsdc: activationFee,
      estimatedNetTradingBalanceUsdc: netTradingBalance,
      instantEtaSeconds: 4,
      canonicalBridgeEtaHours: "24h – 132h (1–5.5d Orbit challenge period)",
      meetsMinimum,
      reason
    };
  }

  submitOrder(params: {
    user: string;
    hyperCoreDepositProxy: string;
    grossUsdc: number;
    isFirstDeposit?: boolean;
    elysiumTxHash?: string;
  }): TrackedBridgeOrder {
    const q = this.quote({ grossUsdc: params.grossUsdc, isFirstDeposit: params.isFirstDeposit });
    if (!q.meetsMinimum) {
      throw new Error(q.reason || "Bridge order failed validation");
    }

    // If the on-chain watcher already indexed this Elysium tx hash, return the live order instead of duplicating
    if (params.elysiumTxHash) {
      const existing = this.findByElysiumTxHash(params.elysiumTxHash);
      if (existing) return existing;
    }

    const orderId = `EPB-${String(this.nextSeq++).padStart(5, "0")}`;
    const order: TrackedBridgeOrder = {
      orderId,
      source: "API",
      user: params.user,
      hyperCoreDepositProxy: params.hyperCoreDepositProxy,
      grossUsdc: params.grossUsdc,
      feeBps: q.feeBps,
      netUsdc: Number((params.grossUsdc - q.feeUsdc).toFixed(4)),
      state: "FILLING_HYPERCORE",
      createdAt: Date.now(),
      elysiumTxHash:
        params.elysiumTxHash || `0x${crypto.createHash("sha256").update(orderId).digest("hex")}`
    };

    this.evictIfOverCapacity();
    this.orders.set(orderId, order);

    // In dry-run mode (or API-only simulated orders without real on-chain tx), simulate 1.2s sweep
    if (this.config.dryRun || !params.elysiumTxHash) {
      setTimeout(() => {
        this.markFilled(
          orderId,
          `0x${crypto.createHash("sha256").update(`hc-${orderId}`).digest("hex")}`
        );
      }, 1200).unref();
    }

    return order;
  }

  /**
   * Registers or updates a real on-chain BridgeRequested event observed on ElysiumFastBridge.
   */
  upsertOnChainOrder(params: {
    onChainOrderId: string;
    user: string;
    hyperCoreDepositProxy: string;
    grossUsdc: number;
    maxFeeBps: number;
    elysiumTxHash: string;
    alreadyFilled?: boolean;
    hyperCoreTxHash?: string;
  }): TrackedBridgeOrder {
    const key = `CHAIN-${params.onChainOrderId}`;
    const byTx = this.findByElysiumTxHash(params.elysiumTxHash);
    if (byTx && byTx.orderId !== key) {
      // Promote API-submitted placeholder into the authoritative on-chain order
      this.orders.delete(byTx.orderId);
    }

    const existing = this.orders.get(key);
    const feeBps = Math.min(this.config.solverFeeBps, params.maxFeeBps);
    const feeUsdc = Number(((params.grossUsdc * feeBps) / 10_000).toFixed(4));
    const netUsdc = Number((params.grossUsdc - feeUsdc).toFixed(4));

    if (existing) {
      if (params.alreadyFilled && existing.state !== "FILLED") {
        existing.state = "FILLED";
        existing.filledAt = Date.now();
        if (params.hyperCoreTxHash) existing.hyperCoreTxHash = params.hyperCoreTxHash;
      }
      return existing;
    }

    const order: TrackedBridgeOrder = {
      orderId: key,
      onChainOrderId: params.onChainOrderId,
      source: "ONCHAIN",
      user: params.user,
      hyperCoreDepositProxy: params.hyperCoreDepositProxy,
      grossUsdc: params.grossUsdc,
      feeBps,
      netUsdc,
      state: params.alreadyFilled ? "FILLED" : "FILLING_HYPERCORE",
      createdAt: Date.now(),
      filledAt: params.alreadyFilled ? Date.now() : undefined,
      elysiumTxHash: params.elysiumTxHash,
      hyperCoreTxHash: params.hyperCoreTxHash
    };

    this.evictIfOverCapacity();
    this.orders.set(key, order);
    return order;
  }

  markFilled(
    orderId: string,
    hyperCoreTxHash: string,
    elysiumFillTxHash?: string
  ): TrackedBridgeOrder | undefined {
    const order = this.orders.get(orderId);
    if (!order || order.state === "FILLED") return order;
    order.state = "FILLED";
    order.filledAt = Date.now();
    order.hyperCoreTxHash = hyperCoreTxHash;
    if (elysiumFillTxHash) {
      order.elysiumFillTxHash = elysiumFillTxHash;
    }

    this.hyperCoreLiquidityUsdc = Math.max(0, this.hyperCoreLiquidityUsdc - order.netUsdc);
    this.elysiumUsdcHeld += order.grossUsdc;
    this.totalFilledOrders += 1;
    this.totalFilledVolumeUsdc += order.grossUsdc;
    return order;
  }

  findByElysiumTxHash(txHash: string): TrackedBridgeOrder | undefined {
    const target = txHash.toLowerCase();
    for (const order of this.orders.values()) {
      if (order.elysiumTxHash.toLowerCase() === target) return order;
    }
    return undefined;
  }

  listOrders(): TrackedBridgeOrder[] {
    return Array.from(this.orders.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  getInventory(): SolverInventory {
    return {
      hyperCoreUsdcAvailable: Number(this.hyperCoreLiquidityUsdc.toFixed(2)),
      elysiumUsdcEscrowed: Number(this.elysiumUsdcHeld.toFixed(2)),
      solverBondUsdc: this.solverBondUsdc,
      totalFilledOrders: this.totalFilledOrders,
      totalFilledVolumeUsdc: Number(this.totalFilledVolumeUsdc.toFixed(2)),
      avgFillLatencyMs: 3850
    };
  }
}
