// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {ISecretMultisigRecovery as SMR, ISMRAccount} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {ISMRHost} from "../../src/interfaces/ISMRHost.sol";
import {SMRDemoAccount} from "../../src/demo/SMRDemoAccount.sol";
import {SMRHost} from "../mocks/SMRHost.sol";
import {SMRFixture} from "./SMRFixture.sol";

/// @dev Adds a fixed amount of work to the demo host's normal executor dispatch.
contract CostlyHostDispatch {
    address private immutable HOST_LOGIC;

    constructor(address logic) {
        HOST_LOGIC = logic;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sig == ISMRHost.executeFromExecutor.selector) {
            require(sha256(new bytes(512 * 1024)) == 0x07854d2fef297a06ba81685e660c332de36d5d18d546927d30daad6d7fda1541);
        }
        (bool ok, bytes memory result) = HOST_LOGIC.delegatecall(data);
        require(ok);
        return result;
    }
}

contract SMRFinalizeTest is SMRFixture {
    struct Queued {
        SMR.Recovery request;
        bytes32 digest;
        SMR.Policy proposal;
        uint48 activateAfter;
        uint48 executeAfter;
        uint48 executeUntil;
    }

    error HostFailure();

    function _queue() private returns (Queued memory q) {
        _enroll();
        q.request = _request();
        q.request.validUntil = uint48(block.timestamp);
        q.digest = _schedule(q.request);
        // This competing policy waits alongside the admitted recovery.
        q.proposal = SMR.Policy(keccak256("replacement"), "replacement salt");
        _manage(abi.encodeCall(SMR.replacePolicy, (q.proposal)));
        (,, q.activateAfter) = module.pendingPolicyOf(address(host));
        (, q.executeAfter, q.executeUntil) = module.pendingOf(address(host));
    }

    function _assertQueued(Queued memory q) private view {
        (bytes32 digest, uint48 from, uint48 until) = module.pendingOf(address(host));
        assert(digest == q.digest && from == q.executeAfter && until == q.executeUntil);
        (uint64 epoch, uint64 nonce, SMR.Policy memory active) = module.policyOf(address(host));
        assert(epoch == q.request.epoch && nonce == q.request.nonce + 1);
        assert(active.commitment == initialPolicy().commitment && active.salt == initialPolicy().salt);
        (uint64 targetEpoch, SMR.Policy memory proposal, uint48 activateAfter) = module.pendingPolicyOf(address(host));
        assert(targetEpoch == epoch + 1 && activateAfter == q.activateAfter);
        assert(proposal.commitment == q.proposal.commitment && proposal.salt == q.proposal.salt);
        assert(host.recoveryOwner() == owner && host.isModuleInstalled(2, address(module), ""));
    }

    function _assertRotated(SMR.Recovery memory request) private view {
        (uint64 epoch, uint64 nonce, SMR.Policy memory active) = module.policyOf(request.account);
        assert(epoch == request.epoch + 1 && nonce == 0);
        assert(active.commitment == request.nextCommitment && active.salt == request.nextSalt);
        (bytes32 digest, uint48 from, uint48 until) = module.pendingOf(request.account);
        assert(digest == bytes32(0) && from == 0 && until == 0);
        (uint64 target, SMR.Policy memory proposal, uint48 activation) = module.pendingPolicyOf(request.account);
        assert(target == 0 && proposal.commitment == bytes32(0) && proposal.salt == bytes16(0) && activation == 0);
        assert(ISMRAccount(request.account).recoveryOwner() == request.newOwner);
    }

    function testFinalizeAtOpeningAfterAdmissionDeadlineRotatesSignedPolicy() public {
        Queued memory q = _queue();
        VM.warp(q.executeAfter - 1);
        VM.expectRevert(SMR.OutsideWindow.selector);
        module.finalize(q.request);
        _assertQueued(q);

        VM.warp(q.executeAfter);
        VM.expectEmit(address(module));
        emit SMR.PolicyChangeCancelled(address(host), q.request.epoch + 1, q.proposal.commitment, q.proposal.salt);
        VM.expectEmit(address(module));
        emit SMR.RecoveryFinalized(address(host), q.digest);
        VM.expectEmit(address(module));
        emit SMR.PolicyChanged(address(host), q.request.epoch + 1, q.request.nextCommitment, q.request.nextSalt);
        VM.prank(address(0xFA11));
        module.finalize(q.request);
        _assertRotated(q.request);
    }

    function testFinalizeAtLastSecond() public {
        Queued memory q = _queue();
        VM.warp(q.executeUntil);
        module.finalize(q.request);
        _assertRotated(q.request);
    }

    function testFinalizeAfterWindowLeavesBothQueuesIntact() public {
        Queued memory q = _queue();
        VM.warp(uint256(q.executeUntil) + 1);
        VM.expectRevert(SMR.OutsideWindow.selector);
        module.finalize(q.request);
        _assertQueued(q);
    }

    function testFinalizeRejectsAlteredRequestAndChangedChain() public {
        Queued memory q = _queue();
        VM.warp(q.executeAfter);
        address intended = q.request.newOwner;
        q.request.newOwner = address(0x1234);
        VM.expectRevert(SMR.InvalidRequest.selector);
        module.finalize(q.request);
        q.request.newOwner = intended;

        VM.chainId(block.chainid + 1);
        VM.expectRevert(SMR.InvalidRequest.selector);
        module.finalize(q.request);
        _assertQueued(q);
    }

    function testHostRevertBubblesAndRetryKeepsOriginalWindow() public {
        Queued memory q = _queue();
        VM.warp(q.executeAfter);
        bytes memory action = abi.encodeCall(ISMRAccount.recoverOwner, (q.request.newOwner));
        bytes memory dispatch = abi.encodeCall(
            ISMRHost.executeFromExecutor, (bytes32(0), abi.encodePacked(address(host), uint256(0), action))
        );
        VM.mockCallRevert(address(host), dispatch, abi.encodeWithSelector(HostFailure.selector));
        VM.expectRevert(HostFailure.selector);
        module.finalize(q.request);
        VM.clearMockedCalls();
        _assertQueued(q);
        module.finalize(q.request);
        _assertRotated(q.request);
    }

    function testHostOutOfGasPreservesWindowAndRetry() public {
        Queued memory q = _queue();
        VM.warp(q.executeAfter);
        bytes memory action = abi.encodeCall(ISMRAccount.recoverOwner, (q.request.newOwner));
        bytes memory dispatch = abi.encodeCall(
            ISMRHost.executeFromExecutor, (bytes32(0), abi.encodePacked(address(host), uint256(0), action))
        );
        CostlyHostDispatch cost = new CostlyHostDispatch(address(new SMRDemoAccount(owner)));
        // Keep the enrolled host's storage. Both relayers encounter exactly the same code.
        VM.etch(address(host), address(cost).code);
        VM.expectCall(address(host), dispatch);
        VM.recordLogs();
        VM.expectRevert(bytes(""));
        module.finalize{gas: 200_000}(q.request);
        Vm.Log[] memory logs = VM.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(module)) {
                assert(logs[i].topics[0] != SMR.RecoveryFinalized.selector);
                assert(logs[i].topics[0] != SMR.PolicyChanged.selector);
            }
        }
        _assertQueued(q);

        VM.prank(address(0xFA11));
        module.finalize(q.request);
        _assertRotated(q.request);
    }

    function testWrongOwnerReadbackRollsBackOwnerPolicyAndBothQueues() public {
        Queued memory q = _queue();
        VM.warp(q.executeAfter);
        VM.mockCall(address(host), abi.encodeCall(ISMRAccount.recoveryOwner, ()), abi.encode(owner));
        VM.expectRevert(SMR.ExecutionFailed.selector);
        module.finalize(q.request);
        VM.clearMockedCalls();
        _assertQueued(q);
    }

    function testLostInstallationAfterHostCallRollsBackOwnerPolicyAndBothQueues() public {
        Queued memory q = _queue();
        VM.warp(q.executeAfter);
        bytes[] memory responses = new bytes[](2);
        responses[0] = abi.encode(true);
        responses[1] = abi.encode(false);
        VM.mockCalls(
            address(host),
            abi.encodeCall(ISMRHost.isModuleInstalled, (uint256(2), address(module), bytes(""))),
            responses
        );
        VM.expectRevert(SMR.ExecutionFailed.selector);
        module.finalize(q.request);
        VM.clearMockedCalls();
        _assertQueued(q);
    }

    function testSameAccountGuardCoversHostCallbackAndFinalReadbacks() public {
        SMRHost probe = new SMRHost(module, owner);
        SMR.Policy memory initial = initialPolicy();
        probe.install(initial);
        (uint64 target,, uint48 activateAfter) = module.pendingPolicyOf(address(probe));
        VM.warp(activateAfter);
        module.activatePolicy(address(probe), target, initial);

        SMR.Recovery memory request = _request();
        request.account = address(probe);
        request.epoch = target;
        request.nonce = 0;
        _schedule(request);
        (, uint48 executeAfter,) = module.pendingOf(address(probe));
        VM.warp(executeAfter);
        module.finalize(request);
        _assertRotated(request);
    }
}
