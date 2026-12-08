import { getCreate2Address, keccak256, encodePacked, type Address, type Hex } from "viem";
import { CHAINS, PAPERTRADE_MAINNET_CONTRACTS } from "./chains.js";

/**
 * Papertrade Session Key constants (Contract Set 2):
 * - Session key validity: 30 days
 * - Individual trade intent validity: 1 hour
 */
export const SESSION_KEY_TTL_SECONDS = 30 * 24 * 60 * 60;
export const TRADE_INTENT_TTL_SECONDS = 60 * 60;

export interface RegisterSessionKeyPayload {
  user: Address;
  sessionKey: Address;
  feeAddress: Address; // Approved Builder address in BuilderRegistry (earns 0.5% PnL)
  expiry: bigint;
  nonce: bigint;
}

export interface OpenPositionIntentPayload {
  user: Address;
  instrumentId: number; // 0 = BTC, 1 = ETH
  isLong: boolean;
  marginUsdc6: bigint;
  leverage: number;
  useQueuedBalance: boolean;
  deadline: bigint;
  nonce: bigint;
}

export interface ClosePositionIntentPayload {
  user: Address;
  positionId: bigint;
  deadline: bigint;
  nonce: bigint;
}

export interface WithdrawToCoreIntentPayload {
  user: Address;
  recipient: Address;
  amountUsdc6: bigint;
  destinationChainId: number;
  deadline: bigint;
  nonce: bigint;
}

/**
 * Builds the EIP-712 typed data for registering a Papertrade Session Key naming
 * the ElysiumPaper Bridge approved builder in `feeAddress`.
 */
export function buildRegisterSessionKeyTypedData(
  payload: RegisterSessionKeyPayload,
  chainId: number = CHAINS.hyperEvmMainnet.id,
  verifyingContract: Address = PAPERTRADE_MAINNET_CONTRACTS.sessionKeyManager
) {
  return {
    domain: {
      name: "PapertradeSessionKeyManager",
      version: "2",
      chainId,
      verifyingContract
    },
    types: {
      RegisterSessionKey: [
        { name: "user", type: "address" },
        { name: "sessionKey", type: "address" },
        { name: "feeAddress", type: "address" },
        { name: "expiry", type: "uint64" },
        { name: "nonce", type: "uint256" }
      ]
    },
    primaryType: "RegisterSessionKey" as const,
    message: {
      user: payload.user,
      sessionKey: payload.sessionKey,
      feeAddress: payload.feeAddress,
      expiry: payload.expiry,
      nonce: payload.nonce
    }
  };
}

export function buildOpenPositionTypedData(
  payload: OpenPositionIntentPayload,
  chainId: number = CHAINS.hyperEvmMainnet.id,
  verifyingContract: Address = PAPERTRADE_MAINNET_CONTRACTS.exchange
) {
  return {
    domain: {
      name: "PapertradeExchange",
      version: "2",
      chainId,
      verifyingContract
    },
    types: {
      OpenPosition: [
        { name: "user", type: "address" },
        { name: "instrumentId", type: "uint32" },
        { name: "isLong", type: "bool" },
        { name: "marginUsdc6", type: "uint128" },
        { name: "leverage", type: "uint16" },
        { name: "useQueuedBalance", type: "bool" },
        { name: "deadline", type: "uint64" },
        { name: "nonce", type: "uint256" }
      ]
    },
    primaryType: "OpenPosition" as const,
    message: payload
  };
}

export function buildClosePositionTypedData(
  payload: ClosePositionIntentPayload,
  chainId: number = CHAINS.hyperEvmMainnet.id,
  verifyingContract: Address = PAPERTRADE_MAINNET_CONTRACTS.exchange
) {
  return {
    domain: {
      name: "PapertradeExchange",
      version: "2",
      chainId,
      verifyingContract
    },
    types: {
      ClosePosition: [
        { name: "user", type: "address" },
        { name: "positionId", type: "uint64" },
        { name: "deadline", type: "uint64" },
        { name: "nonce", type: "uint256" }
      ]
    },
    primaryType: "ClosePosition" as const,
    message: payload
  };
}

export function buildWithdrawToCoreTypedData(
  payload: WithdrawToCoreIntentPayload,
  chainId: number = CHAINS.hyperEvmMainnet.id,
  verifyingContract: Address = PAPERTRADE_MAINNET_CONTRACTS.exchange
) {
  return {
    domain: {
      name: "PapertradeExchange",
      version: "2",
      chainId,
      verifyingContract
    },
    types: {
      WithdrawToCore: [
        { name: "user", type: "address" },
        { name: "recipient", type: "address" },
        { name: "amountUsdc6", type: "uint128" },
        { name: "destinationChainId", type: "uint256" },
        { name: "deadline", type: "uint64" },
        { name: "nonce", type: "uint256" }
      ]
    },
    primaryType: "WithdrawToCore" as const,
    message: payload
  };
}

/**
 * Computes a deterministic CREATE2 deposit proxy address from DepositProxyFactory,
 * user wallet salt, and proxy initCodeHash.
 * Production callers can also call `DepositProxyFactory.computeProxyAddress(user)` on HyperEVM.
 */
export function deriveCreate2DepositProxy(
  userAddress: Address,
  initCodeHash: Hex,
  factoryAddress: Address = PAPERTRADE_MAINNET_CONTRACTS.depositProxyFactory
): Address {
  const salt = keccak256(encodePacked(["address"], [userAddress]));
  return getCreate2Address({
    from: factoryAddress,
    salt,
    bytecodeHash: initCodeHash
  });
}
