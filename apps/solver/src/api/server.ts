import http, { type IncomingMessage, type ServerResponse } from "node:http";
import {
  CHAINS,
  PAPERTRADE_MAINNET_CONTRACTS,
  PAPERTRADE_MARKETS,
  computeLiquidationMetrics,
  computePaperMint,
  generateImpactCurveSeries,
  simulatePapertradeClose,
  type MarketSymbol,
  type PayoutCurveMode
} from "@epb/sdk";
import type { Address, Hex } from "viem";
import type { SolverConfig } from "../config.js";
import type { BridgeSolverService } from "../services/bridgeSolver.js";
import type { ElysiumOnChainWatcher } from "../services/elysiumWatcher.js";
import type { HyperliquidFeed } from "../services/hyperliquidFeed.js";
import type { OrderKeeperService } from "../services/orderKeeper.js";
import type { PapertradeRelayerService } from "../services/papertradeRelayer.js";
import type { RiskMonitorService } from "../services/riskMonitor.js";

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(payload);
}

async function readBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

export function createSolverServer(deps: {
  config: SolverConfig;
  feed: HyperliquidFeed;
  bridge: BridgeSolverService;
  keeper: OrderKeeperService;
  risk: RiskMonitorService;
  watcher?: ElysiumOnChainWatcher;
  relayer?: PapertradeRelayerService;
}): http.Server {
  const { config, feed, bridge, keeper, risk, watcher, relayer } = deps;

  return http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    try {
      if (req.method === "GET" && pathname === "/api/health") {
        const elysium = config.network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;
        const hyperEvm =
          config.network === "mainnet" ? CHAINS.hyperEvmMainnet : CHAINS.hyperEvmTestnet;
        return sendJson(res, 200, {
          ok: true,
          service: "elysium-paper-bridge-solver",
          network: config.network,
          dryRun: config.dryRun,
          builderAddress: config.builderAddress,
          chains: { elysium, hyperEvm },
          papertradeMainnetContracts: PAPERTRADE_MAINNET_CONTRACTS,
          watcher: watcher ? watcher.getStatus() : null
        });
      }

      if (req.method === "GET" && pathname === "/api/markets") {
        const ticks = feed.getAllTicks();
        return sendJson(res, 200, {
          markets: PAPERTRADE_MARKETS,
          ticks,
          activeCurve: risk.detectPayoutCurveMode(),
          impactSeries: {
            BTC: {
              standard: generateImpactCurveSeries("BTC", "standard"),
              offHours: generateImpactCurveSeries("BTC", "off-hours")
            },
            ETH: {
              standard: generateImpactCurveSeries("ETH", "standard"),
              offHours: generateImpactCurveSeries("ETH", "off-hours")
            }
          }
        });
      }

      if (req.method === "GET" && pathname === "/api/risk") {
        return sendJson(res, 200, {
          telemetry: risk.getTelemetry(feed.getAllTicks()),
          solverInventory: bridge.getInventory()
        });
      }

      if (req.method === "POST" && pathname === "/api/bridge/quote") {
        const body = await readBody<{ grossUsdc: number; isFirstDeposit?: boolean }>(req);
        return sendJson(res, 200, bridge.quote(body));
      }

      if (req.method === "GET" && pathname === "/api/bridge/orders") {
        const txParam = url.searchParams.get("tx");
        if (txParam) {
          const match = bridge.findByElysiumTxHash(txParam) ?? null;
          return sendJson(res, 200, {
            order: match,
            watcher: watcher ? watcher.getStatus() : null
          });
        }
        return sendJson(res, 200, {
          orders: bridge.listOrders(),
          inventory: bridge.getInventory(),
          watcher: watcher ? watcher.getStatus() : null
        });
      }

      if (req.method === "POST" && pathname === "/api/bridge/orders") {
        const body = await readBody<{
          user: string;
          hyperCoreDepositProxy: string;
          grossUsdc: number;
          isFirstDeposit?: boolean;
          elysiumTxHash?: string;
        }>(req);
        const order = bridge.submitOrder(body);
        return sendJson(res, 201, { order });
      }

      if (req.method === "POST" && pathname === "/api/simulate/close") {
        const body = await readBody<{
          market: MarketSymbol;
          isLong: boolean;
          entryPrice: number;
          exitPrice: number;
          marginUsd: number;
          leverage: number;
          curveMode?: PayoutCurveMode;
          useBuilderCode?: boolean;
          queueEmpty?: boolean;
          currentPaperSupply?: number;
          trackedLpUsd?: number;
          insolventHours?: number;
        }>(req);

        const close = simulatePapertradeClose({
          market: body.market,
          isLong: body.isLong,
          entryPrice: body.entryPrice,
          exitPrice: body.exitPrice,
          marginUsd: body.marginUsd,
          leverage: body.leverage,
          curveMode: body.curveMode ?? risk.detectPayoutCurveMode(),
          useBuilderCode: body.useBuilderCode ?? true,
          queueEmpty: body.queueEmpty ?? true
        });

        const liquidation = computeLiquidationMetrics(
          body.entryPrice,
          body.isLong,
          body.marginUsd,
          body.leverage
        );

        const paperMint =
          !close.isWin && close.paperMintBasisUsd > 0
            ? computePaperMint({
                currentSupply: body.currentPaperSupply ?? 10_000_000,
                lossBasisUsd: close.paperMintBasisUsd,
                trackedLpUsdBefore: body.trackedLpUsd ?? -150_000,
                insolventDurationSeconds: (body.insolventHours ?? 24) * 3600
              })
            : null;

        return sendJson(res, 200, { close, liquidation, paperMint });
      }

      if (req.method === "GET" && pathname === "/api/orders") {
        return sendJson(res, 200, { orders: keeper.listOrders() });
      }

      if (req.method === "POST" && pathname === "/api/orders") {
        const body = await readBody<{
          user: string;
          market: MarketSymbol;
          isLong: boolean;
          kind: "TAKE_PROFIT" | "STOP_LOSS" | "LIMIT_OPEN";
          positionId: string;
          triggerPrice: number;
          bustPrice?: number;
          marginUsd?: number;
          leverage?: number;
        }>(req);
        const order = keeper.createOrder(body);
        return sendJson(res, 201, { order });
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/orders/")) {
        const id = pathname.replace("/api/orders/", "");
        const cancelled = keeper.cancelOrder(id);
        return sendJson(res, cancelled ? 200 : 404, { cancelled, id });
      }

      if (req.method === "GET" && pathname === "/api/mainnet/readiness" && relayer) {
        const force = url.searchParams.get("refresh") === "1";
        const snapshot = await relayer.getMainnetReadiness(force);
        return sendJson(res, 200, snapshot);
      }

      if (req.method === "GET" && pathname.startsWith("/api/papertrade/proxy/") && relayer) {
        const addr = pathname.replace("/api/papertrade/proxy/", "").trim();
        if (!addr.startsWith("0x") || addr.length !== 42) {
          return sendJson(res, 400, { error: "Invalid EVM wallet address" });
        }
        const resolved = await relayer.resolveDepositProxy(addr as Address);
        return sendJson(res, 200, resolved);
      }

      if (req.method === "POST" && pathname.startsWith("/api/papertrade/relay/") && relayer) {
        const routeAction = pathname.replace("/api/papertrade/relay/", "");
        const actionMap: Record<string, "registerSessionKey" | "openPosition" | "closePosition"> = {
          "session-key": "registerSessionKey",
          open: "openPosition",
          close: "closePosition"
        };
        const action = actionMap[routeAction];
        if (!action) {
          return sendJson(res, 404, { error: "Unknown relayer action" });
        }
        const body = await readBody<{ payload?: Record<string, unknown>; signature?: string }>(req);
        if (!body.payload || !body.signature || !body.signature.startsWith("0x")) {
          return sendJson(res, 400, { error: "Missing signed EIP-712 payload or signature" });
        }
        const result = await relayer.submitSignedIntent({
          action,
          payload: body.payload,
          signature: body.signature as Hex
        });
        return sendJson(res, 200, result);
      }

      if (req.method === "GET" && pathname === "/api/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*"
        });
        const sendEvent = (event: string, data: unknown) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        sendEvent("snapshot", {
          ticks: feed.getAllTicks(),
          risk: risk.getTelemetry(feed.getAllTicks())
        });
        const unsub = feed.subscribe((tick) => {
          sendEvent("bbo", tick);
        });
        req.on("close", () => unsub());
        return;
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Internal error";
      return sendJson(res, 400, { error: message });
    }
  });
}
