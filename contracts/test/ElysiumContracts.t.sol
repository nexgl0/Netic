// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {ElysiumFastBridge} from "../src/ElysiumFastBridge.sol";
import {ConditionalOrderRegistry} from "../src/ConditionalOrderRegistry.sol";
import {BuilderFeeTracker} from "../src/BuilderFeeTracker.sol";

interface Vm {
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function warp(uint256) external;
    function expectRevert(bytes4) external;
}

/// @title ElysiumContractsTest
/// @notice Zero-dependency Foundry test suite (`forge test`) covering ElysiumFastBridge,
///         ConditionalOrderRegistry, and BuilderFeeTracker security invariants.
contract ElysiumContractsTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    MockUSDC internal usdc;
    ElysiumFastBridge internal bridge;
    ConditionalOrderRegistry internal registry;
    BuilderFeeTracker internal tracker;

    address internal attestor = address(0xA11E);
    address internal feeRecipient = address(0xFEE1);
    address internal solver = address(0x5017);
    address internal keeper = address(0x6EE9);
    address internal trader = address(0x7AAD);
    address internal depositProxy = address(0xC2EA);

    function setUp() public {
        vm.warp(1_760_000_000);
        usdc = new MockUSDC();
        bridge = new ElysiumFastBridge(address(usdc), attestor, feeRecipient, 2000, 1_000e6);
        registry = new ConditionalOrderRegistry(keeper);
        tracker = new BuilderFeeTracker(address(0xB01D), keeper);

        usdc.mint(trader, 50_000e6);
        usdc.mint(solver, 50_000e6);

        bridge.setSolverApproved(solver, true);
        vm.startPrank(solver);
        usdc.approve(address(bridge), type(uint256).max);
        bridge.depositSolverBond(5_000e6);
        vm.stopPrank();
    }

    function test_FastBridgeRequestAndConfirmFill() public {
        vm.startPrank(trader);
        usdc.approve(address(bridge), 1_000e6);
        uint64 deadline = uint64(block.timestamp + 300);
        uint256 orderId = bridge.requestBridgeToPapertrade(1_000e6, depositProxy, 20, deadline);
        vm.stopPrank();

        require(orderId == 1, "orderId");
        require(bridge.totalEscrowed() == 1_000e6, "escrowed");

        bytes32 txHash = keccak256("hypercore-fill-1");
        vm.prank(attestor);
        bridge.confirmFill(orderId, solver, 15, txHash);

        // 1000 USDC * 15 bps = 1.50 USDC total fee -> 20% protocol share = 0.30 USDC
        require(bridge.accruedProtocolFees() == 300_000, "protocolFee");
        require(bridge.totalEscrowed() == 0, "escrow cleared");
        require(usdc.balanceOf(solver) == 45_000e6 + 999_700_000, "solver payout");

        // Replay protection
        vm.prank(attestor);
        vm.expectRevert(ElysiumFastBridge.OrderNotPending.selector);
        bridge.confirmFill(orderId, solver, 15, txHash);
    }

    function test_FastBridgeRefundAfterExpiry() public {
        vm.startPrank(trader);
        usdc.approve(address(bridge), 500e6);
        uint64 deadline = uint64(block.timestamp + 120);
        uint256 orderId = bridge.requestBridgeToPapertrade(500e6, depositProxy, 20, deadline);
        vm.stopPrank();

        // Cannot refund before expiry
        vm.expectRevert(ElysiumFastBridge.OrderNotExpired.selector);
        bridge.refundExpired(orderId);

        // Even when paused, refundExpired succeeds after deadline
        bridge.setPaused(true);
        vm.warp(deadline + 1);
        bridge.refundExpired(orderId);
        require(usdc.balanceOf(trader) == 50_000e6, "full refund");
    }

    function test_ConditionalOrderRejectsStopLossInsideBustZone() public {
        vm.startPrank(trader);
        uint64 expiry = uint64(block.timestamp + 3600);

        // Long BTC with bust price $99,948 -> SL at $99,940 must revert!
        vm.expectRevert(ConditionalOrderRegistry.StopLossInsideBustZone.selector);
        registry.createOrder(
            0,
            true,
            ConditionalOrderRegistry.OrderType.STOP_LOSS,
            42,
            99_940_00000000,
            99_948_00000000,
            0,
            0,
            0,
            expiry
        );

        // Valid bracket order: TP $101,000 / SL $99,960 (safely above $99,948 bust)
        (uint256 tpId, uint256 slId) = registry.createBracketOrder(
            0, true, 42, 101_000_00000000, 99_960_00000000, 99_948_00000000, expiry
        );
        vm.stopPrank();

        require(tpId == 1 && slId == 2, "bracket ids");
        require(registry.totalActiveOrders() == 2, "active count");

        vm.prank(keeper);
        vm.expectRevert(ConditionalOrderRegistry.TriggerConditionNotMet.selector);
        registry.markExecuted(slId, 99_961_00000000, keccak256("pt-close-premature"));

        vm.prank(keeper);
        registry.markExecuted(slId, 99_959_00000000, keccak256("pt-close-tx"));
        require(registry.totalExecutedOrders() == 1, "executed count");
    }

    function test_BuilderFeeTrackerAttributionAndTiers() public {
        vm.startPrank(keeper);
        // Winning trade: $200k notional, +$2,000 PnL -> 0.5% = $10 builder fee
        tracker.recordSettledTrade(keccak256("s1"), trader, 0, 200_000e6, 2_000e6, false, true);
        // Liquidation: 0 builder fee
        tracker.recordSettledTrade(keccak256("s2"), trader, 0, 100_000e6, -100e6, true, true);
        vm.stopPrank();

        require(tracker.globalEstimatedBuilderFeesUsd6() == 10e6, "builder fee");
        require(
            tracker.getTraderTier(trader) == BuilderFeeTracker.Tier.SILVER,
            "silver tier at $300k notional"
        );
    }
}
