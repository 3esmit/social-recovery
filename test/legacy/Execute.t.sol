// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {IERC2429} from "../../src/interfaces/IERC2429.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {MockResolver} from "../mocks/MockResolver.sol";
import {RecoveryFixture} from "../utils/RecoveryFixture.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract ExecuteTest is RecoveryFixture {
    address private constant NEXT_GUARDIAN = address(0xD00D);
    address private constant SECOND_OWNER = address(0xCA11);
    uint256 private constant ENS_KEY = 0x2429;
    // namehash("guardian.eth")
    bytes32 private constant NODE = 0x9b06cab322c7c2ac4d96af674f721e24c46f82c2bd7bc29b6c7d0afc73aab747;

    function testTwoOfThreeRecoverDuringPendingSetup() public {
        MockResolver resolver = new MockResolver();
        registry.setResolver(NODE, address(resolver));
        resolver.setAddr(NODE, VM.addr(ENS_KEY));
        Request memory request = _twoOfThree();
        _enroll(request);
        // A replacement would give one different guardian the entire threshold.
        Request memory replacement = _ownerRequest(NEXT_GUARDIAN, 0, SECOND_OWNER);
        _enroll(replacement);
        (bytes32 proposed,,) = recovery.pending(address(account));
        assert(proposed == _commitment(replacement));

        _approveDirect(request, GUARDIAN);
        _relayEnsApproval(request);
        bytes32 directApproval = _approval(request, request.leafData[0]);
        bytes32 ensApproval = _approval(request, request.leafData[2]);
        assert(recovery.approved(request.leafData[0], directApproval));
        assert(recovery.approved(request.leafData[2], ensApproval));

        VM.expectEmit(address(recovery));
        emit IERC2429.Execution(address(account), true);
        _submit(request);

        assert(account.owner() == NEW_OWNER && recovery.nonce(address(account)) == 1);
        (bytes32 active,,) = recovery.active(address(account));
        (bytes32 pending,,) = recovery.pending(address(account));
        assert(active == bytes32(0) && pending == bytes32(0));
        assert(!recovery.approved(request.leafData[0], directApproval));
        assert(!recovery.approved(request.leafData[2], ensApproval));
    }

    function testFirstRelayerExecutesApprovedCallExactlyOnce() public {
        Request memory request = _ownerRequest(GUARDIAN, 0, NEW_OWNER);
        _enroll(request);
        _approveDirect(request, GUARDIAN);

        VM.prank(address(0x1111));
        _submit(request);
        VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        VM.prank(address(0x2222));
        _submit(request);
        assert(account.owner() == NEW_OWNER && recovery.nonce(address(account)) == 1);
    }

    function testRecoverAndSetupInstallsWorkingNextPolicy() public {
        Request memory next = _ownerRequest(NEXT_GUARDIAN, 1, SECOND_OWNER);
        bytes memory rotate = abi.encodeCall(MockAccount.recoverAndSetup, (NEW_OWNER, _commitment(next), 6 hours));
        Request memory first = _single(address(account), GUARDIAN, 100e18, 0, rotate);
        _enroll(first);
        _approveDirect(first, GUARDIAN);
        _submit(first);

        (bytes32 activeHash, uint256 delay,) = recovery.active(address(account));
        assert(account.owner() == NEW_OWNER && recovery.nonce(address(account)) == 1);
        assert(activeHash == _commitment(next) && delay == 6 hours);
        _approveDirect(next, NEXT_GUARDIAN);
        _submit(next);
        assert(account.owner() == SECOND_OWNER && recovery.nonce(address(account)) == 2);
    }

    function testPreviousOpeningAndStoredApprovalFailAfterReenrollment() public {
        Request memory first = _ownerRequest(GUARDIAN, 0, NEW_OWNER);
        Request memory old = _ownerRequest(GUARDIAN, 0, SECOND_OWNER);
        _enroll(first);
        _approveDirect(first, GUARDIAN);
        _approveDirect(old, GUARDIAN);
        _submit(first);

        // Same guardian, tree, destination and call bytes as the unused approval. Only the nonce changes.
        Request memory fresh = _ownerRequest(GUARDIAN, recovery.nonce(address(account)), SECOND_OWNER);
        VM.prank(NEW_OWNER);
        _enroll(fresh);
        assert(recovery.approved(old.leafData[0], _approval(old, old.leafData[0])));
        VM.expectRevert(MultisigRecovery.InvalidCommitment.selector);
        _submit(old);
        VM.expectRevert(abi.encodeWithSelector(MultisigRecovery.MissingApproval.selector, fresh.leafData[0]));
        _submit(fresh);

        _approveDirect(fresh, GUARDIAN);
        _submit(fresh);
        assert(account.owner() == SECOND_OWNER && recovery.nonce(address(account)) == 2);
    }

    function _ownerRequest(address guardian, uint256 nonce, address owner) private view returns (Request memory) {
        return _single(address(account), guardian, 100e18, nonce, abi.encodeCall(MockAccount.recover, (owner)));
    }

    function _twoOfThree() private view returns (Request memory request) {
        request.destination = address(account);
        request.executeHash = _opening(recovery.nonce(request.destination));
        request.callData = abi.encodeCall(MockAccount.recover, (NEW_OWNER));
        bytes32[] memory leaves = new bytes32[](3);
        request.leafData = new bytes32[](4);
        request.leafData[0] = RecoveryHelper.leafHash(GUARDIAN, 0);
        request.leafData[1] = bytes32(uint256(50e18));
        request.leafData[2] = RecoveryHelper.leafHash(VM.addr(ENS_KEY), NODE);
        request.leafData[3] = bytes32(uint256(50e18));
        leaves[0] = RecoveryHelper.treeLeaf(request.leafData[0], 50e18);
        leaves[1] = RecoveryHelper.treeLeaf(RecoveryHelper.leafHash(address(0x3333), 0), 50e18);
        leaves[2] = RecoveryHelper.treeLeaf(request.leafData[2], 50e18);
        request.root = RecoveryHelper.merkleRoot(leaves);
        bool[] memory selected = new bool[](3);
        selected[0] = true;
        selected[2] = true;
        (request.proofs, request.indexes) = RecoveryHelper.multiProof(leaves, selected);
    }

    function _relayEnsApproval(Request memory request) private {
        bytes32 approval = _approval(request, request.leafData[2]);
        bytes32 digest = RecoveryHelper.signingHash(address(recovery), block.chainid, approval, NODE);
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(ENS_KEY, digest);
        recovery.approvePreSigned(VM.addr(ENS_KEY), approval, NODE, abi.encodePacked(r, s, v));
    }
}
