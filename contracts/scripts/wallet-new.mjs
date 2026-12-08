import { createPublicClient, formatEther, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { loadEnvFile, ROOT_ENV_PATH, upsertEnvVars } from "./env-util.mjs";

const ELYSIUM_TESTNET_RPC = "https://testnet-rpc.elysium.kinetiq.xyz";

async function main() {
  const existing = loadEnvFile(ROOT_ENV_PATH);
  let privKey = process.env.DEPLOYER_PRIVATE_KEY || existing.DEPLOYER_PRIVATE_KEY;
  let generated = false;

  if (!privKey || !privKey.startsWith("0x") || privKey.length !== 66) {
    privKey = generatePrivateKey();
    generated = true;
    upsertEnvVars(ROOT_ENV_PATH, {
      EPB_NETWORK: "testnet",
      DEPLOYER_PRIVATE_KEY: privKey
    });
  }

  const account = privateKeyToAccount(privKey);
  const publicClient = createPublicClient({
    transport: http(ELYSIUM_TESTNET_RPC)
  });

  let balanceLabel = "unreachable";
  try {
    const [chainId, bal] = await Promise.all([
      publicClient.getChainId(),
      publicClient.getBalance({ address: account.address })
    ]);
    balanceLabel = `${formatEther(bal)} HYPE (chainId ${chainId})`;
  } catch (err) {
    balanceLabel = `RPC check failed: ${err instanceof Error ? err.message : String(err)}`;
  }

  console.log("============================================================");
  console.log("Elysium Testnet Deployer Wallet");
  console.log("============================================================");
  console.log(`Status:   ${generated ? "NEW wallet generated and saved to .env (gitignored)" : "Loaded existing DEPLOYER_PRIVATE_KEY from .env"}`);
  console.log(`Address:  ${account.address}`);
  console.log(`Balance:  ${balanceLabel}`);
  console.log("");
  console.log("To fund this address with Elysium Testnet HYPE (gas):");
  console.log("  1. Faucet: https://elysium.kinetiq.xyz/testnet-faucet");
  console.log("  2. Bridge: https://elysium.kinetiq.xyz/testnet-bridge (from HyperEVM Testnet 998)");
  console.log("");
  console.log("Once funded, run: npm.cmd run deploy:testnet");
  console.log("============================================================");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
