// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {IERC2429} from "../../src/interfaces/IERC2429.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {RecoveryFixture} from "../utils/RecoveryFixture.sol";

contract CallbackAccount is MockAccount {
    uint256 public constant REQUIRED_CALLBACK_GAS = 500_000;
    bytes public nestedFailure;

    error InsufficientCallbackGas();

    constructor(IERC2429 singleton, address owner_) MockAccount(singleton, owner_) {}

    function recoverWithGasRequirement(address newOwner) external {
        if (gasleft() < REQUIRED_CALLBACK_GAS) revert InsufficientCallbackGas();
        recover(newOwner);
    }

    function recoverAndCheckGuard(address newOwner) external {
        recover(newOwner);
        // An inert nested request distinguishes the mutex from commitment and proof validation.
        bytes32[] memory empty = new bytes32[](0);
        try RECOVERY.execute(0, 0, address(this), "", empty, empty, new uint256[](0)) {}
        catch (bytes memory reason) {
            nestedFailure = reason;
        }
    }
}

contract ExecutionCallbacksTest is RecoveryFixture {
    function testLimitedGasFailurePreservesBothPoliciesAndApprovalForRetry() public {
        CallbackAccount wallet = new CallbackAccount(recovery, address(this));
        bytes memory callData = abi.encodeCall(CallbackAccount.recoverWithGasRequirement, (NEW_OWNER));
        Request memory request = _single(address(wallet), GUARDIAN, 100e18, 0, callData);
        _enroll(request);
        Request memory replacement = _single(address(wallet), address(0xD00D), 100e18, 0, callData);
        _enroll(replacement);
        _approveDirect(request, GUARDIAN);
        uint256 enrolledAt = block.timestamp;
        uint256 budget = wallet.REQUIRED_CALLBACK_GAS();

        VM.expectRevert(MultisigRecovery.RecoveryCallFailed.selector);
        VM.prank(address(0x1111));
        recovery.execute{gas: budget}(
            request.executeHash,
            request.root,
            request.destination,
            request.callData,
            request.leafData,
            request.proofs,
            request.indexes
        );

        (bytes32 active, uint256 delay, uint256 since) = recovery.active(address(wallet));
        assert(active == _commitment(request) && delay == 1 days && since == enrolledAt);
        (bytes32 pending, uint256 pendingDelay, uint256 pendingSince) = recovery.pending(address(wallet));
        assert(pending == _commitment(replacement) && pendingDelay == 1 days && pendingSince == enrolledAt);
        assert(recovery.used(address(wallet), active) && recovery.used(address(wallet), pending));
        assert(wallet.owner() == address(this) && recovery.nonce(address(wallet)) == 0);
        assert(recovery.approved(request.leafData[0], _approval(request, request.leafData[0])));

        _submit(request);
        assert(wallet.owner() == NEW_OWNER && recovery.nonce(address(wallet)) == 1);
    }

    function testExecuteGuardRejectsNestedCallback() public {
        CallbackAccount wallet = new CallbackAccount(recovery, address(this));
        bytes memory callData = abi.encodeCall(CallbackAccount.recoverAndCheckGuard, (NEW_OWNER));
        Request memory request = _single(address(wallet), GUARDIAN, 100e18, 0, callData);
        _enroll(request);
        _approveDirect(request, GUARDIAN);
        _submit(request);

        assert(
            keccak256(wallet.nestedFailure())
                == keccak256(abi.encodeWithSelector(MultisigRecovery.ReentrantExecution.selector))
        );
        assert(wallet.owner() == NEW_OWNER && recovery.nonce(address(wallet)) == 1);
    }
}
