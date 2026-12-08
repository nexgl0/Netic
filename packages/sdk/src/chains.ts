export type NetworkMode = "testnet" | "mainnet";

export interface ChainConfig {
  id: number;
  hexId: `0x${string}`;
  name: string;
  rpcUrl: string;
  explorerUrl: string;
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: 18;
  };
  blockTimeMs: number;
  gasThroughputLabel: string;
}

export const CHAINS = {
  elysiumMainnet: {
    id: 99901,
    hexId: "0x1863d",
    name: "Elysium",
    rpcUrl: "https://rpc.elysium.kinetiq.xyz",
    explorerUrl: "https://elysium.kinetiq.xyz/explorer",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    blockTimeMs: 100,
    gasThroughputLabel: "~300 Mgas/s"
  },
  elysiumTestnet: {
    id: 99801,
    hexId: "0x185d9",
    name: "Elysium Testnet",
    rpcUrl: "https://testnet-rpc.elysium.kinetiq.xyz",
    explorerUrl: "https://testnet.elysium.kinetiq.xyz",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    blockTimeMs: 100,
    gasThroughputLabel: "~300 Mgas/s"
  },
  hyperEvmMainnet: {
    id: 999,
    hexId: "0x3e7",
    name: "HyperEVM",
    rpcUrl: "https://rpc.hyperliquid.xyz/evm",
    explorerUrl: "https://hyperevmscan.io",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    blockTimeMs: 1000,
    gasThroughputLabel: "3M gas/s (small) | 30M gas/min (big)"
  },
  hyperEvmTestnet: {
    id: 998,
    hexId: "0x3e6",
    name: "HyperEVM Testnet",
    rpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
    explorerUrl: "https://testnet.purrsec.com",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    blockTimeMs: 1000,
    gasThroughputLabel: "3M gas/s (small) | 30M gas/min (big)"
  }
} as const satisfies Record<string, ChainConfig>;

/**
 * Official Hyperliquid L1Read Precompiles & CoreWriter system addresses on HyperEVM.
 */
export const HYPERCORE_PRECOMPILES = {
  POSITIONS: "0x0000000000000000000000000000000000000800",
  SPOT_BALANCES: "0x0000000000000000000000000000000000000801",
  MARK_PX: "0x0000000000000000000000000000000000000806",
  ORACLE_PX: "0x0000000000000000000000000000000000000807",
  SPOT_PX: "0x0000000000000000000000000000000000000808",
  L1_BLOCK_NUMBER: "0x0000000000000000000000000000000000000809",
  BBO: "0x000000000000000000000000000000000000080e",
  CORE_WRITER: "0x3333333333333333333333333333333333333333",
  HYPE_SYSTEM_ADDRESS: "0x2222222222222222222222222222222222222222"
} as const;

/**
 * Official Papertrade Contract Set 2 addresses on HyperEVM Mainnet (Chain 999).
 * Source: https://docs.papertrade.xyz/dev/contract-addresses/
 */
export const PAPERTRADE_MAINNET_CONTRACTS = {
  exchange: "0x6cd5661646289FB6E65EA5C032310fDEd797D0a2",
  exchangeImplementationSet2: "0x0A44049dBbb6b4762a6ba37aa0f7548c0B4A3723",
  batchExecutor: "0x233Ff29b239abc1D7748605dA9b205C3e008626E",
  priceOracle: "0xa9B4c7b7Ca5835652d81E25739c870D49F39cC2e",
  sessionKeyManager: "0x8326Eb8896e358717f10502Ec73CE8D28E37B108",
  builderRegistry: "0xFdc6550436Dd75Ce8a0B145f935B7D3A64F53248",
  depositProxyFactory: "0x1629b7D46bef6E13FF754174FC9F32dEa309b38F",
  paperToken: "0xe40f17915DAa230324030003A197cdAEf2261C0e",
  paperStaking: "0xAAd6c7b0CC3014FC80FfEDAe0Ed7Ce5967b0F016",
  paperTokenomics: "0x75174549dbBD44497D31a47E2E2D7406408d63D9",
  usdc: "0xb88339CB7199b77E23DB6E890353E22632Ba630f",
  timelock: "0xB915Fa41e824D6aA31BB833Ee81220C0F2c8EA0F",
  multisig: "0x696292762fD5AC3677a45EdBe54EAECE4194d1F6"
} as const;

/**
 * Official verified core & Netic deployed contracts on Elysium Mainnet (Chain 99901).
 */
export const ELYSIUM_MAINNET_CONTRACTS = {
  usdc: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
  whype: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
  fastBridge: "0xa3dea8d18052f0e0f3f4ccb28ab9acc77af3895c",
  conditionalOrderRegistry: "0xfed336e864f0be654c834d4a05715b1454a12ff1",
  builderFeeTracker: "0x49207c97cc9592c9ce06678b4e6f79f63c59325b"
} as const;

export const HYPERLIQUID_ENDPOINTS = {
  mainnet: {
    info: "https://api.hyperliquid.xyz/info",
    exchange: "https://api.hyperliquid.xyz/exchange",
    ws: "wss://api.hyperliquid.xyz/ws"
  },
  testnet: {
    info: "https://api.hyperliquid-testnet.xyz/info",
    exchange: "https://api.hyperliquid-testnet.xyz/exchange",
    ws: "wss://api.hyperliquid-testnet.xyz/ws"
  }
} as const;

export type MarketSymbol = "BTC" | "ETH";

export interface PapertradeMarketConfig {
  id: number; // HyperCore asset index on chain 999
  symbol: MarketSymbol;
  name: string;
  maxLeverage: number;
  maxNotionalUsd: number;
  baseRate: number;
  rateMultiplier: number;
  referenceNotionalUsd: number;
  positionMultiplier: number;
}

/**
 * Exact Contract Set 2 launch market parameters from https://docs.papertrade.xyz/how/asymmetric-impact/
 */
export const PAPERTRADE_MARKETS: Record<MarketSymbol, PapertradeMarketConfig> = {
  BTC: {
    id: 0,
    symbol: "BTC",
    name: "Bitcoin",
    maxLeverage: 1000,
    maxNotionalUsd: 10_000_000,
    baseRate: 0.1,
    rateMultiplier: 15_000,
    referenceNotionalUsd: 100_000,
    positionMultiplier: 814.598
  },
  ETH: {
    id: 1,
    symbol: "ETH",
    name: "Ethereum",
    maxLeverage: 1000,
    maxNotionalUsd: 10_000_000,
    baseRate: 0.1,
    rateMultiplier: 15_000,
    referenceNotionalUsd: 100_000,
    positionMultiplier: 483.979
  }
};
