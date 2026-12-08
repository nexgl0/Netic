// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ConditionalOrderRegistry
/// @notice 100ms on-chain Take-Profit, Stop-Loss, Limit Open, and Trailing-Stop order registry on
///         Elysium L2 (99801 / 99901) for positions executed on Papertrade (HyperEVM 999).
/// @dev Papertrade positions are discrete isolated slugs with no native on-chain TP/SL orders and
///      suffer a ~5 bps hard-bust liquidation buffer that forfeits 100% isolated margin.
///      Registering SL/TP triggers on Elysium provides verifiable, low-latency (~100ms) order
///      intent storage and enforces that Stop-Loss triggers stay safely outside Papertrade's bust price.
contract ConditionalOrderRegistry {
    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum OrderType {
        TAKE_PROFIT,
        STOP_LOSS,
        LIMIT_OPEN,
        TRAILING_STOP
    }

    enum OrderStatus {
        NONE,
        ACTIVE,
        EXECUTED,
        CANCELLED,
        EXPIRED
    }

    struct ConditionalOrder {
        address user;
        uint32 marketId; // 0 = BTC, 1 = ETH (matches HyperCore / Papertrade asset index)
        bool isLong;
        OrderType orderType;
        OrderStatus status;
        uint64 positionId; // 0 for LIMIT_OPEN
        uint128 triggerPriceE8; // 8-decimal USD price (e.g. 95000_00000000)
        uint128 bustPriceE8; // Papertrade hard-bust price guard (optional for TP/LIMIT_OPEN)
        uint128 marginUsdc; // Used for LIMIT_OPEN (6 decimals)
        uint16 leverage; // Used for LIMIT_OPEN (1..1000)
        uint16 trailingBps; // Used for TRAILING_STOP (1..5000)
        uint64 createdAt;
        uint64 expiry;
        uint128 executedPriceE8;
        bytes32 papertradeTxHash;
    }

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    uint16 public constant MAX_LEVERAGE = 1000;
    uint16 public constant MAX_TRAILING_BPS = 5000; // 50%

    address public owner;
    address public pendingOwner;
    uint256 public nextOrderId = 1;
    uint256 public totalActiveOrders;
    uint256 public totalExecutedOrders;

    mapping(address => bool) public approvedKeepers;
    mapping(uint256 => ConditionalOrder) public orders;
    mapping(address => uint256[]) private _userOrderIds;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event OrderCreated(
        uint256 indexed orderId,
        address indexed user,
        uint32 indexed marketId,
        OrderType orderType,
        bool isLong,
        uint64 positionId,
        uint128 triggerPriceE8,
        uint64 expiry
    );

    event OrderCancelled(uint256 indexed orderId, address indexed user);
    event OrderExecuted(
        uint256 indexed orderId,
        address indexed user,
        address indexed keeper,
        uint128 executionPriceE8,
        bytes32 papertradeTxHash
    );
    event OrderExpired(uint256 indexed orderId, address indexed user);
    event KeeperUpdated(address indexed keeper, bool approved);
    event OwnershipTransferStarted(address indexed currentOwner, address indexed newPendingOwner);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error Unauthorized();
    error ZeroAddress();
    error InvalidTriggerPrice();
    error TriggerConditionNotMet();
    error StopLossInsideBustZone();
    error InvalidExpiry();
    error InvalidLeverage();
    error InvalidMargin();
    error InvalidTrailingBps();
    error OrderNotActive();
    error OrderNotExpired();
    error ZeroTxHash();

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyKeeper() {
        if (!approvedKeepers[msg.sender]) revert Unauthorized();
        _;
    }

    constructor(address initialKeeper) {
        owner = msg.sender;
        if (initialKeeper != address(0)) {
            approvedKeepers[initialKeeper] = true;
            emit KeeperUpdated(initialKeeper, true);
        }
    }

    // -------------------------------------------------------------------------
    // User Order Management
    // -------------------------------------------------------------------------

    function createOrder(
        uint32 marketId,
        bool isLong,
        OrderType orderType,
        uint64 positionId,
        uint128 triggerPriceE8,
        uint128 bustPriceE8,
        uint128 marginUsdc,
        uint16 leverage,
        uint16 trailingBps,
        uint64 expiry
    ) public returns (uint256 orderId) {
        if (triggerPriceE8 == 0) revert InvalidTriggerPrice();
        if (expiry <= block.timestamp) revert InvalidExpiry();

        if (orderType == OrderType.LIMIT_OPEN) {
            if (marginUsdc == 0) revert InvalidMargin();
            if (leverage == 0 || leverage > MAX_LEVERAGE) revert InvalidLeverage();
        } else if (orderType == OrderType.STOP_LOSS && bustPriceE8 > 0) {
            // Enforce SL triggers strictly BEFORE Papertrade's hard-bust price
            if (isLong && triggerPriceE8 <= bustPriceE8) revert StopLossInsideBustZone();
            if (!isLong && triggerPriceE8 >= bustPriceE8) revert StopLossInsideBustZone();
        } else if (orderType == OrderType.TRAILING_STOP) {
            if (trailingBps == 0 || trailingBps > MAX_TRAILING_BPS) revert InvalidTrailingBps();
        }

        orderId = nextOrderId++;
        ConditionalOrder storage o = orders[orderId];
        o.user = msg.sender;
        o.marketId = marketId;
        o.isLong = isLong;
        o.orderType = orderType;
        o.status = OrderStatus.ACTIVE;
        o.positionId = positionId;
        o.triggerPriceE8 = triggerPriceE8;
        o.bustPriceE8 = bustPriceE8;
        o.marginUsdc = marginUsdc;
        o.leverage = leverage;
        o.trailingBps = trailingBps;
        o.createdAt = uint64(block.timestamp);
        o.expiry = expiry;

        _userOrderIds[msg.sender].push(orderId);
        totalActiveOrders++;

        emit OrderCreated(
            orderId, msg.sender, marketId, orderType, isLong, positionId, triggerPriceE8, expiry
        );
    }

    /// @notice Atomically creates both a Take-Profit and Stop-Loss order for an open Papertrade position.
    function createBracketOrder(
        uint32 marketId,
        bool isLong,
        uint64 positionId,
        uint128 takeProfitPriceE8,
        uint128 stopLossPriceE8,
        uint128 bustPriceE8,
        uint64 expiry
    ) external returns (uint256 tpOrderId, uint256 slOrderId) {
        if (isLong && takeProfitPriceE8 <= stopLossPriceE8) revert InvalidTriggerPrice();
        if (!isLong && takeProfitPriceE8 >= stopLossPriceE8) revert InvalidTriggerPrice();

        tpOrderId = createOrder(
            marketId,
            isLong,
            OrderType.TAKE_PROFIT,
            positionId,
            takeProfitPriceE8,
            bustPriceE8,
            0,
            0,
            0,
            expiry
        );

        slOrderId = createOrder(
            marketId,
            isLong,
            OrderType.STOP_LOSS,
            positionId,
            stopLossPriceE8,
            bustPriceE8,
            0,
            0,
            0,
            expiry
        );
    }

    function cancelOrder(uint256 orderId) public {
        ConditionalOrder storage order = orders[orderId];
        if (order.status != OrderStatus.ACTIVE) revert OrderNotActive();
        if (order.user != msg.sender) revert Unauthorized();

        order.status = OrderStatus.CANCELLED;
        totalActiveOrders--;

        emit OrderCancelled(orderId, msg.sender);
    }

    function batchCancelOrders(uint256[] calldata orderIds) external {
        uint256 len = orderIds.length;
        for (uint256 i = 0; i < len; i++) {
            cancelOrder(orderIds[i]);
        }
    }

    // -------------------------------------------------------------------------
    // Keeper Execution & Expiry Maintenance
    // -------------------------------------------------------------------------

    function markExecuted(uint256 orderId, uint128 executionPriceE8, bytes32 papertradeTxHash)
        external
        onlyKeeper
    {
        ConditionalOrder storage order = orders[orderId];
        if (order.status != OrderStatus.ACTIVE) revert OrderNotActive();
        if (block.timestamp > order.expiry) revert InvalidExpiry();
        if (executionPriceE8 == 0) revert InvalidTriggerPrice();
        if (papertradeTxHash == bytes32(0)) revert ZeroTxHash();

        // Enforce on-chain that reported execution price actually satisfies the order's trigger
        if (order.orderType == OrderType.TAKE_PROFIT) {
            if (order.isLong && executionPriceE8 < order.triggerPriceE8) {
                revert TriggerConditionNotMet();
            }
            if (!order.isLong && executionPriceE8 > order.triggerPriceE8) {
                revert TriggerConditionNotMet();
            }
        } else if (
            order.orderType == OrderType.STOP_LOSS || order.orderType == OrderType.LIMIT_OPEN
        ) {
            if (order.isLong && executionPriceE8 > order.triggerPriceE8) {
                revert TriggerConditionNotMet();
            }
            if (!order.isLong && executionPriceE8 < order.triggerPriceE8) {
                revert TriggerConditionNotMet();
            }
        }

        order.status = OrderStatus.EXECUTED;
        order.executedPriceE8 = executionPriceE8;
        order.papertradeTxHash = papertradeTxHash;
        totalActiveOrders--;
        totalExecutedOrders++;

        emit OrderExecuted(orderId, order.user, msg.sender, executionPriceE8, papertradeTxHash);
    }

    /// @notice Permissionlessly cleans up expired orders.
    function expireOrder(uint256 orderId) external {
        ConditionalOrder storage order = orders[orderId];
        if (order.status != OrderStatus.ACTIVE) revert OrderNotActive();
        if (block.timestamp <= order.expiry) revert OrderNotExpired();

        order.status = OrderStatus.EXPIRED;
        totalActiveOrders--;

        emit OrderExpired(orderId, order.user);
    }

    // -------------------------------------------------------------------------
    // Admin & Views
    // -------------------------------------------------------------------------

    function setKeeper(address keeper, bool approved) external onlyOwner {
        if (keeper == address(0)) revert ZeroAddress();
        approvedKeepers[keeper] = approved;
        emit KeeperUpdated(keeper, approved);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert Unauthorized();
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }

    function getOrder(uint256 orderId) external view returns (ConditionalOrder memory) {
        return orders[orderId];
    }

    function getUserOrderIds(address user) external view returns (uint256[] memory) {
        return _userOrderIds[user];
    }
}
