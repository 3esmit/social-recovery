// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {SecretMultisigRecovery} from "../../src/SecretMultisigRecovery.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {SMRFixture} from "./SMRFixture.sol";

contract SMRPolicyTest is SMRFixture {
    function testDeploymentPinsVerifierKeyAndInclusiveDelayRange() public {
        bytes32 keyId = keccak256("policy test verification key");
        SecretMultisigRecovery shortest = new SecretMultisigRecovery(address(verifier), keyId, 1 days);
        assert(shortest.verifier() == address(verifier));
        assert(shortest.verificationKeyId() == keyId);
        assert(shortest.delay() == 1 days);
        assert(shortest.isModuleType(2));
        assert(!shortest.isModuleType(0) && !shortest.isModuleType(1) && !shortest.isModuleType(3));

        SecretMultisigRecovery longest = new SecretMultisigRecovery(address(verifier), keyId, 30 days);
        assert(longest.delay() == 30 days);
        VM.expectRevert(SMR.OutsideWindow.selector);
        new SecretMultisigRecovery(address(verifier), keyId, 1 days - 1);
        VM.expectRevert(SMR.OutsideWindow.selector);
        new SecretMultisigRecovery(address(verifier), keyId, 30 days + 1);
    }

    function testDeploymentRejectsMissingVerifierCodeOrKeyId() public {
        VM.expectRevert(SMR.InvalidProof.selector);
        new SecretMultisigRecovery(address(0), bytes32(uint256(1)), DELAY);
        VM.expectRevert(SMR.InvalidProof.selector);
        new SecretMultisigRecovery(address(0xCAFE), bytes32(uint256(1)), DELAY);
        VM.expectRevert(SMR.InvalidProof.selector);
        new SecretMultisigRecovery(address(verifier), bytes32(0), DELAY);
    }

    function testInstallWaitsUntilExactActivationSecond() public {
        SMR.Policy memory candidate = initialPolicy();
        uint48 ready = 100 days + DELAY;
        VM.warp(100 days);
        VM.expectEmit(address(module));
        emit SMR.PolicyChangeRequested(address(host), 1, candidate.commitment, candidate.salt, ready);
        _install();
        _assertPolicy(0, 0, SMR.Policy(0, 0));
        _assertProposal(1, candidate, ready);

        VM.warp(ready - 1);
        VM.expectRevert(SMR.OutsideWindow.selector);
        module.activatePolicy(address(host), 1, candidate);
        VM.warp(ready);
        VM.expectEmit(address(module));
        emit SMR.PolicyChanged(address(host), 1, candidate.commitment, candidate.salt);
        VM.prank(address(0xB07));
        module.activatePolicy(address(host), 1, candidate);
        _assertPolicy(1, 0, candidate);
        _assertProposal(0, SMR.Policy(0, 0), 0);
    }

    function testMatchingTupleRequiredToCancelBootstrapAndAnotherCanBeProposed() public {
        _install();
        SMR.Policy memory first = initialPolicy();
        SMR.Policy memory replacement = nextPolicy();

        VM.expectRevert(SMR.InvalidPolicy.selector);
        _manage(abi.encodeCall(SMR.cancelPolicyChange, (2, first)));
        VM.expectRevert(SMR.InvalidPolicy.selector);
        _manage(abi.encodeCall(SMR.cancelPolicyChange, (1, SMR.Policy(first.commitment, replacement.salt))));
        VM.expectRevert(SMR.InvalidPolicy.selector);
        _manage(abi.encodeCall(SMR.cancelPolicyChange, (1, SMR.Policy(replacement.commitment, first.salt))));

        VM.expectEmit(address(module));
        emit SMR.PolicyChangeCancelled(address(host), 1, first.commitment, first.salt);
        _manage(abi.encodeCall(SMR.cancelPolicyChange, (1, first)));
        _assertProposal(0, SMR.Policy(0, 0), 0);
        _assertPolicy(0, 0, SMR.Policy(0, 0));
        _manage(abi.encodeCall(SMR.replacePolicy, (replacement)));
        _activate();
        _assertPolicy(1, 0, replacement);
    }

    function testActivationMustMatchLatestCandidateAndTargetEpoch() public {
        VM.warp(100 days);
        _install();
        SMR.Policy memory replacement = nextPolicy();
        _manage(abi.encodeCall(SMR.replacePolicy, (replacement)));
        VM.warp(100 days + DELAY);

        VM.expectRevert(SMR.InvalidPolicy.selector);
        module.activatePolicy(address(host), 2, replacement);
        VM.expectRevert(SMR.InvalidPolicy.selector);
        module.activatePolicy(address(host), 1, initialPolicy());
        _assertProposal(1, replacement, 100 days + DELAY);
        module.activatePolicy(address(host), 1, replacement);
        _assertPolicy(1, 0, replacement);
    }

    function testReproposingSameCandidateRestartsDelayAndKeepsActiveNonce() public {
        _enroll();
        SMR.Policy memory candidate = nextPolicy();
        bytes memory propose = abi.encodeCall(SMR.replacePolicy, (candidate));
        VM.warp(200 days);
        _manage(propose);

        VM.expectEmit(address(module));
        emit SMR.ApprovalsInvalidated(address(host), 1, 1);
        _manage(abi.encodeCall(SMR.invalidateApprovals, ()));
        _assertProposal(2, candidate, 200 days + DELAY);
        VM.warp(201 days);
        uint48 ready = 201 days + DELAY;
        VM.expectEmit(address(module));
        emit SMR.PolicyChangeCancelled(address(host), 2, candidate.commitment, candidate.salt);
        VM.expectEmit(address(module));
        emit SMR.PolicyChangeRequested(address(host), 2, candidate.commitment, candidate.salt, ready);
        _manage(propose);
        _assertPolicy(1, 1, initialPolicy());
        _assertProposal(2, candidate, ready);

        VM.warp(200 days + DELAY);
        VM.expectRevert(SMR.OutsideWindow.selector);
        module.activatePolicy(address(host), 2, candidate);
        VM.warp(ready + 1);
        module.activatePolicy(address(host), 2, candidate);
        _assertPolicy(2, 0, candidate);
    }

    function testInvalidCandidatesCannotDisplaceExistingProposal() public {
        _enroll();
        SMR.Policy memory old = initialPolicy();
        SMR.Policy memory candidate = nextPolicy();
        VM.warp(300 days);
        _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
        _expectInvalidCandidate(SMR.Policy(0, candidate.salt));
        _expectInvalidCandidate(SMR.Policy(candidate.commitment, 0));
        _expectInvalidCandidate(SMR.Policy(old.commitment, candidate.salt));
        _expectInvalidCandidate(SMR.Policy(candidate.commitment, old.salt));
        _assertProposal(2, candidate, 300 days + DELAY);
        _assertPolicy(1, 0, old);
    }

    function testUninstallDiscardsProposalAndRetainsEpochAcrossBootstrap() public {
        _enroll();
        SMR.Policy memory candidate = nextPolicy();
        _manage(abi.encodeCall(SMR.invalidateApprovals, ()));
        _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
        VM.expectEmit(address(module));
        emit SMR.PolicyChangeCancelled(address(host), 2, candidate.commitment, candidate.salt);
        VM.expectEmit(address(module));
        emit SMR.PolicyChanged(address(host), 1, bytes32(0), bytes16(0));
        VM.prank(owner);
        host.uninstallModule(2, address(module), hex"01");

        assert(!host.isModuleInstalled(2, address(module), ""));
        _assertPolicy(1, 0, SMR.Policy(0, 0));
        _assertProposal(0, SMR.Policy(0, 0), 0);

        VM.warp(400 days);
        VM.prank(owner);
        host.installModule(2, address(module), abi.encode(candidate));
        _assertPolicy(1, 0, SMR.Policy(0, 0));
        _assertProposal(2, candidate, 400 days + DELAY);
        _activate();
        _assertPolicy(2, 0, candidate);
    }

    function testInstallationAtUint48DeadlineLimitAndAtomicOverflowRejection() public {
        VM.warp(uint256(type(uint48).max) - DELAY + 1);
        VM.expectRevert(SMR.OutsideWindow.selector);
        _install();
        assert(!host.isModuleInstalled(2, address(module), ""));
        _assertPolicy(0, 0, SMR.Policy(0, 0));
        _assertProposal(0, SMR.Policy(0, 0), 0);

        VM.warp(uint256(type(uint48).max) - DELAY);
        _install();
        _assertProposal(1, initialPolicy(), type(uint48).max);
        VM.warp(type(uint48).max);
        module.activatePolicy(address(host), 1, initialPolicy());
        _assertPolicy(1, 0, initialPolicy());
    }

    function _expectInvalidCandidate(SMR.Policy memory candidate) private {
        VM.expectRevert(SMR.InvalidPolicy.selector);
        _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
    }

    function _assertPolicy(uint64 expectedEpoch, uint64 expectedNonce, SMR.Policy memory expected) private view {
        (uint64 epoch, uint64 nonce, SMR.Policy memory policy) = module.policyOf(address(host));
        assert(epoch == expectedEpoch && nonce == expectedNonce);
        assert(policy.commitment == expected.commitment && policy.salt == expected.salt);
    }

    function _assertProposal(uint64 expectedEpoch, SMR.Policy memory expected, uint48 expectedTime) private view {
        (uint64 epoch, SMR.Policy memory candidate, uint48 time) = module.pendingPolicyOf(address(host));
        assert(epoch == expectedEpoch && time == expectedTime);
        assert(candidate.commitment == expected.commitment && candidate.salt == expected.salt);
    }
}
