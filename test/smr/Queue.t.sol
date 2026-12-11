// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {SMRFixture} from "./SMRFixture.sol";

contract SMRQueueTest is SMRFixture {
    function testVetoRequiresExactDigestAndPreservesProposalAndConsumedNonce() public {
        _enroll();
        SMR.Policy memory candidate = nextPolicy();
        _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
        (,, uint48 activateAfter) = module.pendingPolicyOf(address(host));
        (SMR.Recovery memory req, bytes32 digest) = _schedule();
        SMR.Approval[] memory approvals = _approvals(req);

        VM.expectRevert(SMR.InvalidRequest.selector);
        _manage(abi.encodeCall(SMR.cancel, (bytes32(0))));
        VM.expectRevert(SMR.InvalidRequest.selector);
        _manage(abi.encodeCall(SMR.cancel, (bytes32(uint256(digest) ^ 1))));
        VM.expectRevert(SMR.InvalidState.selector);
        _manage(abi.encodeCall(SMR.invalidateApprovals, ()));
        VM.expectRevert(SMR.InvalidState.selector);
        module.schedule(req, approvals, TAG, PROOF);

        VM.expectEmit(address(module));
        emit SMR.RecoveryCancelled(address(host), digest);
        _manage(abi.encodeCall(SMR.cancel, (digest)));
        _assertCleared(candidate, activateAfter);

        VM.expectRevert(SMR.InvalidRequest.selector);
        module.schedule(req, approvals, TAG, PROOF);
        VM.expectRevert(SMR.InvalidRequest.selector);
        _manage(abi.encodeCall(SMR.cancel, (bytes32(0))));
    }

    function testRecoveryBlocksMatureProposalUntilPermissionlessExpiryAfterWindow() public {
        _enroll();
        (, bytes32 digest) = _schedule();
        (, uint48 executeAfter, uint48 executeUntil) = module.pendingOf(address(host));
        assert(executeAfter == block.timestamp + DELAY && executeUntil == executeAfter + 7 days);

        // The owner may propose a policy at any time during the recovery delay.
        VM.warp(uint256(executeAfter) - 1);
        SMR.Policy memory candidate = nextPolicy();
        _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
        (,, uint48 activateAfter) = module.pendingPolicyOf(address(host));
        (bytes32 stored, uint48 start, uint48 end) = module.pendingOf(address(host));
        assert(stored == digest && start == executeAfter && end == executeUntil);

        VM.warp(executeUntil);
        VM.expectRevert(SMR.OutsideWindow.selector);
        module.expire(address(host), digest);
        VM.warp(uint256(executeUntil) + 1);
        VM.expectRevert(SMR.InvalidState.selector);
        module.activatePolicy(address(host), 2, candidate);
        VM.expectRevert(SMR.InvalidRequest.selector);
        module.expire(address(host), bytes32(0));

        VM.expectEmit(address(module));
        emit SMR.RecoveryExpired(address(host), digest);
        VM.prank(address(0x1234));
        module.expire(address(host), digest);
        _assertCleared(candidate, activateAfter);
        module.activatePolicy(address(host), 2, candidate);
        (uint64 epoch, uint64 nonce, SMR.Policy memory active) = module.policyOf(address(host));
        assert(epoch == 2 && nonce == 0 && active.commitment == candidate.commitment);
    }

    function testStoredDigestAllowsVetoAfterChainIdChange() public {
        _enroll();
        (SMR.Recovery memory req, bytes32 digest) = _schedule();
        (, uint48 executeAfter,) = module.pendingOf(address(host));
        VM.warp(executeAfter);
        VM.chainId(block.chainid + 1);
        VM.expectRevert(SMR.InvalidRequest.selector);
        module.finalize(req);
        _manage(abi.encodeCall(SMR.cancel, (digest)));
        (bytes32 stored,,) = module.pendingOf(address(host));
        assert(stored == bytes32(0));
    }

    function testUnrepresentableExecutionWindowLeavesNonceAndQueueUnchanged() public {
        _enroll();
        SMR.Recovery memory req = _request();
        req.validUntil = type(uint48).max;
        SMR.Approval[] memory approvals = _approvals(req);
        VM.warp(uint256(type(uint48).max) - DELAY - 7 days + 1);
        VM.expectRevert(SMR.OutsideWindow.selector);
        module.schedule(req, approvals, TAG, PROOF);
        (, uint64 nonce,) = module.policyOf(address(host));
        (bytes32 stored, uint48 start, uint48 end) = module.pendingOf(address(host));
        assert(nonce == 0 && stored == bytes32(0) && start == 0 && end == 0);
    }

    function _assertCleared(SMR.Policy memory candidate, uint48 activateAfter) private view {
        (bytes32 digest, uint48 start, uint48 end) = module.pendingOf(address(host));
        assert(digest == bytes32(0) && start == 0 && end == 0);
        (uint64 epoch, uint64 nonce, SMR.Policy memory policy) = module.policyOf(address(host));
        SMR.Policy memory initial = initialPolicy();
        assert(epoch == 1 && nonce == 1 && policy.commitment == initial.commitment && policy.salt == initial.salt);
        (uint64 targetEpoch, SMR.Policy memory pending, uint48 time) = module.pendingPolicyOf(address(host));
        assert(targetEpoch == 2 && time == activateAfter);
        assert(pending.commitment == candidate.commitment && pending.salt == candidate.salt);
        assert(host.recoveryOwner() == owner);
    }
}
