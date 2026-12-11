// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Script} from "forge-std/Script.sol";
import {MultisigRecovery} from "../src/MultisigRecovery.sol";
import {MockAccount} from "../test/mocks/MockAccount.sol";
import {MockENS} from "../test/mocks/MockENS.sol";
import {MockResolver} from "../test/mocks/MockResolver.sol";

/// @dev Local demo host. Forward owner actions so the singleton sees the account as msg.sender.
contract DemoAccount is MockAccount {
    constructor(MultisigRecovery recovery, address owner_) MockAccount(recovery, owner_) {}

    function cancelRecoverySetup() external {
        if (msg.sender != owner) revert Unauthorized();
        RECOVERY.cancelSetup();
    }
}

contract DeployDemo is Script {
    // Public accounts #0 and #3 of Anvil's default test mnemonic.
    address private constant OWNER = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    address private constant CAROL = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;

    function run() external {
        require(block.chainid == 31337, "Demo requires chain ID 31337");
        bytes32 ethNode = keccak256(abi.encode(bytes32(0), keccak256("eth")));
        bytes32 carolNode = keccak256(abi.encode(ethNode, keccak256("carol")));

        vm.startBroadcast(OWNER);
        MockENS ens = new MockENS();
        MockResolver resolver = new MockResolver();
        ens.setResolver(carolNode, address(resolver));
        resolver.setAddr(carolNode, CAROL);
        MultisigRecovery recovery = new MultisigRecovery(ens);
        DemoAccount account = new DemoAccount(recovery, OWNER);
        vm.stopBroadcast();

        string memory manifest = "deployment";
        vm.serializeUint(manifest, "chainId", block.chainid);
        vm.serializeAddress(manifest, "owner", OWNER);
        vm.serializeAddress(manifest, "ensRegistry", address(ens));
        vm.serializeAddress(manifest, "ensResolver", address(resolver));
        vm.serializeAddress(manifest, "recoveryContract", address(recovery));
        vm.writeJson(vm.serializeAddress(manifest, "account", address(account)), "app/public/deployments/31337.json");
    }
}
