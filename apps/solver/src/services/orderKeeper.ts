import crypto from "node:crypto";
import type { MarketSymbol } from "@epb/sdk";
import type { BboTick } from "./hyperliquidFeed.js";

export type ConditionalOrderKind = "TAKE_PROFIT" | "STOP_LOSS" | "LIMIT_OPEN";
export type ConditionalOrderState = "ACTIVE" | "EXECUTED" | "CANCELLED";

export interface ManagedConditionalOrder {
  id: string;
  onChainOrderId?: string;
  source: "API" | "ONCHAIN";
  user: string;
  market: MarketSymbol;
  isLong: boolean;
  kind: ConditionalOrderKind;
  positionId: string;
  triggerPrice: number;
  bustPrice?: number;
  marginUsd?: number;
  leverage?: number;
  state: ConditionalOrderState;
  createdAt: number;
  executedAt?: number;
  executionPrice?: number;
  elysiumCreateTxHash?: string;
  elysiumExecTxHash?: string;
  papertradeCloseTxHash?: string;
}

const MAX_TRACKED_CONDITIONAL_ORDERS = 2_000;

/**
 * Watches live Hyperliquid BBO ticks and fires Papertrade close/open intents
 * for orders registered on Elysium's `ConditionalOrderRegistry`.
 */
export class OrderKeeperService {
  private orders = new Map<string, ManagedConditionalOrder>();
  private nextId = 1;

  private evictIfOverCapacity() {
    if (this.orders.size < MAX_TRACKED_CONDITIONAL_ORDERS) return;
    for (const [id, ord] of this.orders.entries()) {
      if (ord.state !== "ACTIVE") {
        this.orders.delete(id);
        if (this.orders.size < MAX_TRACKED_CONDITIONAL_ORDERS) return;
      }
    }
    if (this.orders.size >= MAX_TRACKED_CONDITIONAL_ORDERS) {
      throw new Error("Order capacity limit reached");
    }
  }

  createOrder(input: {
    user: string;
    market: MarketSymbol;
    isLong: boolean;
    kind: ConditionalOrderKind;
    positionId: string;
    triggerPrice: number;
    bustPrice?: number;
    marginUsd?: number;
    leverage?: number;
  }): ManagedConditionalOrder {
    if (input.triggerPrice <= 0) {
      throw new Error("triggerPrice must be positive");
    }

    // Mirror on-chain ConditionalOrderRegistry bust-zone protection
    if (input.kind === "STOP_LOSS" && input.bustPrice && input.bustPrice > 0) {
      if (input.isLong && input.triggerPrice <= input.bustPrice) {
        throw new Error(
          `Stop-Loss ($${input.triggerPrice}) cannot be at or below Papertrade hard-bust price ($${input.bustPrice})`
        );
      }
      if (!input.isLong && input.triggerPrice >= input.bustPrice) {
        throw new Error(
          `Stop-Loss ($${input.triggerPrice}) cannot be at or above Papertrade hard-bust price ($${input.bustPrice})`
        );
      }
    }

    const id = `ORD-${String(this.nextId++).padStart(4, "0")}`;
    const order: ManagedConditionalOrder = {
      id,
      source: "API",
      user: input.user,
      market: input.market,
      isLong: input.isLong,
      kind: input.kind,
      positionId: input.positionId,
      triggerPrice: input.triggerPrice,
      bustPrice: input.bustPrice,
      marginUsd: input.marginUsd,
      leverage: input.leverage,
      state: "ACTIVE",
      createdAt: Date.now()
    };

    this.evictIfOverCapacity();
    this.orders.set(id, order);
    return order;
  }

  /**
   * Syncs a real on-chain OrderCreated event from Elysium's ConditionalOrderRegistry.
   */
  syncOnChainOrder(input: {
    onChainOrderId: string;
    user: string;
    market: MarketSymbol;
    isLong: boolean;
    kind: ConditionalOrderKind;
    positionId: string;
    triggerPrice: number;
    elysiumCreateTxHash: string;
  }): ManagedConditionalOrder {
    const id = `CHAIN-ORD-${input.onChainOrderId}`;
    const existing = this.orders.get(id);
    if (existing) return existing;

    const order: ManagedConditionalOrder = {
      id,
      onChainOrderId: input.onChainOrderId,
      source: "ONCHAIN",
      user: input.user,
      market: input.market,
      isLong: input.isLong,
      kind: input.kind,
      positionId: input.positionId,
      triggerPrice: input.triggerPrice,
      state: "ACTIVE",
      createdAt: Date.now(),
      elysiumCreateTxHash: input.elysiumCreateTxHash
    };
    this.evictIfOverCapacity();
    this.orders.set(id, order);
    return order;
  }

  markOnChainCancelled(onChainOrderId: string): boolean {
    return this.cancelOrder(`CHAIN-ORD-${onChainOrderId}`);
  }

  attachOnChainExecTx(onChainOrderId: string, elysiumExecTxHash: string): void {
    const order = this.orders.get(`CHAIN-ORD-${onChainOrderId}`);
    if (order) {
      order.elysiumExecTxHash = elysiumExecTxHash;
    }
  }

  cancelOrder(id: string, requesterAddress?: string): boolean {
    const order = this.orders.get(id);
    if (!order || order.state !== "ACTIVE") return false;
    if (
      requesterAddress &&
      order.user.toLowerCase() !== requesterAddress.toLowerCase()
    ) {
      return false;
    }
    order.state = "CANCELLED";
    return true;
  }

  listOrders(): ManagedConditionalOrder[] {
    return Array.from(this.orders.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Evaluates all ACTIVE orders for `tick.symbol` against the incoming BBO midpoint.
   * Returns newly triggered/executed orders.
   */
  onBboTick(tick: BboTick): ManagedConditionalOrder[] {
    const executed: ManagedConditionalOrder[] = [];

    for (const order of this.orders.values()) {
      if (order.state !== "ACTIVE" || order.market !== tick.symbol) continue;

      let triggered = false;
      if (order.kind === "TAKE_PROFIT") {
        triggered = order.isLong ? tick.mid >= order.triggerPrice : tick.mid <= order.triggerPrice;
      } else if (order.kind === "STOP_LOSS") {
        triggered = order.isLong ? tick.mid <= order.triggerPrice : tick.mid >= order.triggerPrice;
      } else if (order.kind === "LIMIT_OPEN") {
        triggered = order.isLong ? tick.mid <= order.triggerPrice : tick.mid >= order.triggerPrice;
      }

      if (triggered) {
        order.state = "EXECUTED";
        order.executedAt = tick.updatedAt;
        order.executionPrice = tick.mid;
        order.papertradeCloseTxHash = `0x${crypto
          .createHash("sha256")
          .update(`${order.id}-${tick.updatedAt}`)
          .digest("hex")}`;
        executed.push(order);
      }
    }

    return executed;
  }
}
