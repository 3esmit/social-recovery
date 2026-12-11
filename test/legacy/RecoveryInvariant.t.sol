// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {IERC2429} from "../../src/interfaces/IERC2429.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {RecoveryFixture} from "../utils/RecoveryFixture.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract RecoveryHandler is RecoveryFixture {
    uint256 private executions;
    uint256 private proposals;
    IERC2429.RecoverySet private expectedActive;
    IERC2429.RecoverySet private expectedPending;
    mapping(bytes32 digest => bool) private authorized;
    mapping(bytes32 digest => bool) private consumed;
    bool private previousReenrolled;
    bytes32 private previousApproval;

    function approve(bool reenroll) external {
        _ensurePolicy();
        Request memory request = _request(executions, reenroll);
        _approveDirect(request, GUARDIAN);
        authorized[_approval(request, request.leafData[0])] = true;
    }

    function proposeReplacement(bytes32 salt) external {
        _ensurePolicy();
        // Keep the pending commitment distinct even when the fuzzer repeats a salt.
        Request memory proposal = _request(executions, false);
        proposal.executeHash = RecoveryHelper.executeHash(
            RecoveryHelper.privateHash(abi.encode(++proposals, salt)), address(recovery), executions
        );
        VM.prank(account.owner());
        _enroll(proposal);
        expectedPending = _registered(_commitment(proposal));
    }

    function execute(bool reenroll) external {
        Request memory request = _request(executions, reenroll);
        bytes32 digest = _approval(request, request.leafData[0]);
        if (expectedActive.publicHash == bytes32(0)) {
            VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        } else if (!authorized[digest]) {
            VM.expectRevert(abi.encodeWithSelector(MultisigRecovery.MissingApproval.selector, request.leafData[0]));
        } else {
            _submit(request);
            assert(!consumed[digest]);
            consumed[digest] = true;
            authorized[digest] = false;
            previousApproval = digest;
            previousReenrolled = reenroll;
            ++executions;
            if (reenroll) expectedActive = _registered(_policy(executions));
            else delete expectedActive;
            delete expectedPending;
            return;
        }
        _submit(request);
    }

    function retryPreviousExecution() external {
        Request memory previous = _request(executions - 1, previousReenrolled);
        VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        _submit(previous);
    }

    function checkState() external view {
        assert(recovery.nonce(address(account)) == executions);
        (bytes32 hash, uint256 delay, uint256 since) = recovery.active(address(account));
        assert(
            hash == expectedActive.publicHash && delay == expectedActive.setupDelay && since == expectedActive.timestamp
        );
        (hash, delay, since) = recovery.pending(address(account));
        assert(
            hash == expectedPending.publicHash && delay == expectedPending.setupDelay
                && since == expectedPending.timestamp
        );
        bytes32 leaf = RecoveryHelper.leafHash(GUARDIAN, 0);
        assert(!recovery.approved(leaf, previousApproval));
    }

    function _ensurePolicy() private {
        if (expectedActive.publicHash != bytes32(0)) return;
        Request memory request = _request(executions, false);
        VM.prank(account.owner());
        _enroll(request);
        expectedActive = _registered(_commitment(request));
    }

    function _registered(bytes32 hash) private view returns (IERC2429.RecoverySet memory) {
        return IERC2429.RecoverySet({publicHash: hash, setupDelay: 1 days, timestamp: block.timestamp});
    }

    function _policy(uint256 round) private view returns (bytes32) {
        return _commitment(_single(address(account), GUARDIAN, 100e18, round, ""));
    }

    function _request(uint256 round, bool reenroll) private view returns (Request memory) {
        address newOwner = round % 2 == 0 ? NEW_OWNER : address(this);
        bytes memory callData = reenroll
            ? abi.encodeCall(MockAccount.recoverAndSetup, (newOwner, _policy(round + 1), 1 days))
            : abi.encodeCall(MockAccount.recover, (newOwner));
        return _single(address(account), GUARDIAN, 100e18, round, callData);
    }
}

contract RecoveryInvariantTest is StdInvariant {
    RecoveryHandler private handler;

    function setUp() public {
        handler = new RecoveryHandler();
        handler.setUp();
        // Every campaign starts by observing both postconditions with a pending replacement.
        handler.proposeReplacement(0);
        handler.approve(false);
        handler.execute(false);
        handler.checkState();
        handler.proposeReplacement(0);
        handler.approve(true);
        handler.execute(true);
        handler.checkState();

        bytes4[] memory selectors = new bytes4[](4);
        selectors[0] = handler.approve.selector;
        selectors[1] = handler.proposeReplacement.selector;
        selectors[2] = handler.execute.selector;
        selectors[3] = handler.retryPreviousExecution.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_noncePoliciesAndOneUseApprovals() public view {
        handler.checkState();
    }
}
