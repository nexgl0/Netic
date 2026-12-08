export const ELYSIUM_FAST_BRIDGE_ABI = [
  {
    type: "function",
    name: "requestBridgeToPapertrade",
    stateMutability: "nonpayable",
    inputs: [
      { name: "grossAmount", type: "uint128" },
      { name: "hyperCoreDepositProxy", type: "address" },
      { name: "maxFeeBps", type: "uint16" },
      { name: "deadline", type: "uint64" }
    ],
    outputs: [{ name: "orderId", type: "uint256" }]
  },
  {
    type: "function",
    name: "confirmFill",
    stateMutability: "nonpayable",
    inputs: [
      { name: "orderId", type: "uint256" },
      { name: "solver", type: "address" },
      { name: "actualFeeBps", type: "uint16" },
      { name: "hyperCoreTxHash", type: "bytes32" }
    ],
    outputs: []
  },
  {
    type: "function",
    name: "refundExpired",
    stateMutability: "nonpayable",
    inputs: [{ name: "orderId", type: "uint256" }],
    outputs: []
  },
  {
    type: "function",
    name: "quoteMinNetOutput",
    stateMutability: "pure",
    inputs: [
      { name: "grossAmount", type: "uint256" },
      { name: "feeBps", type: "uint16" }
    ],
    outputs: [{ name: "", type: "uint256" }]
  },
  {
    type: "function",
    name: "getOrder",
    stateMutability: "view",
    inputs: [{ name: "orderId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "user", type: "address" },
          { name: "hyperCoreDepositProxy", type: "address" },
          { name: "grossAmount", type: "uint128" },
          { name: "createdAt", type: "uint64" },
          { name: "deadline", type: "uint64" },
          { name: "maxFeeBps", type: "uint16" },
          { name: "status", type: "uint8" },
          { name: "filledBy", type: "address" },
          { name: "hyperCoreTxHash", type: "bytes32" }
        ]
      }
    ]
  },
  {
    type: "event",
    name: "BridgeRequested",
    inputs: [
      { name: "orderId", type: "uint256", indexed: true },
      { name: "user", type: "address", indexed: true },
      { name: "hyperCoreDepositProxy", type: "address", indexed: true },
      { name: "grossAmount", type: "uint256", indexed: false },
      { name: "maxFeeBps", type: "uint16", indexed: false },
      { name: "deadline", type: "uint64", indexed: false }
    ]
  },
  {
    type: "event",
    name: "BridgeFilled",
    inputs: [
      { name: "orderId", type: "uint256", indexed: true },
      { name: "solver", type: "address", indexed: true },
      { name: "user", type: "address", indexed: true },
      { name: "solverPayout", type: "uint256", indexed: false },
      { name: "protocolFee", type: "uint256", indexed: false },
      { name: "actualFeeBps", type: "uint16", indexed: false },
      { name: "hyperCoreTxHash", type: "bytes32", indexed: false }
    ]
  }
] as const;

export const CONDITIONAL_ORDER_REGISTRY_ABI = [
  {
    type: "function",
    name: "createOrder",
    stateMutability: "nonpayable",
    inputs: [
      { name: "marketId", type: "uint32" },
      { name: "isLong", type: "bool" },
      { name: "orderType", type: "uint8" },
      { name: "positionId", type: "uint64" },
      { name: "triggerPriceE8", type: "uint128" },
      { name: "bustPriceE8", type: "uint128" },
      { name: "marginUsdc", type: "uint128" },
      { name: "leverage", type: "uint16" },
      { name: "trailingBps", type: "uint16" },
      { name: "expiry", type: "uint64" }
    ],
    outputs: [{ name: "orderId", type: "uint256" }]
  },
  {
    type: "function",
    name: "createBracketOrder",
    stateMutability: "nonpayable",
    inputs: [
      { name: "marketId", type: "uint32" },
      { name: "isLong", type: "bool" },
      { name: "positionId", type: "uint64" },
      { name: "takeProfitPriceE8", type: "uint128" },
      { name: "stopLossPriceE8", type: "uint128" },
      { name: "bustPriceE8", type: "uint128" },
      { name: "expiry", type: "uint64" }
    ],
    outputs: [
      { name: "tpOrderId", type: "uint256" },
      { name: "slOrderId", type: "uint256" }
    ]
  },
  {
    type: "function",
    name: "cancelOrder",
    stateMutability: "nonpayable",
    inputs: [{ name: "orderId", type: "uint256" }],
    outputs: []
  },
  {
    type: "function",
    name: "batchCancelOrders",
    stateMutability: "nonpayable",
    inputs: [{ name: "orderIds", type: "uint256[]" }],
    outputs: []
  },
  {
    type: "function",
    name: "markExecuted",
    stateMutability: "nonpayable",
    inputs: [
      { name: "orderId", type: "uint256" },
      { name: "executionPriceE8", type: "uint128" },
      { name: "papertradeTxHash", type: "bytes32" }
    ],
    outputs: []
  },
  {
    type: "event",
    name: "OrderCreated",
    inputs: [
      { name: "orderId", type: "uint256", indexed: true },
      { name: "user", type: "address", indexed: true },
      { name: "marketId", type: "uint32", indexed: true },
      { name: "orderType", type: "uint8", indexed: false },
      { name: "isLong", type: "bool", indexed: false },
      { name: "positionId", type: "uint64", indexed: false },
      { name: "triggerPriceE8", type: "uint128", indexed: false },
      { name: "expiry", type: "uint64", indexed: false }
    ]
  },
  {
    type: "event",
    name: "OrderCancelled",
    inputs: [
      { name: "orderId", type: "uint256", indexed: true },
      { name: "user", type: "address", indexed: true }
    ]
  },
  {
    type: "event",
    name: "OrderExecuted",
    inputs: [
      { name: "orderId", type: "uint256", indexed: true },
      { name: "user", type: "address", indexed: true },
      { name: "keeper", type: "address", indexed: true },
      { name: "executionPriceE8", type: "uint128", indexed: false },
      { name: "papertradeTxHash", type: "bytes32", indexed: false }
    ]
  }
] as const;

export const PAPERTRADE_READ_ABI = [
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
  },
  {
    type: "function",
    name: "lpBankrollAvailable",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }]
  },
  {
    type: "function",
    name: "pendingReward",
    stateMutability: "view",
    inputs: [{ name: "staker", type: "address" }],
    outputs: [{ name: "", type: "uint256" }]
  }
] as const;

export const PAPERTRADE_BUILDER_REGISTRY_ABI = [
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
  },
  {
    type: "function",
    name: "builderFeeBps",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }]
  }
] as const;

export const PAPERTRADE_DEPOSIT_PROXY_FACTORY_ABI = [
  {
    type: "function",
    name: "computeProxyAddress",
    stateMutability: "view",
    inputs: [{ name: "user", type: "address" }],
    outputs: [{ name: "", type: "address" }]
  },
  {
    type: "function",
    name: "getProxy",
    stateMutability: "view",
    inputs: [{ name: "user", type: "address" }],
    outputs: [{ name: "", type: "address" }]
  }
] as const;
