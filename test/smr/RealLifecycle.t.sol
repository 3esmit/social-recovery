// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {RealProofFixture} from "./RealProofFixture.sol";

contract RealLifecycleTest is RealProofFixture {
    struct SignedRecovery {
        SMR.Recovery request;
        SMR.Approval[] approvals;
        bytes32 tag;
        bytes proof;
        bytes32 digest;
    }

    function setUp() public override {
        _deployFixture(_fixture());
    }

    function testOneGuardianSchedulesAndFinalizesWithGenuineProof() public {
        string memory json = _read("one");
        _installPolicy(_policy(json));
        SignedRecovery memory recovery = _signedRecovery(json);
        VM.assertEq(recovery.approvals.length, 1);
        VM.assertEq(recovery.approvals[0].kind, 0);
        _admit(recovery, address(0xA1));
        _finalize(recovery);
    }

    function testSixteenOrderedGuardiansScheduleAndFinalizeWithGenuineMixedProof() public {
        string memory json = _read("sixteen");
        _installPolicy(_policy(json));
        SignedRecovery memory recovery = _signedRecovery(json);
        VM.assertEq(recovery.approvals.length, 16);
        uint256 wallets;
        address previous;
        for (uint256 i; i < recovery.approvals.length; ++i) {
            SMR.Approval memory approval = recovery.approvals[i];
            VM.assertGt(uint160(approval.signer), uint160(previous));
            previous = approval.signer;
            if (approval.kind == 1) ++wallets;
        }
        VM.assertEq(wallets, 1);
        _admit(recovery, address(0xA1));
        _finalize(recovery);
    }

    function testRestoredSuccessorKitAuthorizesSecondRecoveryWithFreshProof() public {
        string memory original = _fixture();
        _installPolicy(_policy(original));
        SignedRecovery memory first = _signedRecovery(original);
        _admit(first, address(0xA1));
        _finalize(first);

        string memory restored = _read("successor");
        SMR.Policy memory successor = _policy(restored);
        SignedRecovery memory second = _signedRecovery(restored);
        VM.assertEq(first.request.nextCommitment, successor.commitment);
        VM.assertEq(first.request.nextSalt, successor.salt);
        VM.assertEq(second.request.epoch, first.request.epoch + 1);
        VM.assertEq(second.request.nonce, 0);
        VM.assertNotEq(second.request.newOwner, first.request.newOwner);

        VM.expectRevert(SMR.InvalidRequest.selector);
        _submit(first);
        // The old proof also fails against the successor's correctly signed request.
        VM.expectRevert(SMR.InvalidProof.selector);
        module.schedule(second.request, second.approvals, second.tag, first.proof);
        _admit(second, address(0xB2));
        _finalize(second);
    }

    function testTwoRelayersRaceAtEpochSevenNonceTwoInEitherOrder() public {
        string memory json = _read("race");
        SignedRecovery memory recovery = _signedRecovery(json);
        VM.assertEq(recovery.request.epoch, 7);
        VM.assertEq(recovery.request.nonce, 2);
        VM.assertEq(recovery.approvals.length, 2);
        VM.assertEq(recovery.approvals[0].kind, 0);
        VM.assertEq(recovery.approvals[1].kind, 1);
        // Reach the published starting epoch and nonce via the host's normal management path.
        _installPolicy(_candidate(1));
        for (uint64 epoch = 2; epoch <= 7; ++epoch) {
            SMR.Policy memory candidate = epoch == 7 ? _policy(json) : _candidate(epoch);
            _manage(abi.encodeCall(SMR.replacePolicy, (candidate)));
            _activatePolicy(candidate);
        }
        _manage(abi.encodeCall(SMR.invalidateApprovals, ()));
        _manage(abi.encodeCall(SMR.invalidateApprovals, ()));
        _manage(abi.encodeCall(SMR.replacePolicy, (_candidate(8))));
        uint256 snapshot = VM.snapshotState();
        _race(recovery, address(0xA1), address(0xB2));
        VM.assertTrue(VM.revertToStateAndDelete(snapshot));
        _race(recovery, address(0xB2), address(0xA1));
    }

    function _race(SignedRecovery memory recovery, address winner, address runnerUp) private {
        _admit(recovery, winner);
        (bytes32 digest, uint48 earliest, uint48 latest) = module.pendingOf(address(host));
        VM.expectRevert(SMR.InvalidState.selector);
        VM.prank(runnerUp);
        _submit(recovery);
        (bytes32 queued, uint48 start, uint48 end) = module.pendingOf(address(host));
        VM.assertEq(queued, digest);
        VM.assertEq(start, earliest);
        VM.assertEq(end, latest);
        (uint64 epoch, uint64 nonce,) = module.policyOf(address(host));
        VM.assertEq(epoch, 7);
        VM.assertEq(nonce, 3);
        (uint64 proposedEpoch,,) = module.pendingPolicyOf(address(host));
        VM.assertEq(proposedEpoch, 8);
        _finalize(recovery);
    }

    function _admit(SignedRecovery memory recovery, address relayer) private {
        (uint64 epoch, uint64 nonce,) = module.policyOf(address(host));
        VM.assertEq(epoch, recovery.request.epoch);
        VM.assertEq(nonce, recovery.request.nonce);
        address owner = host.recoveryOwner();
        // Check the indexed admission fields here and compare the stored execution window below.
        VM.expectEmit(true, true, true, false, address(module));
        emit SMR.RecoveryScheduled(address(host), recovery.digest, recovery.request.newOwner, 0, 0);
        VM.prank(relayer);
        _submit(recovery);
        (bytes32 digest, uint48 earliest, uint48 latest) = module.pendingOf(address(host));
        VM.assertEq(digest, recovery.digest);
        VM.assertEq(earliest, block.timestamp + module.delay());
        VM.assertEq(latest, uint256(earliest) + 7 days);
        (uint64 activeEpoch, uint64 consumedNonce,) = module.policyOf(address(host));
        VM.assertEq(activeEpoch, epoch);
        VM.assertEq(consumedNonce, nonce + 1);
        VM.assertEq(host.recoveryOwner(), owner);
    }

    function _finalize(SignedRecovery memory recovery) private {
        (, uint48 earliest,) = module.pendingOf(address(host));
        VM.warp(earliest);
        VM.expectEmit(address(module));
        emit SMR.RecoveryFinalized(address(host), recovery.digest);
        VM.expectEmit(address(module));
        emit SMR.PolicyChanged(
            address(host), recovery.request.epoch + 1, recovery.request.nextCommitment, recovery.request.nextSalt
        );
        module.finalize(recovery.request);
        VM.assertEq(host.recoveryOwner(), recovery.request.newOwner);
        VM.assertTrue(host.isModuleInstalled(2, address(module), ""));
        (uint64 epoch, uint64 nonce, SMR.Policy memory active) = module.policyOf(address(host));
        VM.assertEq(epoch, recovery.request.epoch + 1);
        VM.assertEq(nonce, 0);
        VM.assertEq(active.commitment, recovery.request.nextCommitment);
        VM.assertEq(active.salt, recovery.request.nextSalt);
        (bytes32 digest, uint48 start, uint48 end) = module.pendingOf(address(host));
        VM.assertEq(digest, bytes32(0));
        VM.assertEq(start, 0);
        VM.assertEq(end, 0);
        (uint64 target, SMR.Policy memory candidate, uint48 activateAfter) = module.pendingPolicyOf(address(host));
        VM.assertEq(target, 0);
        VM.assertEq(candidate.commitment, bytes32(0));
        VM.assertEq(candidate.salt, bytes16(0));
        VM.assertEq(activateAfter, 0);
    }

    function _submit(SignedRecovery memory recovery) private {
        module.schedule(recovery.request, recovery.approvals, recovery.tag, recovery.proof);
    }

    function _candidate(uint64 epoch) private pure returns (SMR.Policy memory) {
        return SMR.Policy({commitment: bytes32(uint256(epoch)), salt: bytes16(uint128(epoch))});
    }

    function _manage(bytes memory data) private {
        host.execute(bytes32(0), abi.encodePacked(address(module), uint256(0), data));
    }

    function _read(string memory name) private view returns (string memory) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        return VM.readFile(string.concat("test/fixtures/smr-recovery-", name, ".json"));
    }

    function _signedRecovery(string memory json) private pure returns (SignedRecovery memory) {
        return SignedRecovery({
            request: _request(json),
            approvals: _approvals(json),
            tag: VM.parseJsonBytes32(json, ".tag"),
            proof: _proof(json),
            digest: VM.parseJsonBytes32(json, ".digest")
        });
    }
}
