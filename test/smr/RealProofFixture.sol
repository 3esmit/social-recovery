// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {SecretMultisigRecovery} from "../../src/SecretMultisigRecovery.sol";
import {SMRDemoAccount} from "../../src/demo/SMRDemoAccount.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {SMRVerifier} from "../../src/verifiers/SMRVerifier.sol";

abstract contract RealProofFixture {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant VERIFIER_DEPLOYER = address(0xDE0200);
    address private constant ACCOUNT_DEPLOYER = address(0xDE0100);
    address internal generatedVerifier;
    SMRVerifier internal adapter;
    SecretMultisigRecovery internal module;
    SMRDemoAccount internal host;

    function setUp() public virtual {
        string memory json = _fixture();
        _deployFixture(json);
        _installPolicy(_policy(json));
    }

    function _deployFixture(string memory json) internal {
        VM.chainId(VM.parseJsonUint(json, ".chainId"));
        _deployVerifier();
        // forge-lint: disable-next-line(unsafe-cheatcode)
        bytes32 keyId = sha256(VM.readFileBinary("circuits/recovery/artifacts/vk"));
        VM.setNonce(ACCOUNT_DEPLOYER, 1);
        VM.startPrank(ACCOUNT_DEPLOYER);
        module = new SecretMultisigRecovery(address(adapter), keyId, 1 days);
        host = new SMRDemoAccount(address(this));
        SMRDemoAccount guardianWallet = new SMRDemoAccount(VM.addr(2)); // Public fixture key.
        VM.stopPrank();

        VM.assertEq(address(module), VM.parseJsonAddress(json, ".module"));
        VM.assertEq(address(host), VM.parseJsonAddress(json, ".account"));
        VM.assertEq(address(guardianWallet), VM.parseJsonAddress(json, ".guardianWallet"));
    }

    function _policy(string memory json) internal pure returns (SMR.Policy memory) {
        return SMR.Policy({
            commitment: VM.parseJsonBytes32(json, ".commitment"), salt: bytes16(VM.parseJsonBytes(json, ".salt"))
        });
    }

    function _installPolicy(SMR.Policy memory policy) internal {
        host.installModule(2, address(module), abi.encode(policy));
        _activatePolicy(policy);
    }

    function _activatePolicy(SMR.Policy memory policy) internal {
        (uint64 epoch,, uint48 activateAfter) = module.pendingPolicyOf(address(host));
        VM.warp(activateAfter);
        module.activatePolicy(address(host), epoch, policy);
    }

    function _deployVerifier() private {
        // Load the separately compiled 0.8.30 artifact and execute its real constructor.
        bytes memory code = VM.getCode("HonkVerifier.sol:HonkVerifier");
        address generated;
        VM.setNonce(VERIFIER_DEPLOYER, 1);
        VM.startPrank(VERIFIER_DEPLOYER);
        assembly ("memory-safe") {
            generated := create(0, add(code, 32), mload(code))
        }
        require(generated.code.length > 0, "generated verifier deployment failed");
        generatedVerifier = generated;
        adapter = new SMRVerifier(generated);
        VM.stopPrank();
    }

    function _fixture() internal view returns (string memory) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        return VM.readFile("test/fixtures/smr-recovery.json");
    }

    function _proof(string memory json) internal pure returns (bytes memory) {
        return VM.parseJsonBytes(json, ".proof");
    }

    function _publicInputs(string memory json) internal pure returns (uint256[10] memory limbs) {
        uint256[] memory inputs = VM.parseJsonUintArray(json, ".publicInputs");
        VM.assertEq(inputs.length, limbs.length);
        for (uint256 i; i < limbs.length; ++i) {
            limbs[i] = inputs[i];
        }
    }

    function _request(string memory json) internal pure returns (SMR.Recovery memory) {
        bytes memory encoded = VM.parseJsonType(
            json,
            ".request",
            "Recovery(address account,uint64 epoch,uint64 nonce,address newOwner,bytes32 nextCommitment,bytes16 nextSalt,uint48 validUntil)"
        );
        return abi.decode(encoded, (SMR.Recovery));
    }

    function _approvals(string memory json) internal pure returns (SMR.Approval[] memory) {
        bytes memory encoded =
            VM.parseJsonTypeArray(json, ".approvals", "Approval(uint8 kind,address signer,bytes signature)");
        return abi.decode(encoded, (SMR.Approval[]));
    }
}
