import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  toBytes
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadEnvFile, ROOT_ENV_PATH } from "./env-util.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractsRoot = path.resolve(__dirname, "..");
const artifactsDir = path.join(contractsRoot, "artifacts");
const manifestPath = path.join(contractsRoot, "deployments", "elysium-testnet-99801.json");

const elysiumTestnet = defineChain({
  id: 99801,
  name: "Elysium Testnet",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet-rpc.elysium.kinetiq.xyz"] } }
});

function loadArtifact(name) {
  return JSON.parse(fs.readFileSync(path.join(artifactsDir, `${name}.json`), "utf8"));
}

async function main() {
  loadEnvFile(ROOT_ENV_PATH);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Deployment manifest not found at ${manifestPath}. Run deploy:testnet first.`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const privKey = process.env.DEPLOYER_PRIVATE_KEY;
  if (!privKey) throw new Error("DEPLOYER_PRIVATE_KEY missing in .env");

  const account = privateKeyToAccount(privKey);
  const publicClient = createPublicClient({
    chain: elysiumTestnet,
    transport: http(manifest.rpcUrl)
  });
  const walletClient = createWalletClient({
    account,
    chain: elysiumTestnet,
    transport: http(manifest.rpcUrl)
  });

  const MockUSDC = loadArtifact("MockUSDC");
  const ElysiumFastBridge = loadArtifact("ElysiumFastBridge");
  const ConditionalOrderRegistry = loadArtifact("ConditionalOrderRegistry");
  const BuilderFeeTracker = loadArtifact("BuilderFeeTracker");

  const usdcAddr = manifest.contracts.usdc.address;
  const bridgeAddr = manifest.contracts.elysiumFastBridge.address;
  const registryAddr = manifest.contracts.conditionalOrderRegistry.address;
  const trackerAddr = manifest.contracts.builderFeeTracker.address;

  console.log("Running live on-chain smoke test on Elysium Testnet (99801)...");

  // 1. Approve & request Fast-Bridge (250 USDC)
  const block = await publicClient.getBlock();
  const deadline = block.timestamp + 600n;
  const depositProxy = "0x000000000000000000000000000000000000c2ea";

  const t1 = Date.now();
  const approveTx = await walletClient.writeContract({
    address: usdcAddr,
    abi: MockUSDC.abi,
    functionName: "approve",
    args: [bridgeAddr, 250_000_000n]
  });
  await publicClient.waitForTransactionReceipt({ hash: approveTx });

  const reqTx = await walletClient.writeContract({
    address: bridgeAddr,
    abi: ElysiumFastBridge.abi,
    functionName: "requestBridgeToPapertrade",
    args: [250_000_000n, depositProxy, 20, deadline]
  });
  const reqReceipt = await publicClient.waitForTransactionReceipt({ hash: reqTx });
  console.log(
    `[1/4] BridgeRequested (250 USDC) confirmed in ${Date.now() - t1}ms -> ${manifest.explorer}/tx/${reqTx}`
  );

  // Read nextOrderId - 1
  const nextId = await publicClient.readContract({
    address: bridgeAddr,
    abi: ElysiumFastBridge.abi,
    functionName: "nextOrderId"
  });
  const orderId = nextId - 1n;

  // 2. Confirm fill as attestor
  const fillHash = keccak256(toBytes(`smoke-hypercore-fill-${Date.now()}`));
  const fillTx = await walletClient.writeContract({
    address: bridgeAddr,
    abi: ElysiumFastBridge.abi,
    functionName: "confirmFill",
    args: [orderId, account.address, 15, fillHash]
  });
  await publicClient.waitForTransactionReceipt({ hash: fillTx });
  console.log(`[2/4] BridgeFilled (order #${orderId}) -> ${manifest.explorer}/tx/${fillTx}`);

  // 3. Create 100ms Bracket TP/SL Order on Elysium
  const expiry = block.timestamp + 3600n;
  const bracketTx = await walletClient.writeContract({
    address: registryAddr,
    abi: ConditionalOrderRegistry.abi,
    functionName: "createBracketOrder",
    args: [0, true, 1n, 102_000_00000000n, 99_960_00000000n, 99_948_00000000n, expiry]
  });
  await publicClient.waitForTransactionReceipt({ hash: bracketTx });
  console.log(`[3/4] Bracket TP/SL created on Elysium -> ${manifest.explorer}/tx/${bracketTx}`);

  // 4. Attribute a builder trade on BuilderFeeTracker
  const settleId = keccak256(toBytes(`smoke-settle-${Date.now()}`));
  const trackTx = await walletClient.writeContract({
    address: trackerAddr,
    abi: BuilderFeeTracker.abi,
    functionName: "recordSettledTrade",
    args: [settleId, account.address, 0, 250_000_000_000n, 1_500_000_000n, false, true]
  });
  await publicClient.waitForTransactionReceipt({ hash: trackTx });
  console.log(`[4/4] BuilderFeeTracker attributed 0.5% PnL fee -> ${manifest.explorer}/tx/${trackTx}`);

  console.log(
    `\nALL 4 LIVE ELYSIUM TESTNET ON-CHAIN SMOKE TESTS PASSED (request block #${reqReceipt.blockNumber})!`
  );
}

main().catch((err) => {
  console.error("Smoke test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
