// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title BuilderFeeTracker
/// @notice On-chain attribution ledger on Elysium L2 tracking Papertrade Builder Code volume,
///         realized PnL, estimated 0.5% Papertrade builder fees, and trader rebate tiers.
contract BuilderFeeTracker {
    uint256 public constant BUILDER_FEE_BPS = 50; // 0.50% on Papertrade Contract Set 2
    uint256 public constant BPS_DENOMINATOR = 10_000;

    enum Tier {
        BRONZE,
        SILVER,
        GOLD,
        INSTITUTIONAL
    }

    struct TraderStats {
        uint256 totalNotionalUsd6;
        uint256 totalTrades;
        uint256 winningTrades;
        uint256 totalEstimatedBuilderFeeUsd6;
        uint256 totalPaperRebatePoints;
    }

    address public owner;
    address public pendingOwner;
    address public papertradeBuilderAddress;

    uint256 public globalNotionalUsd6;
    uint256 public globalTrades;
    uint256 public globalEstimatedBuilderFeesUsd6;

    mapping(address => bool) public reporters;
    mapping(address => TraderStats) public traderStats;
    mapping(bytes32 => bool) public recordedSettlements;

    event TradeAttributed(
        bytes32 indexed settlementId,
        address indexed trader,
        uint32 indexed marketId,
        uint256 notionalUsd6,
        int256 realizedPnlUsd6,
        uint256 estimatedBuilderFeeUsd6,
        bool wasLiquidation
    );
    event ReporterUpdated(address indexed reporter, bool approved);
    event PapertradeBuilderUpdated(address indexed builderAddress);
    event OwnershipTransferStarted(address indexed currentOwner, address indexed newPendingOwner);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    error Unauthorized();
    error ZeroAddress();
    error DuplicateSettlement();
    error ZeroSettlementId();

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyReporter() {
        if (!reporters[msg.sender]) revert Unauthorized();
        _;
    }

    constructor(address _papertradeBuilderAddress, address _initialReporter) {
        owner = msg.sender;
        papertradeBuilderAddress = _papertradeBuilderAddress;
        if (_initialReporter != address(0)) {
            reporters[_initialReporter] = true;
            emit ReporterUpdated(_initialReporter, true);
        }
    }

    /// @notice Records a settled Papertrade trade routed via this builder's session keys.
    /// @dev Per Papertrade Contract Set 2:
    ///      - Winning closes pay 0.5% builder fee out of trader profit.
    ///      - Losing closes pay 0.5% builder fee out of LP gain (only when queue is empty).
    ///      - Liquidations NEVER pay a builder fee.
    function recordSettledTrade(
        bytes32 settlementId,
        address trader,
        uint32 marketId,
        uint256 notionalUsd6,
        int256 realizedPnlUsd6,
        bool wasLiquidation,
        bool queueWasEmpty
    ) external onlyReporter {
        if (settlementId == bytes32(0)) revert ZeroSettlementId();
        if (trader == address(0)) revert ZeroAddress();
        if (recordedSettlements[settlementId]) revert DuplicateSettlement();

        recordedSettlements[settlementId] = true;

        uint256 absPnl;
        unchecked {
            absPnl = realizedPnlUsd6 >= 0 ? uint256(realizedPnlUsd6) : uint256(-realizedPnlUsd6);
        }
        uint256 estFee = 0;
        if (!wasLiquidation && queueWasEmpty && absPnl > 0) {
            estFee = (absPnl * BUILDER_FEE_BPS) / BPS_DENOMINATOR;
        }

        TraderStats storage st = traderStats[trader];
        st.totalNotionalUsd6 += notionalUsd6;
        st.totalTrades += 1;
        if (realizedPnlUsd6 > 0) {
            st.winningTrades += 1;
        }
        st.totalEstimatedBuilderFeeUsd6 += estFee;
        // 1 point per $100 notional routed through Elysium builder
        st.totalPaperRebatePoints += notionalUsd6 / 100e6;

        globalNotionalUsd6 += notionalUsd6;
        globalTrades += 1;
        globalEstimatedBuilderFeesUsd6 += estFee;

        emit TradeAttributed(
            settlementId, trader, marketId, notionalUsd6, realizedPnlUsd6, estFee, wasLiquidation
        );
    }

    function getTraderTier(address trader) external view returns (Tier) {
        uint256 vol = traderStats[trader].totalNotionalUsd6;
        if (vol >= 10_000_000e6) return Tier.INSTITUTIONAL; // >= $10M notional
        if (vol >= 1_000_000e6) return Tier.GOLD; // >= $1M notional
        if (vol >= 100_000e6) return Tier.SILVER; // >= $100k notional
        return Tier.BRONZE;
    }

    function setReporter(address reporter, bool approved) external onlyOwner {
        if (reporter == address(0)) revert ZeroAddress();
        reporters[reporter] = approved;
        emit ReporterUpdated(reporter, approved);
    }

    function setPapertradeBuilderAddress(address newBuilder) external onlyOwner {
        if (newBuilder == address(0)) revert ZeroAddress();
        papertradeBuilderAddress = newBuilder;
        emit PapertradeBuilderUpdated(newBuilder);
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
}
