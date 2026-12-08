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

const MAX_BODY_BYTES = 64 * 1024; // 64 KB hard limit against OOM DoS
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_READS = 180;
const RATE_MAX_WRITES = 45;

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds 64 KB limit");
  }
}

function buildSecurityHeaders(origin: string | undefined, allowedOrigins: string[]) {
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-API-Key,X-User-Address"
  };

  if (origin && (allowedOrigins.includes("*") || allowedOrigins.includes(origin))) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  } else if (allowedOrigins.length > 0 && !origin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigins[0];
  }

  return headers;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  secHeaders: Record<string, string>
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...secHeaders
  });
  res.end(payload);
}

async function readBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

function checkWriteAuthorized(req: IncomingMessage, apiAuthToken?: string): boolean {
  if (!apiAuthToken) return true;
  const headerKey = req.headers["x-api-key"];
  if (typeof headerKey === "string" && headerKey === apiAuthToken) return true;
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader === `Bearer ${apiAuthToken}`) return true;
  return false;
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
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();

  const checkRateLimit = (ip: string, isMutating: boolean): boolean => {
    const now = Date.now();
    const key = `${ip}:${isMutating ? "w" : "r"}`;
    const limit = isMutating ? RATE_MAX_WRITES : RATE_MAX_READS;
    const entry = rateBuckets.get(key);
    if (!entry || now >= entry.resetAt) {
      if (rateBuckets.size > 5_000) rateBuckets.clear();
      rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return true;
    }
    if (entry.count >= limit) return false;
    entry.count += 1;
    return true;
  };

  return http.createServer(async (req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const secHeaders = buildSecurityHeaders(origin, config.allowedOrigins);

    if (req.method === "OPTIONS") {
      res.writeHead(204, secHeaders);
      res.end();
      return;
    }

    const clientIp = req.socket.remoteAddress || "unknown";
    const isMutating = req.method === "POST" || req.method === "DELETE" || req.method === "PUT";
    if (!checkRateLimit(clientIp, isMutating)) {
      return sendJson(res, 429, { error: "Rate limit exceeded" }, secHeaders);
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    // Require API auth token (if configured) on all state-mutating routes
    const isProtectedMutation =
      (req.method === "POST" &&
        (pathname === "/api/bridge/orders" ||
          pathname === "/api/orders" ||
          pathname.startsWith("/api/papertrade/relay/"))) ||
      (req.method === "DELETE" && pathname.startsWith("/api/orders/"));

    if (isProtectedMutation && !checkWriteAuthorized(req, config.apiAuthToken)) {
      return sendJson(res, 401, { error: "Unauthorized: valid API key required" }, secHeaders);
    }

    try {
      if (req.method === "GET" && pathname === "/api/health") {
        const elysium = config.network === "mainnet" ? CHAINS.elysiumMainnet : CHAINS.elysiumTestnet;
        const hyperEvm =
          config.network === "mainnet" ? CHAINS.hyperEvmMainnet : CHAINS.hyperEvmTestnet;
        return sendJson(
          res,
          200,
          {
            ok: true,
            service: "elysium-paper-bridge-solver",
            network: config.network,
            dryRun: config.dryRun,
            builderAddress: config.builderAddress,
            chains: { elysium, hyperEvm },
            papertradeMainnetContracts: PAPERTRADE_MAINNET_CONTRACTS,
            watcher: watcher ? watcher.getStatus() : null
          },
          secHeaders
        );
      }

      if (req.method === "GET" && pathname === "/api/markets") {
        const ticks = feed.getAllTicks();
        return sendJson(
          res,
          200,
          {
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
          },
          secHeaders
        );
      }

      if (req.method === "GET" && pathname === "/api/risk") {
        return sendJson(
          res,
          200,
          {
            telemetry: risk.getTelemetry(feed.getAllTicks()),
            solverInventory: bridge.getInventory()
          },
          secHeaders
        );
      }

      if (req.method === "POST" && pathname === "/api/bridge/quote") {
        const body = await readBody<{ grossUsdc: number; isFirstDeposit?: boolean }>(req);
        return sendJson(res, 200, bridge.quote(body), secHeaders);
      }

      if (req.method === "GET" && pathname === "/api/bridge/orders") {
        const txParam = url.searchParams.get("tx");
        if (txParam) {
          const match = bridge.findByElysiumTxHash(txParam) ?? null;
          return sendJson(
            res,
            200,
            {
              order: match,
              watcher: watcher ? watcher.getStatus() : null
            },
            secHeaders
          );
        }
        return sendJson(
          res,
          200,
          {
            orders: bridge.listOrders(),
            inventory: bridge.getInventory(),
            watcher: watcher ? watcher.getStatus() : null
          },
          secHeaders
        );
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
        return sendJson(res, 201, { order }, secHeaders);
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

        return sendJson(res, 200, { close, liquidation, paperMint }, secHeaders);
      }

      if (req.method === "GET" && pathname === "/api/orders") {
        return sendJson(res, 200, { orders: keeper.listOrders() }, secHeaders);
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
        return sendJson(res, 201, { order }, secHeaders);
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/orders/")) {
        const id = pathname.replace("/api/orders/", "");
        const requesterHeader = req.headers["x-user-address"];
        const requester =
          typeof requesterHeader === "string" && requesterHeader.startsWith("0x")
            ? requesterHeader
            : undefined;
        if (!requester) {
          return sendJson(
            res,
            401,
            { error: "Missing X-User-Address ownership header" },
            secHeaders
          );
        }
        const cancelled = keeper.cancelOrder(id, requester);
        return sendJson(res, cancelled ? 200 : 403, { cancelled, id }, secHeaders);
      }

      if (req.method === "GET" && pathname === "/api/mainnet/readiness" && relayer) {
        const force = url.searchParams.get("refresh") === "1";
        const snapshot = await relayer.getMainnetReadiness(force);
        return sendJson(res, 200, snapshot, secHeaders);
      }

      if (req.method === "GET" && pathname.startsWith("/api/papertrade/proxy/") && relayer) {
        const addr = pathname.replace("/api/papertrade/proxy/", "").trim();
        if (!addr.startsWith("0x") || addr.length !== 42) {
          return sendJson(res, 400, { error: "Invalid EVM wallet address" }, secHeaders);
        }
        const resolved = await relayer.resolveDepositProxy(addr as Address);
        return sendJson(res, 200, resolved, secHeaders);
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
          return sendJson(res, 404, { error: "Unknown relayer action" }, secHeaders);
        }
        const body = await readBody<{ payload?: Record<string, unknown>; signature?: string }>(req);
        if (!body.payload || !body.signature || !body.signature.startsWith("0x")) {
          return sendJson(
            res,
            400,
            { error: "Missing signed EIP-712 payload or signature" },
            secHeaders
          );
        }
        const result = await relayer.submitSignedIntent({
          action,
          payload: body.payload,
          signature: body.signature as Hex
        });
        return sendJson(res, 200, result, secHeaders);
      }

      if (req.method === "GET" && pathname === "/api/stream") {
        res.writeHead(200, {
          ...secHeaders,
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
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

      return sendJson(res, 404, { error: "Not found" }, secHeaders);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        return sendJson(res, 413, { error: err.message }, secHeaders);
      }
      const message = err instanceof Error ? err.message : "Internal error";
      return sendJson(res, 400, { error: message }, secHeaders);
    }
  });
}
