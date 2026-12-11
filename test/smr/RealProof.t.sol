// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {RealProofFixture} from "./RealProofFixture.sol";

contract RealProofTest is RealProofFixture {
    function testDeploymentMatchesManifest() public view {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory manifest = VM.readFile("circuits/recovery/manifest.json");
        VM.assertEq(module.verificationKeyId(), VM.parseJsonBytes32(manifest, ".verificationKey.moduleKeyId"));
        VM.assertEq(address(module), VM.parseJsonAddress(manifest, ".deployment.module.address"));
        VM.assertEq(address(adapter), VM.parseJsonAddress(manifest, ".deployment.adapter.address"));
        VM.assertEq(generatedVerifier, VM.parseJsonAddress(manifest, ".deployment.generatedVerifier.address"));
        VM.assertEq(
            generatedVerifier.codehash,
            VM.parseJsonBytes32(manifest, ".deployment.generatedVerifier.runtimeCodeKeccak256")
        );
        VM.assertEq(
            address(adapter).codehash, VM.parseJsonBytes32(manifest, ".deployment.adapter.runtimeCodeKeccak256")
        );
    }

    function testGenuineProofVerifies() public view {
        string memory json = _fixture();
        VM.assertTrue(adapter.verify(_proof(json), _publicInputs(json)));
    }

    function testScheduleAndFinalizeWithGenuineProof() public {
        string memory json = _fixture();
        SMR.Recovery memory request = _request(json);
        module.schedule(request, _approvals(json), VM.parseJsonBytes32(json, ".tag"), _proof(json));
        (bytes32 digest, uint48 earliest, uint48 latest) = module.pendingOf(address(host));
        VM.assertEq(digest, VM.parseJsonBytes32(json, ".digest"));
        VM.assertEq(earliest, block.timestamp + module.delay());
        VM.assertEq(latest, uint256(earliest) + 7 days);
        VM.assertEq(host.recoveryOwner(), address(this));
        VM.warp(earliest);
        module.finalize(request);
        VM.assertEq(host.recoveryOwner(), request.newOwner);
        VM.assertTrue(host.isModuleInstalled(2, address(module), ""));
        (uint64 epoch, uint64 nonce, SMR.Policy memory policy) = module.policyOf(address(host));
        VM.assertEq(epoch, request.epoch + 1);
        VM.assertEq(nonce, 0);
        VM.assertEq(policy.commitment, request.nextCommitment);
        VM.assertEq(policy.salt, request.nextSalt);
        (digest, earliest, latest) = module.pendingOf(address(host));
        VM.assertEq(digest, bytes32(0));
        VM.assertEq(earliest, 0);
        VM.assertEq(latest, 0);
    }

    function testTamperedProofCannotSchedule() public {
        string memory json = _fixture();
        bytes memory proof = _proof(json);
        // Change the first Libra sum scalar after the eight accumulator words and ten points.
        proof[28 * 32 + 31] ^= 0x01;
        _expectInvalidProof(json, VM.parseJsonBytes32(json, ".tag"), proof);
    }

    function testTamperedPublicLimbCannotVerifyOrSchedule() public {
        string memory json = _fixture();
        bytes memory proof = _proof(json);
        uint256[10] memory limbs = _publicInputs(json);
        // The final limb holds the low 128 bits of T.
        limbs[9] ^= 1;
        VM.assertFalse(adapter.verify(proof, limbs));
        _expectInvalidProof(json, VM.parseJsonBytes32(json, ".tag") ^ bytes32(uint256(1)), proof);
    }

    function _expectInvalidProof(string memory json, bytes32 tag, bytes memory proof) private {
        SMR.Recovery memory request = _request(json);
        SMR.Approval[] memory approvals = _approvals(json);
        VM.expectRevert(SMR.InvalidProof.selector);
        module.schedule(request, approvals, tag, proof);
        (, uint64 nonce,) = module.policyOf(address(host));
        (bytes32 digest,,) = module.pendingOf(address(host));
        VM.assertEq(nonce, 0);
        VM.assertEq(digest, bytes32(0));
    }
}
