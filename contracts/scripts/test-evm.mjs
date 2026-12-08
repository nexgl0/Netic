import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Common, Mainnet, Hardfork } from "@ethereumjs/common";
import { createLegacyTx } from "@ethereumjs/tx";
import {
  Account,
  bytesToHex,
  createAddressFromPrivateKey,
  createAddressFromString,
  createZeroAddress,
  hexToBytes
} from "@ethereumjs/util";
import { createVM, runTx } from "@ethereumjs/vm";
import {
  decodeFunctionResult,
  encodeDeployData,
  encodeFunctionData,
  keccak256,
  toBytes
} from "viem";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const artifactsDir = path.resolve(__dirname, "..", "artifacts");

function loadArtifact(name) {
  return JSON.parse(fs.readFileSync(path.join(artifactsDir, `${name}.json`), "utf8"));
}

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Cancun });

class EvmHarness {
  constructor(vm) {
    this.vm = vm;
    this.nonces = new Map();
    this.timestamp = 1_760_000_000n;
  }

  static async create() {
    const vm = await createVM({ common });
    const h = new EvmHarness(vm);
    return h;
  }

  async fund(privKeyHex) {
    const privKey = hexToBytes(privKeyHex);
    const addr = createAddressFromPrivateKey(privKey);
    const acc = (await this.vm.stateManager.getAccount(addr)) ?? new Account();
    acc.balance = 1000n * 10n ** 18n;
    await this.vm.stateManager.putAccount(addr, acc);
    return { privKey, address: addr.toString() };
  }

  nextNonce(addr) {
    const n = this.nonces.get(addr) ?? 0n;
    this.nonces.set(addr, n + 1n);
    return n;
  }

  async sendTx(signer, to, dataHex) {
    const tx = createLegacyTx(
      {
        nonce: this.nextNonce(signer.address),
        gasPrice: 1_000_000_000n,
        gasLimit: 5_000_000n,
        to: to ? createAddressFromString(to) : undefined,
        data: hexToBytes(dataHex)
      },
      { common }
    ).sign(signer.privKey);

    const result = await runTx(this.vm, {
      tx,
      block: {
        common,
        header: {
          timestamp: this.timestamp,
          number: 100n,
          gasLimit: 30_000_000n,
          baseFeePerGas: 1_000_000_000n,
          coinbase: createZeroAddress(),
          prevRandao: new Uint8Array(32),
          difficulty: 0n,
          getBlobGasPrice: () => 1n
        }
      }
    });

    return result;
  }

  async deploy(signer, artifact, args = []) {
    const data = encodeDeployData({
      abi: artifact.abi,
      bytecode: artifact.bytecode,
      args
    });
    const res = await this.sendTx(signer, undefined, data);
    if (res.execResult.exceptionError) {
      throw new Error(`Deploy ${artifact.contractName} reverted: ${res.execResult.exceptionError.error}`);
    }
    return res.createdAddress.toString();
  }

  async write(signer, address, artifact, functionName, args = []) {
    const data = encodeFunctionData({ abi: artifact.abi, functionName, args });
    const res = await this.sendTx(signer, address, data);
    return res;
  }

  async read(address, artifact, functionName, args = []) {
    const data = encodeFunctionData({ abi: artifact.abi, functionName, args });
    const res = await this.vm.evm.runCall({
      to: createAddressFromString(address),
      data: hexToBytes(data),
      gasLimit: 2_000_000n
    });
    if (res.execResult.exceptionError) {
      throw new Error(`Read ${functionName} reverted: ${res.execResult.exceptionError.error}`);
    }
    return decodeFunctionResult({
      abi: artifact.abi,
      functionName,
      data: bytesToHex(res.execResult.returnValue)
    });
  }
}

async function runTests() {
  const MockUSDC = loadArtifact("MockUSDC");
  const ElysiumFastBridge = loadArtifact("ElysiumFastBridge");
  const ConditionalOrderRegistry = loadArtifact("ConditionalOrderRegistry");
  const BuilderFeeTracker = loadArtifact("BuilderFeeTracker");

  const h = await EvmHarness.create();
  const owner = await h.fund("0x1000000000000000000000000000000000000000000000000000000000000001");
  const attestor = await h.fund("0x1000000000000000000000000000000000000000000000000000000000000002");
  const feeRecipient = await h.fund("0x1000000000000000000000000000000000000000000000000000000000000003");
  const solver = await h.fund("0x1000000000000000000000000000000000000000000000000000000000000004");
  const keeper = await h.fund("0x1000000000000000000000000000000000000000000000000000000000000005");
  const trader = await h.fund("0x1000000000000000000000000000000000000000000000000000000000000006");
  const depositProxy = "0x000000000000000000000000000000000000c2ea";

  // Deploy contracts
  const usdcAddr = await h.deploy(owner, MockUSDC);
  const bridgeAddr = await h.deploy(owner, ElysiumFastBridge, [
    usdcAddr,
    attestor.address,
    feeRecipient.address,
    2000, // 20% protocol share of solver fee
    1_000_000_000n // 1,000 USDC min solver bond
  ]);
  const registryAddr = await h.deploy(owner, ConditionalOrderRegistry, [keeper.address]);
  const trackerAddr = await h.deploy(owner, BuilderFeeTracker, [feeRecipient.address, keeper.address]);

  // Mint & setup solver bond
  await h.write(owner, usdcAddr, MockUSDC, "mint", [trader.address, 50_000_000_000n]);
  await h.write(owner, usdcAddr, MockUSDC, "mint", [solver.address, 50_000_000_000n]);
  await h.write(owner, bridgeAddr, ElysiumFastBridge, "setSolverApproved", [solver.address, true]);
  await h.write(solver, usdcAddr, MockUSDC, "approve", [bridgeAddr, 10_000_000_000n]);
  await h.write(solver, bridgeAddr, ElysiumFastBridge, "depositSolverBond", [5_000_000_000n]);

  // TEST 1: FastBridge request + confirmFill + fee split + replay guard
  {
    await h.write(trader, usdcAddr, MockUSDC, "approve", [bridgeAddr, 1_000_000_000n]);
    const deadline = h.timestamp + 300n;
    const reqRes = await h.write(trader, bridgeAddr, ElysiumFastBridge, "requestBridgeToPapertrade", [
      1_000_000_000n,
      depositProxy,
      20,
      deadline
    ]);
    assert.equal(reqRes.execResult.exceptionError, undefined, "requestBridgeToPapertrade should succeed");

    const escrowed = await h.read(bridgeAddr, ElysiumFastBridge, "totalEscrowed");
    assert.equal(escrowed, 1_000_000_000n);

    const fillHash = keccak256(toBytes("hypercore-fill-1"));
    const fillRes = await h.write(attestor, bridgeAddr, ElysiumFastBridge, "confirmFill", [
      1n,
      solver.address,
      15,
      fillHash
    ]);
    assert.equal(fillRes.execResult.exceptionError, undefined, "confirmFill should succeed");

    // 1000 USDC * 15 bps = 1.50 USDC fee; 20% protocol share = 0.30 USDC (300_000)
    const protocolFees = await h.read(bridgeAddr, ElysiumFastBridge, "accruedProtocolFees");
    assert.equal(protocolFees, 300_000n, "protocol fee should be 0.30 USDC");

    const solverBal = await h.read(usdcAddr, MockUSDC, "balanceOf", [solver.address]);
    assert.equal(solverBal, 45_000_000_000n + 999_700_000n, "solver should receive gross - protocolFee");

    // Replay must revert
    const replayRes = await h.write(attestor, bridgeAddr, ElysiumFastBridge, "confirmFill", [
      1n,
      solver.address,
      15,
      fillHash
    ]);
    assert.ok(replayRes.execResult.exceptionError, "duplicate confirmFill must revert");
    console.log("PASS [1/4] ElysiumFastBridge request -> confirmFill -> protocol fee split -> replay guard");
  }

  // TEST 2: FastBridge rejects below 10 USDC min net & refunds expired even while paused
  {
    await h.write(trader, usdcAddr, MockUSDC, "approve", [bridgeAddr, 500_000_000n]);
    const deadline = h.timestamp + 120n;

    // 9.5 USDC must revert (below Papertrade 10 USDC sweep floor)
    const smallRes = await h.write(trader, bridgeAddr, ElysiumFastBridge, "requestBridgeToPapertrade", [
      9_500_000n,
      depositProxy,
      15,
      deadline
    ]);
    assert.ok(smallRes.execResult.exceptionError, "deposit below 10 USDC min net must revert");

    const req2 = await h.write(trader, bridgeAddr, ElysiumFastBridge, "requestBridgeToPapertrade", [
      500_000_000n,
      depositProxy,
      20,
      deadline
    ]);
    assert.equal(req2.execResult.exceptionError, undefined);

    // Early refund must revert
    const earlyRef = await h.write(trader, bridgeAddr, ElysiumFastBridge, "refundExpired", [2n]);
    assert.ok(earlyRef.execResult.exceptionError, "early refund must revert");

    // Pause contract, warp past deadline -> refund still works!
    await h.write(owner, bridgeAddr, ElysiumFastBridge, "setPaused", [true]);
    h.timestamp = deadline + 5n;
    const refRes = await h.write(keeper, bridgeAddr, ElysiumFastBridge, "refundExpired", [2n]);
    assert.equal(refRes.execResult.exceptionError, undefined, "permissionless refundExpired must work when paused");

    const traderBal = await h.read(usdcAddr, MockUSDC, "balanceOf", [trader.address]);
    assert.equal(traderBal, 49_000_000_000n, "trader receives full 500 USDC back");
    console.log("PASS [2/4] ElysiumFastBridge 10 USDC floor + permissionless refundExpired while paused");
  }

  // TEST 3: ConditionalOrderRegistry enforces Papertrade bust-price guard & bracket execution
  {
    const expiry = h.timestamp + 3600n;
    // Long SL inside bust zone ($99,940 <= $99,948 bust) must revert
    const badSl = await h.write(trader, registryAddr, ConditionalOrderRegistry, "createOrder", [
      0,
      true,
      1, // STOP_LOSS
      42n,
      99_940_00000000n,
      99_948_00000000n,
      0n,
      0,
      0,
      expiry
    ]);
    assert.ok(badSl.execResult.exceptionError, "SL inside hard-bust zone must revert");

    // Valid atomic bracket (TP $101,000 + SL $99,960 > $99,948 bust)
    const bracket = await h.write(trader, registryAddr, ConditionalOrderRegistry, "createBracketOrder", [
      0,
      true,
      42n,
      101_000_00000000n,
      99_960_00000000n,
      99_948_00000000n,
      expiry
    ]);
    assert.equal(bracket.execResult.exceptionError, undefined, "valid bracket order should succeed");

    const active = await h.read(registryAddr, ConditionalOrderRegistry, "totalActiveOrders");
    assert.equal(active, 2n);

    // SEC-04 regression: premature keeper execution above LONG SL trigger ($99,961 > $99,960) must revert
    const prematureExec = await h.write(keeper, registryAddr, ConditionalOrderRegistry, "markExecuted", [
      2n,
      99_961_00000000n,
      keccak256(toBytes("pt-close-premature"))
    ]);
    assert.ok(prematureExec.execResult.exceptionError, "premature markExecuted above LONG SL must revert");

    // Valid keeper execution at $99,959 (<= $99,960 SL trigger) succeeds
    const exec = await h.write(keeper, registryAddr, ConditionalOrderRegistry, "markExecuted", [
      2n,
      99_959_00000000n,
      keccak256(toBytes("pt-close-1"))
    ]);
    assert.equal(exec.execResult.exceptionError, undefined, "keeper markExecuted should succeed");
    const execCount = await h.read(registryAddr, ConditionalOrderRegistry, "totalExecutedOrders");
    assert.equal(execCount, 1n);
    console.log("PASS [3/4] ConditionalOrderRegistry bust-price guard + atomic bracket + keeper execution");
  }

  // TEST 4: BuilderFeeTracker 0.5% attribution, liquidation 0-fee rule, & tier upgrades
  {
    const r1 = await h.write(keeper, trackerAddr, BuilderFeeTracker, "recordSettledTrade", [
      keccak256(toBytes("settle-1")),
      trader.address,
      0,
      200_000_000_000n, // $200k notional
      2_000_000_000n, // +$2,000 PnL
      false,
      true
    ]);
    assert.equal(r1.execResult.exceptionError, undefined);

    // Liquidation -> 0 builder fee per Papertrade Contract Set 2
    const r2 = await h.write(keeper, trackerAddr, BuilderFeeTracker, "recordSettledTrade", [
      keccak256(toBytes("settle-2")),
      trader.address,
      0,
      100_000_000_000n,
      -100_000_000n,
      true,
      true
    ]);
    assert.equal(r2.execResult.exceptionError, undefined);

    const totalFees = await h.read(trackerAddr, BuilderFeeTracker, "globalEstimatedBuilderFeesUsd6");
    assert.equal(totalFees, 10_000_000n, "0.5% of $2,000 win = $10; liquidation = $0");

    const tier = await h.read(trackerAddr, BuilderFeeTracker, "getTraderTier", [trader.address]);
    assert.equal(tier, 1, "SILVER tier (1) for $300k cumulative notional");
    console.log("PASS [4/4] BuilderFeeTracker 0.5% fee attribution, 0-fee liquidation rule & tier upgrades");
  }

  console.log("\nALL 4 SOLIDITY EVM CONTRACT TEST SUITES PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
