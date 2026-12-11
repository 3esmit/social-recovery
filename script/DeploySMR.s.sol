// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Script} from "forge-std/Script.sol";
import {SecretMultisigRecovery} from "../src/SecretMultisigRecovery.sol";
import {SMRDemoAccount} from "../src/demo/SMRDemoAccount.sol";
import {SMRVerifier} from "../src/verifiers/SMRVerifier.sol";
import {MockENS} from "../test/mocks/MockENS.sol";
import {MockResolver} from "../test/mocks/MockResolver.sol";

/// @notice Deploy the public local demo on Anvil and publish its enrollment trust anchor.
contract DeploySMR is Script {
    // Public accounts #0 and #3 of Anvil's default test mnemonic.
    address private constant OWNER = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    address private constant CAROL = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;
    uint48 private constant DELAY = 1 days;
    string private constant MANIFEST = "app/public/deployments/31337.manifest.json";

    struct Deployment {
        address generated;
        address verifier;
        address module;
        address host;
        address ens;
        address resolver;
    }

    function run() external {
        require(block.chainid == 31337, "Local demo requires chain ID 31337");
        // The input path and the output manifest path below are fixed in this script.
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory suite = vm.readFile("circuits/recovery/manifest.json");
        bytes32 keyId = sha256(vm.readFileBinary("circuits/recovery/artifacts/vk"));
        require(keyId == vm.parseJsonBytes32(suite, ".verificationKey.moduleKeyId"), "Verification key mismatch");
        // Load the independent Solidity 0.8.30 build without changing the module compiler.
        bytes memory code = vm.getCode("HonkVerifier.sol:HonkVerifier");
        Deployment memory deployed;
        vm.startBroadcast(OWNER);
        address generated;
        assembly ("memory-safe") {
            generated := create(0, add(code, 32), mload(code))
        }
        require(
            generated.codehash == vm.parseJsonBytes32(suite, ".deployment.generatedVerifier.runtimeCodeKeccak256"),
            "Generated verifier does not match the pinned suite"
        );
        deployed.generated = generated;
        deployed.verifier = address(new SMRVerifier(generated));
        deployed.module = address(new SecretMultisigRecovery(deployed.verifier, keyId, DELAY));
        deployed.host = address(new SMRDemoAccount(OWNER));
        MockENS ens = new MockENS();
        MockResolver resolver = new MockResolver();
        bytes32 ethNode = keccak256(abi.encode(bytes32(0), keccak256("eth")));
        bytes32 carolNode = keccak256(abi.encode(ethNode, keccak256("carol")));
        ens.setResolver(carolNode, address(resolver));
        resolver.setAddr(carolNode, CAROL);
        deployed.ens = address(ens);
        deployed.resolver = address(resolver);
        vm.stopBroadcast();
        _publish(deployed, suite);
    }

    function _addContract(string memory name, address instance) private {
        vm.serializeAddress(name, "address", instance);
        vm.serializeUint(name, "runtimeBytes", instance.code.length);
        string memory record = vm.serializeBytes32(name, "runtimeCodeKeccak256", instance.codehash);
        vm.serializeString("deployment", name, record);
    }

    function _publish(Deployment memory deployed, string memory suite) private {
        _addContract("generatedVerifier", deployed.generated);
        _addContract("adapter", deployed.verifier);
        _addContract("module", deployed.module);
        _addContract("host", deployed.host);
        vm.serializeString("deployment", "network", "Local Anvil demo");
        string memory deployment = vm.serializeUint("deployment", "chainId", block.chainid);
        vm.writeJson(suite, MANIFEST);
        vm.writeJson(deployment, MANIFEST, ".deployment");

        string memory config = "discovery";
        vm.serializeString(config, "profile", "smr-v1");
        vm.serializeUint(config, "chainId", block.chainid);
        vm.serializeUint(config, "delay", DELAY);
        vm.serializeAddress(config, "module", deployed.module);
        vm.serializeAddress(config, "account", deployed.host);
        vm.serializeAddress(config, "verifier", deployed.verifier);
        vm.serializeAddress(config, "generatedVerifier", deployed.generated);
        vm.serializeAddress(config, "owner", OWNER);
        vm.serializeAddress(config, "ensRegistry", deployed.ens);
        vm.serializeAddress(config, "ensResolver", deployed.resolver);
        vm.serializeString(config, "manifestUrl", "/deployments/31337.manifest.json");
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory discovery = vm.serializeBytes32(config, "manifestDigest", sha256(bytes(vm.readFile(MANIFEST))));
        vm.writeJson(discovery, "app/public/deployments/31337.json");
    }
}
