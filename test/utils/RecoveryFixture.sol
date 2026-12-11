// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {MockENS} from "../mocks/MockENS.sol";
import {RecoveryHelper} from "./RecoveryHelper.sol";

abstract contract RecoveryFixture {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address internal constant GUARDIAN = address(0xA11CE);
    address internal constant NEW_OWNER = address(0xB0B);

    MockENS internal registry;
    MultisigRecovery internal recovery;
    MockAccount internal account;

    struct Request {
        bytes32 executeHash;
        bytes32 root;
        address destination;
        bytes callData;
        bytes32[] leafData;
        bytes32[] proofs;
        uint256[] indexes;
    }

    function setUp() public virtual {
        registry = new MockENS();
        recovery = new MultisigRecovery(registry);
        account = new MockAccount(recovery, address(this));
    }

    function _opening(uint256 nonce) internal view returns (bytes32) {
        return
            RecoveryHelper.executeHash(
                RecoveryHelper.privateHash(bytes("test recovery secret")), address(recovery), nonce
            );
    }

    function _single(address destination, address guardian, uint256 weight, uint256 nonce, bytes memory callData)
        internal
        view
        returns (Request memory request)
    {
        request.executeHash = _opening(nonce);
        request.destination = destination;
        request.callData = callData;
        bytes32 id = RecoveryHelper.leafHash(guardian, bytes32(0));
        request.leafData = new bytes32[](2);
        request.leafData[0] = id;
        request.leafData[1] = bytes32(weight);
        request.root = RecoveryHelper.treeLeaf(id, weight);
        request.proofs = new bytes32[](0);
        request.indexes = new uint256[](0);
    }

    function _commitment(Request memory request) internal pure returns (bytes32) {
        return RecoveryHelper.publicHash(RecoveryHelper.partialReveal(request.executeHash), request.root);
    }

    function _enroll(Request memory request) internal {
        MockAccount(request.destination).setupRecovery(_commitment(request), 1 days);
    }

    function _approval(Request memory request, bytes32 leaf) internal pure returns (bytes32) {
        return RecoveryHelper.approveHash(
            leaf, RecoveryHelper.partialReveal(request.executeHash), request.destination, request.callData
        );
    }

    function _approveDirect(Request memory request, address guardian) internal {
        bytes32 digest = _approval(request, RecoveryHelper.leafHash(guardian, bytes32(0)));
        VM.prank(guardian);
        recovery.approve(digest, bytes32(0));
    }

    function _submit(Request memory request) internal {
        recovery.execute(
            request.executeHash,
            request.root,
            request.destination,
            request.callData,
            request.leafData,
            request.proofs,
            request.indexes
        );
    }
}
