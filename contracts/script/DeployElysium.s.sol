// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {ElysiumFastBridge} from "../src/ElysiumFastBridge.sol";
import {ConditionalOrderRegistry} from "../src/ConditionalOrderRegistry.sol";
import {BuilderFeeTracker} from "../src/BuilderFeeTracker.sol";

/// @notice Minimal Foundry cheatcode interface (no external forge-std submodule required).
interface Vm {
    function envUint(string calldata key) external view returns (uint256);
    function envOr(string calldata key, address defaultValue) external view returns (address);
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

/// @title DeployElysium
/// @notice Deploys the full EPB contract suite on Elysium Testnet (99801) or Mainnet (99901).
/// @dev Run with:
///      forge script script/DeployElysium.s.sol:DeployElysium --rpc-url elysium_testnet --broadcast
contract DeployElysium {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run()
        external
        returns (
            address usdcAddr,
            ElysiumFastBridge bridge,
            ConditionalOrderRegistry registry,
            BuilderFeeTracker tracker
        )
    {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address existingUsdc = vm.envOr("ELYSIUM_USDC_ADDRESS", address(0));
        address attestor = vm.envOr("ATTESTOR_ADDRESS", msg.sender);
        address feeRecipient = vm.envOr("FEE_RECIPIENT_ADDRESS", msg.sender);
        address keeper = vm.envOr("KEEPER_ADDRESS", msg.sender);
        address ptBuilder = vm.envOr("PAPERTRADE_BUILDER_ADDRESS", msg.sender);

        vm.startBroadcast(deployerKey);

        if (existingUsdc == address(0)) {
            // Testnet mode: deploy MockUSDC
            usdcAddr = address(new MockUSDC());
        } else {
            usdcAddr = existingUsdc;
        }

        // 20% protocol share of solver fee, 1,000 USDC minimum solver bond on testnet
        bridge = new ElysiumFastBridge(usdcAddr, attestor, feeRecipient, 2000, 1_000e6);
        registry = new ConditionalOrderRegistry(keeper);
        tracker = new BuilderFeeTracker(ptBuilder, keeper);

        vm.stopBroadcast();
    }
}
