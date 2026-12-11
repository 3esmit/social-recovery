// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {RecoveryFixture} from "../utils/RecoveryFixture.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract ExecuteValidationTest is RecoveryFixture {
    address private constant SECOND_GUARDIAN = address(0x242902);

    function testUnconfiguredAccountRejectsExecution() public {
        Request memory request = _request(100e18);
        _approveDirect(request, GUARDIAN);
        VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        _submit(request);
    }

    function testWrongSecretRejectsExecution() public {
        Request memory request = _request(100e18);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        request.executeHash = _otherOpening();
        VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        _submit(request);
    }

    function testWrongRootRejectsExecution() public {
        Request memory request = _request(100e18);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        request.root = RecoveryHelper.treeLeaf(RecoveryHelper.leafHash(SECOND_GUARDIAN, 0), 100e18);
        VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        _submit(request);
    }

    function testWeightOneUnitBelowThresholdIsInsufficient() public {
        Request memory request = _request(100e18 - 1);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        VM.expectRevert(MultisigRecovery.InsufficientWeight.selector);
        _submit(request);
        assert(recovery.approved(request.leafData[0], _approval(request, request.leafData[0])));
    }

    function testCombinedWeightCanExceedUint256() public {
        Request memory request = _pairRequest(SECOND_GUARDIAN, type(uint256).max);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        _approveDirect(request, SECOND_GUARDIAN);
        _submit(request);
        assert(account.owner() == NEW_OWNER);
    }

    function testLeafDataRequiresCompletePairsWithinLimit() public {
        Request memory request = _request(100e18);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        bytes32 leaf = request.leafData[0];
        request.leafData = new bytes32[](1);
        request.leafData[0] = leaf;
        VM.expectRevert(MultisigRecovery.InvalidLeafData.selector);
        _submit(request);

        request.leafData = new bytes32[](2 * 257);
        VM.expectRevert(MultisigRecovery.InvalidLeafData.selector);
        _submit(request);
        assert(recovery.approved(leaf, _approval(request, leaf)));
    }

    function testRepeatedGuardianCannotConsumeOneApprovalTwice() public {
        Request memory request = _pairRequest(GUARDIAN, 50e18);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        _expectMissingApproval(request, request.leafData[0]);
        assert(recovery.approved(request.leafData[0], _approval(request, request.leafData[0])));
    }

    function testEverySuppliedGuardianMustApproveEvenAfterThreshold() public {
        Request memory request = _pairRequest(SECOND_GUARDIAN, 100e18);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        _expectMissingApproval(request, request.leafData[2]);
        assert(recovery.approved(request.leafData[0], _approval(request, request.leafData[0])));
    }

    function testNonMemberApprovalFailsMembershipCheck() public {
        Request memory request = _request(100e18);
        _enroll(request);
        request.leafData[0] = RecoveryHelper.leafHash(SECOND_GUARDIAN, 0);
        _approveDirect(request, SECOND_GUARDIAN);
        VM.expectRevert(MultisigRecovery.InvalidProof.selector);
        _submit(request);
    }

    function testInternalNodeCannotSupplyGuardianApproval() public {
        Request memory request = _pairRequest(SECOND_GUARDIAN, 50e18);
        _enroll(request);
        bytes32 guardianId = request.leafData[0];
        bytes32 left = RecoveryHelper.treeLeaf(guardianId, uint256(request.leafData[1]));
        bytes32 right = RecoveryHelper.treeLeaf(request.leafData[2], uint256(request.leafData[3]));

        // Reinterpreting the root's two children as (identifier, weight) preserves its hash.
        assert(RecoveryHelper.treeLeaf(left, uint256(right)) == request.root);
        assert(uint256(right) >= recovery.THRESHOLD());
        request.leafData = new bytes32[](2);
        request.leafData[0] = left;
        request.leafData[1] = right;
        request.indexes = new uint256[](0);

        // Even approval of this exact digest is recorded under the caller's real identifier.
        bytes32 digest = _approval(request, left);
        VM.prank(GUARDIAN);
        recovery.approve(digest, bytes32(0));
        _expectMissingApproval(request, left);

        assert(recovery.approved(guardianId, digest) && !recovery.approved(left, digest));
        (bytes32 active,,) = recovery.active(address(account));
        assert(active == _commitment(request) && recovery.nonce(address(account)) == 0);
        assert(account.owner() == address(this));
    }

    function testProofMustConsumeEveryDisclosedLeaf() public {
        Request memory request = _pairRequest(SECOND_GUARDIAN, 50e18);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        _approveDirect(request, SECOND_GUARDIAN);

        // The same right-hand hash is present as both leaf 1 and proof 2.
        // Pair (0, 2) reaches the enrolled root, but leaves index 1 unused.
        request.proofs = new bytes32[](1);
        request.proofs[0] = RecoveryHelper.treeLeaf(request.leafData[2], uint256(request.leafData[3]));
        request.indexes[1] = 2;
        VM.expectRevert(MultisigRecovery.InvalidProof.selector);
        _submit(request);
    }

    function testWeightMustMatchEnrolledLeaf() public {
        Request memory request = _request(100e18 - 1);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        request.leafData[1] = bytes32(uint256(100e18));
        VM.expectRevert(MultisigRecovery.InvalidProof.selector);
        _submit(request);
    }

    function testApprovalBindsCallDestination() public {
        Request memory request = _request(100e18);
        _enroll(request);
        request.destination = address(new MockAccount(recovery, address(this)));
        _approveDirect(request, GUARDIAN);
        request.destination = address(account);
        _expectMissingApproval(request, request.leafData[0]);
    }

    function testApprovalBindsCalldata() public {
        Request memory request = _request(100e18);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        request.callData = abi.encodeCall(MockAccount.recover, (address(0x242903)));
        _expectMissingApproval(request, request.leafData[0]);
    }

    function testApprovalBindsPartialReveal() public {
        Request memory request = _request(100e18);
        _enroll(request);
        bytes32 originalOpening = request.executeHash;
        request.executeHash = _otherOpening();
        _approveDirect(request, GUARDIAN);
        request.executeHash = originalOpening;
        _expectMissingApproval(request, request.leafData[0]);
    }

    function _expectMissingApproval(Request memory request, bytes32 leaf) private {
        VM.expectRevert(abi.encodeWithSelector(MultisigRecovery.MissingApproval.selector, leaf));
        _submit(request);
    }

    function _request(uint256 weight) private view returns (Request memory) {
        return _single(address(account), GUARDIAN, weight, 0, abi.encodeCall(MockAccount.recover, (NEW_OWNER)));
    }

    function _otherOpening() private view returns (bytes32) {
        return
            RecoveryHelper.executeHash(
                RecoveryHelper.privateHash(bytes("alternate fixture secret")), address(recovery), 0
            );
    }

    function _pairRequest(address secondGuardian, uint256 firstWeight) private view returns (Request memory request) {
        request = _request(firstWeight);
        request.leafData = new bytes32[](4);
        request.leafData[0] = RecoveryHelper.leafHash(GUARDIAN, 0);
        request.leafData[1] = bytes32(firstWeight);
        request.leafData[2] = RecoveryHelper.leafHash(secondGuardian, 0);
        request.leafData[3] = bytes32(uint256(50e18));
        bytes32[] memory leaves = new bytes32[](2);
        leaves[0] = RecoveryHelper.treeLeaf(request.leafData[0], firstWeight);
        leaves[1] = RecoveryHelper.treeLeaf(request.leafData[2], 50e18);
        request.root = RecoveryHelper.merkleRoot(leaves);
        bool[] memory selected = new bool[](2);
        selected[0] = true;
        selected[1] = true;
        (request.proofs, request.indexes) = RecoveryHelper.multiProof(leaves, selected);
    }
}
