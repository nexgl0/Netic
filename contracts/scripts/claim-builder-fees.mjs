import { createPublicClient, createWalletClient, defineChain, formatUnits, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadEnvFile, ROOT_ENV_PATH } from "./env-util.mjs";

const EXCHANGE_ADDRESS = "0x6cd5661646289FB6E65EA5C032310fDEd797D0a2";
const EXCHANGE_ABI = [
  {
    type: "function",
    name: "builderFees",
    stateMutability: "view",
    inputs: [{ name: "builder", type: "address" }],
    outputs: [{ name: "", type: "uint256" }]
  },
  {
    type: "function",
    name: "claimBuilderFees",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: []
  }
];

async function main() {
  loadEnvFile(ROOT_ENV_PATH);
  const execute = process.argv.includes("--execute");

  const privKey = process.env.PAPERTRADE_BUILDER_PRIVATE_KEY || process.env.DEPLOYER_PRIVATE_KEY;
  if (!privKey || !privKey.startsWith("0x") || privKey.length !== 66) {
    throw new Error("Set PAPERTRADE_BUILDER_PRIVATE_KEY (or DEPLOYER_PRIVATE_KEY) in .env");
  }

  const account = privateKeyToAccount(privKey);
  const chain = defineChain({
    id: 999,
    name: "HyperEVM",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: ["https://rpc.hyperliquid.xyz/evm"] } }
  });

  const publicClient = createPublicClient({ chain, transport: http("https://rpc.hyperliquid.xyz/evm") });
  const claimable = await publicClient.readContract({
    address: EXCHANGE_ADDRESS,
    abi: EXCHANGE_ABI,
    functionName: "builderFees",
    args: [account.address]
  });

  const usdc = Number(formatUnits(claimable, 6));
  console.log(`Builder Address: ${account.address}`);
  console.log(`Claimable Fees:  $${usdc.toFixed(6)} USDC on Papertrade Exchange (HyperEVM 999)`);

  if (!execute) {
    console.log("\nDry-run complete. Re-run with `--execute` to call Exchange.claimBuilderFees().");
    return;
  }

  if (claimable === 0n) {
    console.log("Nothing to claim (0 USDC). Skipping transaction.");
    return;
  }

  const walletClient = createWalletClient({
    account,
    chain,
    transport: http("https://rpc.hyperliquid.xyz/evm")
  });
  const hash = await walletClient.writeContract({
    address: EXCHANGE_ADDRESS,
    abi: EXCHANGE_ABI,
    functionName: "claimBuilderFees"
  });
  console.log(`Submitted claimBuilderFees() tx: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Confirmed in block #${receipt.blockNumber} (status=${receipt.status})`);
}

main().catch((err) => {
  console.error("Claim failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
