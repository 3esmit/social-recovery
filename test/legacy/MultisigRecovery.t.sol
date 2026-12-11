// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {MockENS} from "../mocks/MockENS.sol";
import {MockResolver} from "../mocks/MockResolver.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract MultisigRecoveryTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant DIRECT_GUARDIAN = address(0xA11CE);
    address private constant NEW_OWNER = address(0xB0B);
    uint256 private constant ENS_GUARDIAN_KEY = 0x2429;
    // namehash("guardian.eth")
    bytes32 private constant ENS_NODE = 0x9b06cab322c7c2ac4d96af674f721e24c46f82c2bd7bc29b6c7d0afc73aab747;

    MultisigRecovery private recovery;
    MockAccount private account;

    struct Request {
        bytes32 executeHash;
        bytes32 root;
        bytes callData;
        bytes32[] leafData;
        bytes32[] proofs;
        uint256[] indexes;
    }

    function setUp() public {
        MockENS ens = new MockENS();
        MockResolver resolver = new MockResolver();
        ens.setResolver(ENS_NODE, address(resolver));
        resolver.setAddr(ENS_NODE, VM.addr(ENS_GUARDIAN_KEY));
        recovery = new MultisigRecovery(ens);
        account = new MockAccount(recovery, address(this));
    }

    function testRecoverWithAddressAndEnsGuardians() public {
        Request memory request = _prepareRequest();
        bytes32 reveal = RecoveryHelper.partialReveal(request.executeHash);
        bytes32 commitment = RecoveryHelper.publicHash(reveal, request.root);
        account.setupRecovery(commitment, 1 days);

        bytes32 directApproval =
            RecoveryHelper.approveHash(request.leafData[0], reveal, address(account), request.callData);
        VM.prank(DIRECT_GUARDIAN);
        recovery.approve(directApproval, bytes32(0));

        bytes32 ensApproval =
            RecoveryHelper.approveHash(request.leafData[2], reveal, address(account), request.callData);
        _relayEnsApproval(ensApproval);

        recovery.execute(
            request.executeHash,
            request.root,
            address(account),
            request.callData,
            request.leafData,
            request.proofs,
            request.indexes
        );

        assert(account.owner() == NEW_OWNER);
        assert(recovery.nonce(address(account)) == 1);
        assert(recovery.used(address(account), commitment));
        (bytes32 activeHash,,) = recovery.active(address(account));
        assert(activeHash == bytes32(0));
        assert(!recovery.approved(request.leafData[0], directApproval));
        assert(!recovery.approved(request.leafData[2], ensApproval));
    }

    function _relayEnsApproval(bytes32 approval) private {
        bytes32 digest = RecoveryHelper.signingHash(address(recovery), block.chainid, approval, ENS_NODE);
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(ENS_GUARDIAN_KEY, digest);
        recovery.approvePreSigned(VM.addr(ENS_GUARDIAN_KEY), approval, ENS_NODE, abi.encodePacked(r, s, v));
    }

    function _prepareRequest() private view returns (Request memory request) {
        request.executeHash = RecoveryHelper.executeHash(
            RecoveryHelper.privateHash(bytes("smoke test password")),
            address(recovery),
            recovery.nonce(address(account))
        );
        request.callData = abi.encodeCall(MockAccount.recover, (NEW_OWNER));

        request.leafData = new bytes32[](4);
        request.leafData[0] = RecoveryHelper.leafHash(DIRECT_GUARDIAN, bytes32(0));
        request.leafData[1] = bytes32(uint256(60e18));
        request.leafData[2] = RecoveryHelper.leafHash(VM.addr(ENS_GUARDIAN_KEY), ENS_NODE);
        request.leafData[3] = bytes32(uint256(40e18));

        bytes32[] memory leaves = new bytes32[](4);
        leaves[0] = RecoveryHelper.treeLeaf(request.leafData[0], uint256(request.leafData[1]));
        leaves[1] = RecoveryHelper.treeLeaf(RecoveryHelper.leafHash(address(0xCAFE), bytes32(0)), 20e18);
        leaves[2] = RecoveryHelper.treeLeaf(request.leafData[2], uint256(request.leafData[3]));
        leaves[3] = RecoveryHelper.treeLeaf(RecoveryHelper.leafHash(address(0xF00D), bytes32(0)), 30e18);
        request.root = RecoveryHelper.merkleRoot(leaves);
        bool[] memory selected = new bool[](leaves.length);
        selected[0] = true;
        selected[2] = true;
        (request.proofs, request.indexes) = RecoveryHelper.multiProof(leaves, selected);
    }
}
