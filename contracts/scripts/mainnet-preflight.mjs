import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, defineChain, formatEther, formatUnits, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadEnvFile, ROOT_ENV_PATH } from "./env-util.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractsRoot = path.resolve(__dirname, "..");
const mainnetManifestPath = path.join(contractsRoot, "deployments", "elysium-mainnet-99901.json");

const PAPERTRADE = {
  exchange: "0x6cd5661646289FB6E65EA5C032310fDEd797D0a2",
  builderRegistry: "0xFdc6550436Dd75Ce8a0B145f935B7D3A64F53248",
  depositProxyFactory: "0x1629b7D46bef6E13FF754174FC9F32dEa309b38F",
  usdc: "0xb88339CB7199b77E23DB6E890353E22632Ba630f"
};

const EXCHANGE_ABI = [
  {
    type: "function",
    name: "lpBankrollAvailable",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }]
  },
  {
    type: "function",
    name: "builderFees",
    stateMutability: "view",
    inputs: [{ name: "builder", type: "address" }],
    outputs: [{ name: "", type: "uint256" }]
  }
];

const BUILDER_REGISTRY_ABI = [
  {
    type: "function",
    name: "isApprovedBuilder",
    stateMutability: "view",
    inputs: [{ name: "builder", type: "address" }],
    outputs: [{ name: "", type: "bool" }]
  },
  {
    type: "function",
    name: "approvedBuilders",
    stateMutability: "view",
    inputs: [{ name: "builder", type: "address" }],
    outputs: [{ name: "", type: "bool" }]
  }
];

function badge(ok, warn = false) {
  if (ok) return "[PASS]";
  return warn ? "[WARN]" : "[FAIL]";
}

async function main() {
  loadEnvFile(ROOT_ENV_PATH);

  const elysiumRpc = process.env.ELYSIUM_MAINNET_RPC_URL || "https://rpc.elysium.kinetiq.xyz";
  const hyperEvmRpc = "https://rpc.hyperliquid.xyz/evm";

  const elysiumChain = defineChain({
    id: 99901,
    name: "Elysium",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: [elysiumRpc] } }
  });
  const hyperEvmChain = defineChain({
    id: 999,
    name: "HyperEVM",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: [hyperEvmRpc] } }
  });

  const elysiumClient = createPublicClient({
    chain: elysiumChain,
    transport: http(elysiumRpc, { timeout: 10_000 })
  });
  const hyperEvmClient = createPublicClient({
    chain: hyperEvmChain,
    transport: http(hyperEvmRpc, { timeout: 10_000 })
  });

  const privKey = process.env.DEPLOYER_PRIVATE_KEY;
  const deployerAddress =
    privKey && privKey.startsWith("0x") && privKey.length === 66
      ? privateKeyToAccount(privKey).address
      : null;

  const builderAddress =
    process.env.PAPERTRADE_BUILDER_ADDRESS &&
    process.env.PAPERTRADE_BUILDER_ADDRESS !== "0x0000000000000000000000000000000000000000"
      ? process.env.PAPERTRADE_BUILDER_ADDRESS
      : deployerAddress;

  console.log("============================================================");
  console.log("Netic — Mainnet Preflight Readiness Check");
  console.log("============================================================");
  console.log(`Deployer Address: ${deployerAddress ?? "(not configured)"}`);
  console.log(`Builder Address:  ${builderAddress ?? "(not configured)"}`);
  console.log("");

  // 1. Check Elysium Mainnet (99901)
  try {
    const [chainId, block] = await Promise.all([
      elysiumClient.getChainId(),
      elysiumClient.getBlockNumber()
    ]);
    console.log(`${badge(chainId === 99901)} Elysium Mainnet RPC (${elysiumRpc}) -> chainId=${chainId}, block=#${block}`);

    if (deployerAddress) {
      const bal = await elysiumClient.getBalance({ address: deployerAddress });
      const hype = Number(formatEther(bal));
      console.log(
        `${badge(hype >= 0.05, true)} Deployer Elysium Mainnet HYPE balance -> ${hype.toFixed(6)} HYPE (recommend >= 0.1 HYPE)`
      );
    }

    const usdcAddr = process.env.ELYSIUM_MAINNET_USDC_ADDRESS;
    if (usdcAddr && usdcAddr.startsWith("0x") && usdcAddr.length === 42) {
      const code = await elysiumClient.getBytecode({ address: usdcAddr });
      console.log(
        `${badge(Boolean(code && code !== "0x"))} ELYSIUM_MAINNET_USDC_ADDRESS (${usdcAddr}) bytecode check`
      );
    } else {
      console.log(
        `${badge(false, true)} ELYSIUM_MAINNET_USDC_ADDRESS not set in .env (required before deploy:mainnet)`
      );
    }
  } catch (err) {
    console.log(`${badge(false)} Elysium Mainnet RPC failed: ${err instanceof Error ? err.message : err}`);
  }

  // 2. Check HyperEVM Mainnet (999) + Papertrade Contract Set 2
  try {
    const [chainId, block] = await Promise.all([
      hyperEvmClient.getChainId(),
      hyperEvmClient.getBlockNumber()
    ]);
    console.log(`${badge(chainId === 999)} HyperEVM Mainnet RPC (${hyperEvmRpc}) -> chainId=${chainId}, block=#${block}`);

    const exchangeCode = await hyperEvmClient.getBytecode({ address: PAPERTRADE.exchange });
    console.log(
      `${badge(Boolean(exchangeCode && exchangeCode !== "0x"))} Papertrade Exchange Set 2 (${PAPERTRADE.exchange}) live on Chain 999`
    );

    try {
      const bankroll = await hyperEvmClient.readContract({
        address: PAPERTRADE.exchange,
        abi: EXCHANGE_ABI,
        functionName: "lpBankrollAvailable"
      });
      const decimals = bankroll > 1_000_000_000_000_000n ? 18 : 6;
      console.log(
        `${badge(true)} Live Papertrade LP Bankroll Available -> $${Number(formatUnits(bankroll, decimals)).toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC`
      );
    } catch {
      console.log(`${badge(false, true)} Could not read lpBankrollAvailable() on Exchange`);
    }

    if (builderAddress) {
      try {
        const fees = await hyperEvmClient.readContract({
          address: PAPERTRADE.exchange,
          abi: EXCHANGE_ABI,
          functionName: "builderFees",
          args: [builderAddress]
        });
        console.log(
          `${badge(true)} Accrued Builder Fees (${builderAddress}) -> $${Number(formatUnits(fees, 6)).toFixed(4)} USDC`
        );
      } catch {
        console.log(`${badge(false, true)} Could not read builderFees()`);
      }

      let approved = null;
      for (const fn of ["isApprovedBuilder", "approvedBuilders"]) {
        try {
          approved = await hyperEvmClient.readContract({
            address: PAPERTRADE.builderRegistry,
            abi: BUILDER_REGISTRY_ABI,
            functionName: fn,
            args: [builderAddress]
          });
          break;
        } catch {
          // try alternate getter
        }
      }
      if (approved === true) {
        console.log(`${badge(true)} Papertrade BuilderRegistry approved -> YES (0.5% PnL builder fee active)`);
      } else if (approved === false) {
        console.log(
          `${badge(false, true)} Papertrade BuilderRegistry approved -> NO (apply at https://papertrade.xyz/builders + 24h timelock)`
        );
      } else {
        console.log(
          `${badge(false, true)} Papertrade BuilderRegistry getter check inconclusive — verify status at https://papertrade.xyz/builders`
        );
      }
    }
  } catch (err) {
    console.log(`${badge(false)} HyperEVM Mainnet RPC failed: ${err instanceof Error ? err.message : err}`);
  }

  // 3. Deployment Manifest & Relayer
  const hasManifest = fs.existsSync(mainnetManifestPath);
  console.log(
    `${badge(hasManifest, true)} Elysium Mainnet Deployment Manifest -> ${
      hasManifest ? mainnetManifestPath : "not yet deployed"
    }`
  );
  console.log(
    `${badge(Boolean(process.env.PAPERTRADE_RELAYER_API_KEY), true)} PAPERTRADE_RELAYER_API_KEY -> ${
      process.env.PAPERTRADE_RELAYER_API_KEY ? "configured" : "not set (optional if public relayer endpoint)"
    }`
  );

  console.log("\n============================================================");
  console.log("Next Steps for Production Mainnet Go-Live:");
  console.log("  1. Apply Builder Address at https://papertrade.xyz/builders (24h timelock)");
  console.log("  2. Fund Deployer with >= 0.1 HYPE on Elysium Mainnet (99901)");
  console.log("  3. Set ELYSIUM_MAINNET_USDC_ADDRESS in .env");
  console.log("  4. Run: npm.cmd run deploy:mainnet -- --confirm-mainnet");
  console.log("  5. Approve solver + deposit real USDC solver bond on ElysiumFastBridge");
  console.log("  6. Set EPB_NETWORK=mainnet & SOLVER_DRY_RUN=false, then restart solver + web");
  console.log("============================================================");
}

main().catch((err) => {
  console.error("Preflight check failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
