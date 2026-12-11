// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {StdStorage, stdStorage} from "forge-std/StdStorage.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {RealProofFixture} from "./RealProofFixture.sol";
import {SMRFixture} from "./SMRFixture.sol";

contract PolicyBoundaryTest is SMRFixture {
    using stdStorage for StdStorage;

    StdStorage private storageFinder;

    function testBootstrapCannotScheduleUntilActivation() public {
        _install();
        (uint64 target, SMR.Policy memory candidate, uint48 ready) = module.pendingPolicyOf(address(host));
        SMR.Recovery memory request = _request();
        request.epoch = target;
        SMR.Approval[] memory approvals = _approvals(request);
        VM.warp(ready - 1);
        VM.expectRevert(SMR.InvalidState.selector);
        module.schedule(request, approvals, TAG, PROOF);
        VM.warp(ready);
        VM.expectRevert(SMR.InvalidState.selector);
        module.schedule(request, approvals, TAG, PROOF);
        module.activatePolicy(address(host), target, candidate);
        module.schedule(request, approvals, TAG, PROOF);
        (bytes32 digest,,) = module.pendingOf(address(host));
        VM.assertEq(digest, _digest(request));
    }

    function testAdmissionOneSecondPastDeadlineDoesNotConsumeNonce() public {
        _enroll();
        SMR.Recovery memory request = _request();
        request.validUntil = 3 days;
        SMR.Approval[] memory approvals = _approvals(request);
        VM.warp(uint256(request.validUntil) + 1);
        VM.expectRevert(SMR.OutsideWindow.selector);
        module.schedule(request, approvals, TAG, PROOF);
        _assertIdleCounters(1, 0);
    }

    function testNonceExhaustionRejectsInvalidationAndAdmission() public {
        _enroll();
        // Traverse the last representable increment through the account's normal entry point.
        _seedCounter(1, type(uint64).max - 1);
        _manage(abi.encodeCall(SMR.invalidateApprovals, ()));
        _assertIdleCounters(1, type(uint64).max);
        VM.expectRevert(SMR.InvalidState.selector);
        _manage(abi.encodeCall(SMR.invalidateApprovals, ()));
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory approvals = _approvals(request);
        VM.expectRevert(SMR.InvalidState.selector);
        module.schedule(request, approvals, TAG, PROOF);
        _assertIdleCounters(1, type(uint64).max);
    }

    function testEpochExhaustionRejectsProposalAndAdmission() public {
        _enroll();
        _seedCounter(0, type(uint64).max);
        SMR.Policy memory candidate = nextPolicy();
        VM.expectRevert(SMR.InvalidState.selector);
        _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
        (uint64 target,,) = module.pendingPolicyOf(address(host));
        VM.assertEq(target, 0);
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory approvals = _approvals(request);
        VM.expectRevert(SMR.InvalidState.selector);
        module.schedule(request, approvals, TAG, PROOF);
        _assertIdleCounters(type(uint64).max, 0);
    }

    function _assertIdleCounters(uint64 expectedEpoch, uint64 expectedNonce) private view {
        (uint64 epoch, uint64 nonce, SMR.Policy memory policy) = module.policyOf(address(host));
        VM.assertEq(epoch, expectedEpoch);
        VM.assertEq(nonce, expectedNonce);
        VM.assertEq(policy.commitment, initialPolicy().commitment);
        (bytes32 digest, uint48 earliest, uint48 latest) = module.pendingOf(address(host));
        VM.assertEq(digest, bytes32(0));
        VM.assertEq(earliest, 0);
        VM.assertEq(latest, 0);
    }

    /// Two to the sixty-four live transitions are impractical. Find the packed counter by its public getter.
    function _seedCounter(uint256 resultIndex, uint64 value) private {
        storageFinder.target(address(module)).sig(SMR.policyOf.selector).with_key(address(host)).depth(resultIndex)
            .enable_packed_slots().checked_write(uint256(value));
    }
}

contract PolicyConsentTest is RealProofFixture {
    function testReinstallClearsBothQueuesAndRetiresOldConsent() public {
        string memory json = _fixture();
        SMR.Policy memory candidate = _candidate(1);
        _propose(candidate);
        _admit(json);
        host.uninstallModule(2, address(module), hex"01");
        (uint64 epoch, uint64 nonce, SMR.Policy memory active) = module.policyOf(address(host));
        VM.assertEq(epoch, 1);
        VM.assertEq(nonce, 0);
        VM.assertEq(active.commitment, bytes32(0));
        VM.assertEq(active.salt, bytes16(0));
        (uint64 target, SMR.Policy memory formerCandidate, uint48 ready) = module.pendingPolicyOf(address(host));
        VM.assertEq(target, 0);
        VM.assertEq(formerCandidate.commitment, bytes32(0));
        VM.assertEq(formerCandidate.salt, bytes16(0));
        VM.assertEq(ready, 0);
        _assertQueued(0, 0, 0);

        host.installModule(2, address(module), abi.encode(candidate));
        (target,, ready) = module.pendingPolicyOf(address(host));
        VM.assertEq(target, 2);
        VM.assertEq(ready, block.timestamp + module.delay());
        VM.expectRevert(SMR.InvalidState.selector);
        _admit(json);
        VM.warp(ready);
        module.activatePolicy(address(host), target, candidate);
        _assertRetiredConsent(json, candidate);
    }

    function testIdleReplacementAtNonceZeroRetiresGenuineConsent() public {
        string memory json = _fixture();
        SMR.Policy memory candidate = _candidate(1);
        _propose(candidate);
        (, uint64 nonce, SMR.Policy memory active) = module.policyOf(address(host));
        VM.assertEq(nonce, 0);
        VM.assertEq(active.commitment, VM.parseJsonBytes32(json, ".commitment"));
        (uint64 target,, uint48 ready) = module.pendingPolicyOf(address(host));
        VM.warp(ready);
        module.activatePolicy(address(host), target, candidate);
        _assertRetiredConsent(json, candidate);
    }

    function testScheduledRecoverySurvivesProposalReplacementAndWithdrawal() public {
        string memory json = _fixture();
        SMR.Policy memory first = _candidate(1);
        _propose(first);
        (uint64 target,, uint48 mature) = module.pendingPolicyOf(address(host));
        VM.warp(mature);
        // Two transactions can race at this time. Scheduling first reserves the old policy for the request.
        _admit(json);
        (bytes32 digest, uint48 earliest, uint48 latest) = module.pendingOf(address(host));
        VM.assertEq(digest, VM.parseJsonBytes32(json, ".digest"));
        VM.expectRevert(SMR.InvalidState.selector);
        module.activatePolicy(address(host), target, first);
        SMR.Policy memory second = _candidate(2);
        _propose(second);
        _assertQueued(digest, earliest, latest);
        _manage(abi.encodeCall(SMR.cancelPolicyChange, (target, second)));
        _assertQueued(digest, earliest, latest);
        (uint64 remaining,,) = module.pendingPolicyOf(address(host));
        VM.assertEq(remaining, 0);
        VM.warp(earliest);
        SMR.Recovery memory request = _request(json);
        module.finalize(request);
        VM.assertEq(host.recoveryOwner(), request.newOwner);
    }

    function _candidate(uint8 variant) private pure returns (SMR.Policy memory) {
        return
            SMR.Policy(keccak256(abi.encode("test policy", variant)), bytes16(keccak256(abi.encode("salt", variant))));
    }

    function _manage(bytes memory action) private {
        host.execute(bytes32(0), abi.encodePacked(address(module), uint256(0), action));
    }

    function _propose(SMR.Policy memory candidate) private {
        _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
    }

    function _admit(string memory json) private {
        module.schedule(_request(json), _approvals(json), VM.parseJsonBytes32(json, ".tag"), _proof(json));
    }

    function _assertQueued(bytes32 expectedDigest, uint48 expectedStart, uint48 expectedEnd) private view {
        (bytes32 digest, uint48 start, uint48 end) = module.pendingOf(address(host));
        VM.assertEq(digest, expectedDigest);
        VM.assertEq(start, expectedStart);
        VM.assertEq(end, expectedEnd);
    }

    function _assertRetiredConsent(string memory json, SMR.Policy memory candidate) private {
        (uint64 epoch, uint64 nonce, SMR.Policy memory active) = module.policyOf(address(host));
        VM.assertEq(epoch, 2);
        VM.assertEq(nonce, 0);
        VM.assertEq(active.commitment, candidate.commitment);
        VM.assertEq(active.salt, candidate.salt);
        VM.expectRevert(SMR.InvalidRequest.selector);
        _admit(json);
        _assertQueued(0, 0, 0);

        uint256[10] memory limbs = _publicInputs(json);
        bytes32 scope =
            sha256(abi.encodePacked(hex"00", block.chainid, address(host), address(module), epoch, active.salt));
        limbs[0] = uint256(scope) >> 128;
        limbs[1] = uint256(scope) & type(uint128).max;
        limbs[2] = uint256(active.commitment) >> 128;
        limbs[3] = uint256(active.commitment) & type(uint128).max;
        VM.assertFalse(adapter.verify(_proof(json), limbs));
    }
}
