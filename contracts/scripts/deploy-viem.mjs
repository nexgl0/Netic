import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatEther,
  http
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  loadEnvFile,
  ROOT_ENV_PATH,
  upsertEnvVars,
  WEB_ENV_LOCAL_PATH
} from "./env-util.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractsRoot = path.resolve(__dirname, "..");
const artifactsDir = path.join(contractsRoot, "artifacts");
const deploymentsDir = path.join(contractsRoot, "deployments");

const NETWORKS = {
  testnet: {
    chain: defineChain({
      id: 99801,
      name: "Elysium Testnet",
      nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
      rpcUrls: { default: { http: ["https://testnet-rpc.elysium.kinetiq.xyz"] } },
      blockExplorers: {
        default: { name: "Elysium Testnet Explorer", url: "https://testnet.elysium.kinetiq.xyz" }
      }
    }),
    rpcDefault: "https://testnet-rpc.elysium.kinetiq.xyz",
    explorer: "https://testnet.elysium.kinetiq.xyz",
    file: "elysium-testnet-99801.json"
  },
  mainnet: {
    chain: defineChain({
      id: 99901,
      name: "Elysium",
      nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
      rpcUrls: { default: { http: ["https://rpc.elysium.kinetiq.xyz"] } },
      blockExplorers: {
        default: { name: "Elysium Explorer", url: "https://elysium.kinetiq.xyz/explorer" }
      }
    }),
    rpcDefault: "https://rpc.elysium.kinetiq.xyz",
    explorer: "https://elysium.kinetiq.xyz/explorer",
    file: "elysium-mainnet-99901.json"
  }
};

function loadArtifact(name) {
  const filePath = path.join(artifactsDir, `${name}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing artifact ${filePath}. Run "npm.cmd run build -w @epb/contracts" first.`);
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

async function deployContract(walletClient, publicClient, artifact, args = []) {
  const t0 = Date.now();
  const hash = await walletClient.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`Deployment of ${artifact.contractName} failed (tx ${hash})`);
  }
  console.log(
    `  [OK] ${artifact.contractName.padEnd(26)} ${receipt.contractAddress} (block #${receipt.blockNumber}, ${Date.now() - t0}ms)`
  );
  return {
    address: receipt.contractAddress,
    txHash: hash,
    blockNumber: Number(receipt.blockNumber)
  };
}

async function sendAndWait(walletClient, publicClient, label, req) {
  const hash = await walletClient.writeContract(req);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`${label} failed (tx ${hash})`);
  }
  console.log(`  [OK] ${label} (tx ${hash.slice(0, 12)}..., block #${receipt.blockNumber})`);
  return receipt;
}

async function main() {
  loadEnvFile(ROOT_ENV_PATH);

  const targetArg = process.argv.includes("--mainnet") ? "mainnet" : "testnet";
  if (targetArg === "mainnet" && !process.argv.includes("--confirm-mainnet")) {
    console.error("SAFETY STOP: Mainnet deployment requires explicit --confirm-mainnet flag.");
    console.error("Run `npm.cmd run mainnet:preflight` first, verify all checks, then run:");
    console.error("  npm.cmd run deploy:mainnet -- --confirm-mainnet");
    process.exit(1);
  }

  const net = NETWORKS[targetArg];
  const rpcUrl =
    targetArg === "testnet"
      ? process.env.ELYSIUM_RPC_URL || net.rpcDefault
      : process.env.ELYSIUM_MAINNET_RPC_URL || net.rpcDefault;

  const privKey = process.env.DEPLOYER_PRIVATE_KEY;
  if (!privKey || !privKey.startsWith("0x") || privKey.length !== 66) {
    console.error("ERROR: DEPLOYER_PRIVATE_KEY is not set in .env.");
    console.error("Run `npm.cmd run wallet:new` to generate a testnet deployer wallet, fund it with HYPE, then retry.");
    process.exit(1);
  }

  const account = privateKeyToAccount(privKey);
  const publicClient = createPublicClient({ chain: net.chain, transport: http(rpcUrl) });
  const walletClient = createWalletClient({ account, chain: net.chain, transport: http(rpcUrl) });

  const [chainId, balance] = await Promise.all([
    publicClient.getChainId(),
    publicClient.getBalance({ address: account.address })
  ]);

  if (chainId !== net.chain.id) {
    throw new Error(`RPC chainId mismatch: expected ${net.chain.id}, got ${chainId}`);
  }

  console.log("============================================================");
  console.log(`Deploying ElysiumPaper Bridge -> ${net.chain.name} (chainId ${chainId})`);
  console.log(`Deployer: ${account.address}`);
  console.log(`Balance:  ${formatEther(balance)} HYPE`);
  console.log("============================================================");

  if (balance === 0n) {
    console.error("\nInsufficient HYPE for gas on this deployer address.");
    console.error(`Fund ${account.address} at:`);
    console.error("  - Faucet: https://elysium.kinetiq.xyz/testnet-faucet");
    console.error("  - Bridge: https://elysium.kinetiq.xyz/testnet-bridge");
    process.exit(2);
  }

  const MockUSDC = loadArtifact("MockUSDC");
  const ElysiumFastBridge = loadArtifact("ElysiumFastBridge");
  const ConditionalOrderRegistry = loadArtifact("ConditionalOrderRegistry");
  const BuilderFeeTracker = loadArtifact("BuilderFeeTracker");

  const attestor = process.env.ATTESTOR_ADDRESS || account.address;
  const feeRecipient = process.env.FEE_RECIPIENT_ADDRESS || account.address;
  const keeper = process.env.KEEPER_ADDRESS || account.address;
  const ptBuilder =
    process.env.PAPERTRADE_BUILDER_ADDRESS &&
    process.env.PAPERTRADE_BUILDER_ADDRESS !== "0x0000000000000000000000000000000000000000"
      ? process.env.PAPERTRADE_BUILDER_ADDRESS
      : account.address;

  console.log("\n1. Deploying core contracts...");
  let usdcDep;
  const mainnetUsdc =
    process.env.ELYSIUM_MAINNET_USDC_ADDRESS || process.env.ELYSIUM_USDC_ADDRESS;
  const hasRealMainnetUsdc =
    mainnetUsdc &&
    mainnetUsdc.startsWith("0x") &&
    mainnetUsdc.length === 42 &&
    mainnetUsdc !== "0x0000000000000000000000000000000000000000";

  if (targetArg === "mainnet") {
    if (!hasRealMainnetUsdc) {
      throw new Error(
        "Refusing to deploy MockUSDC on Elysium Mainnet (99901). Set ELYSIUM_MAINNET_USDC_ADDRESS in .env to the real bridged USDC contract address on Elysium Mainnet."
      );
    }
    const code = await publicClient.getBytecode({ address: mainnetUsdc });
    if (!code || code === "0x") {
      throw new Error(
        `ELYSIUM_MAINNET_USDC_ADDRESS (${mainnetUsdc}) has no deployed bytecode on Elysium Mainnet (99901).`
      );
    }
    if (
      !process.env.PAPERTRADE_BUILDER_ADDRESS ||
      process.env.PAPERTRADE_BUILDER_ADDRESS === "0x0000000000000000000000000000000000000000"
    ) {
      throw new Error(
        "PAPERTRADE_BUILDER_ADDRESS must be set to your approved Papertrade builder address before Mainnet deployment."
      );
    }
    usdcDep = { address: mainnetUsdc, txHash: null, blockNumber: null };
    console.log(`  [REUSE] Real Elysium Mainnet USDC ${mainnetUsdc}`);
  } else {
    usdcDep = await deployContract(walletClient, publicClient, MockUSDC, []);
  }

  // 20% protocol share of solver fee (2000 bps), 1,000 USDC min solver bond
  const bridgeDep = await deployContract(walletClient, publicClient, ElysiumFastBridge, [
    usdcDep.address,
    attestor,
    feeRecipient,
    2000,
    1_000_000_000n
  ]);

  const registryDep = await deployContract(walletClient, publicClient, ConditionalOrderRegistry, [
    keeper
  ]);

  const trackerDep = await deployContract(walletClient, publicClient, BuilderFeeTracker, [
    ptBuilder,
    keeper
  ]);

  // Automatic testnet bootstrapping so Fast-Bridge is immediately usable
  if (targetArg === "testnet") {
    console.log("\n2. Bootstrapping Elysium Testnet solver & MockUSDC liquidity...");
    await sendAndWait(walletClient, publicClient, "MockUSDC.mint(deployer, 100,000 USDC)", {
      address: usdcDep.address,
      abi: MockUSDC.abi,
      functionName: "mint",
      args: [account.address, 100_000_000_000n]
    });
    await sendAndWait(walletClient, publicClient, "ElysiumFastBridge.setSolverApproved(deployer, true)", {
      address: bridgeDep.address,
      abi: ElysiumFastBridge.abi,
      functionName: "setSolverApproved",
      args: [account.address, true]
    });
    await sendAndWait(walletClient, publicClient, "MockUSDC.approve(bridge, 10,000 USDC)", {
      address: usdcDep.address,
      abi: MockUSDC.abi,
      functionName: "approve",
      args: [bridgeDep.address, 10_000_000_000n]
    });
    await sendAndWait(walletClient, publicClient, "ElysiumFastBridge.depositSolverBond(5,000 USDC)", {
      address: bridgeDep.address,
      abi: ElysiumFastBridge.abi,
      functionName: "depositSolverBond",
      args: [5_000_000_000n]
    });
  }

  const manifest = {
    network: targetArg,
    chainId,
    rpcUrl,
    explorer: net.explorer,
    deployedAt: new Date().toISOString(),
    deployer: account.address,
    roles: { attestor, feeRecipient, keeper, papertradeBuilder: ptBuilder },
    contracts: {
      usdc: usdcDep,
      elysiumFastBridge: bridgeDep,
      conditionalOrderRegistry: registryDep,
      builderFeeTracker: trackerDep
    }
  };

  fs.mkdirSync(deploymentsDir, { recursive: true });
  const outPath = path.join(deploymentsDir, net.file);
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2), "utf8");

  // Sync addresses to root .env and apps/web/.env.local
  if (targetArg === "mainnet") {
    upsertEnvVars(ROOT_ENV_PATH, {
      EPB_NETWORK: "mainnet",
      ELYSIUM_RPC_URL: rpcUrl,
      ELYSIUM_MAINNET_USDC_ADDRESS: usdcDep.address,
      ELYSIUM_USDC_ADDRESS: usdcDep.address,
      ELYSIUM_FAST_BRIDGE_ADDRESS: bridgeDep.address,
      ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS: registryDep.address,
      ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS: trackerDep.address,
      PAPERTRADE_BUILDER_ADDRESS: ptBuilder
    });

    upsertEnvVars(WEB_ENV_LOCAL_PATH, {
      VITE_EPB_NETWORK: "mainnet",
      VITE_SOLVER_API_URL: "http://localhost:8787",
      VITE_ELYSIUM_MAINNET_USDC_ADDRESS: usdcDep.address,
      VITE_ELYSIUM_MAINNET_FAST_BRIDGE_ADDRESS: bridgeDep.address,
      VITE_ELYSIUM_MAINNET_CONDITIONAL_ORDER_REGISTRY_ADDRESS: registryDep.address,
      VITE_ELYSIUM_MAINNET_BUILDER_FEE_TRACKER_ADDRESS: trackerDep.address,
      VITE_PAPERTRADE_BUILDER_ADDRESS: ptBuilder
    });
  } else {
    upsertEnvVars(ROOT_ENV_PATH, {
      EPB_NETWORK: targetArg,
      ELYSIUM_RPC_URL: rpcUrl,
      ELYSIUM_USDC_ADDRESS: usdcDep.address,
      ELYSIUM_FAST_BRIDGE_ADDRESS: bridgeDep.address,
      ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS: registryDep.address,
      ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS: trackerDep.address,
      PAPERTRADE_BUILDER_ADDRESS: ptBuilder
    });

    upsertEnvVars(WEB_ENV_LOCAL_PATH, {
      VITE_EPB_NETWORK: targetArg,
      VITE_SOLVER_API_URL: "http://localhost:8787",
      VITE_ELYSIUM_USDC_ADDRESS: usdcDep.address,
      VITE_ELYSIUM_FAST_BRIDGE_ADDRESS: bridgeDep.address,
      VITE_ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS: registryDep.address,
      VITE_ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS: trackerDep.address,
      VITE_PAPERTRADE_BUILDER_ADDRESS: ptBuilder
    });
  }

  console.log("\n============================================================");
  console.log("DEPLOYMENT COMPLETE!");
  console.log(`Manifest saved: ${outPath}`);
  console.log(`Explorer links:`);
  console.log(`  ${targetArg === "mainnet" ? "USDC (Real)" : "MockUSDC"}:                 ${net.explorer}/address/${usdcDep.address}`);
  console.log(`  ElysiumFastBridge:        ${net.explorer}/address/${bridgeDep.address}`);
  console.log(`  ConditionalOrderRegistry: ${net.explorer}/address/${registryDep.address}`);
  console.log(`  BuilderFeeTracker:        ${net.explorer}/address/${trackerDep.address}`);
  console.log("\nSynced addresses into .env and apps/web/.env.local.");
  console.log("============================================================");
}

main().catch((err) => {
  console.error("\nDeployment failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
