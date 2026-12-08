import { loadConfig } from "./config.js";
import { HyperliquidFeed } from "./services/hyperliquidFeed.js";
import { BridgeSolverService } from "./services/bridgeSolver.js";
import { OrderKeeperService } from "./services/orderKeeper.js";
import { RiskMonitorService } from "./services/riskMonitor.js";
import { ElysiumOnChainWatcher } from "./services/elysiumWatcher.js";
import { PapertradeRelayerService } from "./services/papertradeRelayer.js";
import { createSolverServer } from "./api/server.js";

const config = loadConfig();
const feed = new HyperliquidFeed(config.hyperliquidApiUrl, true);
const bridge = new BridgeSolverService(config);
const keeper = new OrderKeeperService();
const risk = new RiskMonitorService();
const watcher = new ElysiumOnChainWatcher(config, bridge, keeper);
const relayer = new PapertradeRelayerService(config);

// Wire Hyperliquid BBO ticks directly into the Elysium Conditional Order Keeper
feed.subscribe((tick) => {
  const triggered = keeper.onBboTick(tick);
  for (const ord of triggered) {
    console.log(
      `[OrderKeeper] Executed ${ord.kind} ${ord.id} (${ord.market} ${ord.isLong ? "LONG" : "SHORT"}) @ $${ord.executionPrice} -> Papertrade tx ${ord.papertradeCloseTxHash}`
    );
    if (ord.onChainOrderId) {
      void watcher.markOrderExecutedOnChain(ord);
    }
  }
});

const server = createSolverServer({ config, feed, bridge, keeper, risk, watcher, relayer });

feed.start(1500);
watcher.start();
server.listen(config.port, () => {
  console.log(
    `[Netic Solver] Running on http://localhost:${config.port} | network=${config.network} | dryRun=${config.dryRun} | autoWrite=${watcher.canWriteOnChain} | builder=${config.builderAddress}`
  );
});
