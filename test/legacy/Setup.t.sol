// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {IERC2429} from "../../src/interfaces/IERC2429.sol";
import {IENS} from "../../src/interfaces/IENS.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract SetupTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant START = 10 days;
    uint256 private constant REQUESTED_AT = START + 2 days;
    uint256 private constant ACTIVE_DELAY = 3 days;
    uint256 private constant NEXT_DELAY = 1 hours;
    address private constant OTHER_ACCOUNT = address(0xA11CE);

    MultisigRecovery private recovery;
    bytes32 private firstHash;
    bytes32 private nextHash;

    function setUp() public {
        VM.warp(START);
        recovery = new MultisigRecovery(IENS(address(0)));
        firstHash = _commitment("first secret");
        nextHash = _commitment("next secret");
    }

    function testFirstSetupActivatesImmediately() public {
        VM.expectEmit(address(recovery));
        emit IERC2429.Activated(address(this));
        recovery.setup(firstHash, ACTIVE_DELAY);

        _assertActive(address(this), firstHash, ACTIVE_DELAY, START);
        _assertPending(bytes32(0), 0, 0);
        assert(recovery.used(address(this), firstHash));
    }

    function testZeroCommitmentRejected() public {
        VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        recovery.setup(bytes32(0), ACTIVE_DELAY);
        assert(!recovery.used(address(this), bytes32(0)));
        _assertActive(address(this), bytes32(0), 0, 0);
    }

    function testCommitmentReuseIsScopedToAccount() public {
        recovery.setup(firstHash, ACTIVE_DELAY);
        VM.expectRevert(MultisigRecovery.CommitmentAlreadyUsed.selector);
        recovery.setup(firstHash, NEXT_DELAY);

        assert(!recovery.used(OTHER_ACCOUNT, firstHash));
        VM.prank(OTHER_ACCOUNT);
        recovery.setup(firstHash, NEXT_DELAY);

        assert(recovery.used(OTHER_ACCOUNT, firstHash));
        _assertActive(OTHER_ACCOUNT, firstHash, NEXT_DELAY, START);
        _assertActive(address(this), firstHash, ACTIVE_DELAY, START);
        _assertPending(bytes32(0), 0, 0);
    }

    function testActivationAtExactActiveDelay() public {
        _requestReplacement();
        VM.warp(REQUESTED_AT + ACTIVE_DELAY - 1);
        VM.expectRevert(MultisigRecovery.SetupDelayPending.selector);
        recovery.activate(address(this));
        _assertActive(address(this), firstHash, ACTIVE_DELAY, START);
        _assertPending(nextHash, NEXT_DELAY, REQUESTED_AT);

        VM.warp(REQUESTED_AT + ACTIVE_DELAY);
        VM.expectEmit(address(recovery));
        emit IERC2429.Activated(address(this));
        VM.prank(OTHER_ACCOUNT);
        recovery.activate(address(this));

        _assertActive(address(this), nextHash, NEXT_DELAY, REQUESTED_AT);
        _assertPending(bytes32(0), 0, 0);
    }

    function testReplacingPendingSetupRestartsDelay() public {
        _requestReplacement();
        uint256 secondRequest = REQUESTED_AT + ACTIVE_DELAY - 1;
        VM.warp(secondRequest);
        bytes32 finalHash = _commitment("last secret");
        VM.expectEmit(address(recovery));
        emit IERC2429.SetupRequested(address(this), secondRequest + ACTIVE_DELAY);
        recovery.setup(finalHash, 0);

        VM.warp(REQUESTED_AT + ACTIVE_DELAY);
        VM.expectRevert(MultisigRecovery.SetupDelayPending.selector);
        recovery.activate(address(this));

        VM.warp(secondRequest + ACTIVE_DELAY + 1);
        recovery.activate(address(this));
        _assertActive(address(this), finalHash, 0, secondRequest);
        assert(recovery.used(address(this), nextHash));
    }

    function testOnlyAccountCanCancelItsPendingSetup() public {
        _requestReplacement();
        VM.prank(OTHER_ACCOUNT);
        VM.expectRevert(MultisigRecovery.NoPendingSetup.selector);
        recovery.cancelSetup();
        _assertPending(nextHash, NEXT_DELAY, REQUESTED_AT);

        VM.expectEmit(address(recovery));
        emit IERC2429.SetupRequested(address(this), 0);
        recovery.cancelSetup();
        _assertActive(address(this), firstHash, ACTIVE_DELAY, START);
        _assertPending(bytes32(0), 0, 0);
        VM.expectRevert(MultisigRecovery.CommitmentAlreadyUsed.selector);
        recovery.setup(nextHash, NEXT_DELAY);
    }

    function testCancelAndActivateRequirePendingSetup() public {
        recovery.setup(firstHash, ACTIVE_DELAY);
        VM.expectRevert(MultisigRecovery.NoPendingSetup.selector);
        recovery.cancelSetup();
        VM.expectRevert(MultisigRecovery.NoPendingSetup.selector);
        recovery.activate(address(this));
    }

    function testMaximumDelaySaturatesEventAndAllowsCancellation() public {
        recovery.setup(firstHash, type(uint256).max);
        VM.expectEmit(address(recovery));
        emit IERC2429.SetupRequested(address(this), type(uint256).max);
        recovery.setup(nextHash, 0);
        _assertPending(nextHash, 0, START);

        VM.warp(type(uint64).max);
        VM.expectRevert(MultisigRecovery.SetupDelayPending.selector);
        recovery.activate(address(this));
        recovery.cancelSetup();
        _assertActive(address(this), firstHash, type(uint256).max, START);
        _assertPending(bytes32(0), 0, 0);
    }

    function testLongRepresentableDelayCanElapse() public {
        uint256 delay = type(uint48).max;
        recovery.setup(firstHash, delay);
        recovery.setup(nextHash, NEXT_DELAY);
        VM.warp(START + delay);
        recovery.activate(address(this));
        _assertActive(address(this), nextHash, NEXT_DELAY, START);
    }

    function _requestReplacement() private {
        recovery.setup(firstHash, ACTIVE_DELAY);
        VM.warp(REQUESTED_AT);
        VM.expectEmit(address(recovery));
        emit IERC2429.SetupRequested(address(this), REQUESTED_AT + ACTIVE_DELAY);
        recovery.setup(nextHash, NEXT_DELAY);
    }

    function _commitment(bytes memory secret) private view returns (bytes32) {
        bytes32 root = RecoveryHelper.treeLeaf(RecoveryHelper.leafHash(OTHER_ACCOUNT, bytes32(0)), 100e18);
        bytes32 opening = RecoveryHelper.executeHash(
            RecoveryHelper.privateHash(secret), address(recovery), recovery.nonce(address(this))
        );
        return RecoveryHelper.publicHash(RecoveryHelper.partialReveal(opening), root);
    }

    function _assertActive(address account, bytes32 expectedHash, uint256 expectedDelay, uint256 expectedTime)
        private
        view
    {
        (bytes32 publicHash, uint256 delay, uint256 timestamp) = recovery.active(account);
        assert(publicHash == expectedHash);
        assert(delay == expectedDelay);
        assert(timestamp == expectedTime);
    }

    function _assertPending(bytes32 expectedHash, uint256 expectedDelay, uint256 expectedTime) private view {
        (bytes32 publicHash, uint256 delay, uint256 timestamp) = recovery.pending(address(this));
        assert(publicHash == expectedHash);
        assert(delay == expectedDelay);
        assert(timestamp == expectedTime);
    }
}
