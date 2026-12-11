// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {MockENS} from "../mocks/MockENS.sol";
import {MockResolver} from "../mocks/MockResolver.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

/// @notice Cross-language fixture, regenerated with python3 scripts/generate-ui-vectors.py.
contract UiVectorsTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    // Public default Anvil test accounts.
    string private constant MNEMONIC = "test test test test test test test test test test test junk";

    struct Request {
        address recovery;
        address account;
        address newOwner;
        uint256 chainId;
        bytes32 executeHash;
        bytes32 reveal;
        bytes callData;
    }

    struct Guardian {
        address signer;
        bytes32 ensNode;
        uint256 weight;
        bytes32 leafHash;
        bytes32 treeLeaf;
        bytes32 approveHash;
        bytes32 signingHash;
    }

    function testSharedVectorsRecoverWithAddressAndEnsApprovals() public {
        // The committed fixture has a file-specific read-only permission in foundry.toml.
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = VM.readFile("test/vectors/erc2429-ui.json");
        Request memory req = _request(json);
        Guardian[3] memory guardians;
        bytes32[] memory leaves = new bytes32[](3);
        for (uint256 i; i < leaves.length; ++i) {
            guardians[i] = _guardian(json, i, req);
            leaves[i] = guardians[i].treeLeaf;
        }

        bytes32 root = RecoveryHelper.merkleRoot(leaves);
        bytes32 commitment = RecoveryHelper.publicHash(req.reveal, root);
        VM.assertEq(root, VM.parseJsonBytes32(json, ".merkleRoot"));
        VM.assertEq(commitment, VM.parseJsonBytes32(json, ".publicHash"));

        bool[] memory selected = VM.parseJsonBoolArray(json, ".multiproof.selected");
        (bytes32[] memory proofs, uint256[] memory indexes) = RecoveryHelper.multiProof(leaves, selected);
        VM.assertEq(proofs, VM.parseJsonBytes32Array(json, ".multiproof.proofs"));
        VM.assertEq(indexes, VM.parseJsonUintArray(json, ".multiproof.indexes"));

        VM.chainId(req.chainId);
        _installAtFixtureAddresses(req, guardians[2]);
        bytes32[] memory disclosed = new bytes32[](4);
        disclosed[0] = guardians[0].leafHash;
        disclosed[1] = bytes32(guardians[0].weight);
        disclosed[2] = guardians[2].leafHash;
        disclosed[3] = bytes32(guardians[2].weight);

        MultisigRecovery recovery = MultisigRecovery(req.recovery);
        VM.prank(req.account);
        recovery.setup(commitment, 0);
        VM.prank(guardians[0].signer);
        recovery.approve(guardians[0].approveHash, bytes32(0));
        VM.assertEq(VM.parseJsonUint(json, ".signature.guardianIndex"), 2);
        bytes memory signature = _checkSignature(json, guardians[2]);
        recovery.approvePreSigned(guardians[2].signer, guardians[2].approveHash, guardians[2].ensNode, signature);
        recovery.execute(req.executeHash, root, req.account, req.callData, disclosed, proofs, indexes);
        VM.assertEq(MockAccount(req.account).owner(), req.newOwner);
        VM.assertEq(recovery.nonce(req.account), 1);
    }

    function _request(string memory json) private pure returns (Request memory req) {
        req.recovery = VM.parseJsonAddress(json, ".recoveryContract");
        req.account = VM.parseJsonAddress(json, ".account");
        req.newOwner = VM.parseJsonAddress(json, ".newOwner");
        req.chainId = VM.parseJsonUint(json, ".chainId");
        uint256 nonce = VM.parseJsonUint(json, ".setupNonce");
        bytes32 privateHash = RecoveryHelper.privateHash(VM.parseJsonBytes(json, ".userSecretData"));
        VM.assertEq(privateHash, VM.parseJsonBytes32(json, ".privateHash"));
        req.executeHash = RecoveryHelper.executeHash(privateHash, req.recovery, nonce);
        VM.assertEq(req.executeHash, VM.parseJsonBytes32(json, ".executeHash"));
        req.reveal = RecoveryHelper.partialReveal(req.executeHash);
        VM.assertEq(req.reveal, VM.parseJsonBytes32(json, ".partialReveal"));
        req.callData = abi.encodeCall(MockAccount.recover, (req.newOwner));
        VM.assertEq(req.callData, VM.parseJsonBytes(json, ".calldata"));
    }

    function _guardian(string memory json, uint256 i, Request memory req) private pure returns (Guardian memory g) {
        string memory path = string.concat(".guardians[", VM.toString(i), "]");
        g.signer = VM.parseJsonAddress(json, string.concat(path, ".address"));
        g.ensNode = VM.parseJsonBytes32(json, string.concat(path, ".ensNode"));
        g.weight = VM.parseJsonUint(json, string.concat(path, ".weight"));
        g.leafHash = RecoveryHelper.leafHash(g.signer, g.ensNode);
        g.treeLeaf = RecoveryHelper.treeLeaf(g.leafHash, g.weight);
        g.approveHash = RecoveryHelper.approveHash(g.leafHash, req.reveal, req.account, req.callData);
        g.signingHash = RecoveryHelper.signingHash(req.recovery, req.chainId, g.approveHash, g.ensNode);
        VM.assertEq(g.leafHash, VM.parseJsonBytes32(json, string.concat(path, ".leafHash")));
        VM.assertEq(g.treeLeaf, VM.parseJsonBytes32(json, string.concat(path, ".treeLeaf")));
        VM.assertEq(g.approveHash, VM.parseJsonBytes32(json, string.concat(path, ".approveHash")));
        VM.assertEq(g.signingHash, VM.parseJsonBytes32(json, string.concat(path, ".signingHash")));
    }

    function _checkSignature(string memory json, Guardian memory guardian)
        private
        pure
        returns (bytes memory signature)
    {
        // Derive only the public Anvil test key used by the shared fixture.
        // forge-lint: disable-next-line(unsafe-cheatcode)
        uint256 key = VM.deriveKey(MNEMONIC, 3);
        VM.assertEq(VM.addr(key), guardian.signer);
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(key, guardian.signingHash);
        signature = abi.encodePacked(r, s, v);
        VM.assertEq(signature, VM.parseJsonBytes(json, ".signature.bytes"));
    }

    function _installAtFixtureAddresses(Request memory req, Guardian memory ensGuardian) private {
        MockENS registry = new MockENS();
        MockResolver resolver = new MockResolver();
        registry.setResolver(ensGuardian.ensNode, address(resolver));
        resolver.setAddr(ensGuardian.ensNode, ensGuardian.signer);
        // Copy runtime bytecode with the correct immutable registry and recovery addresses.
        VM.etch(req.recovery, address(new MultisigRecovery(registry)).code);
        VM.etch(req.account, address(new MockAccount(MultisigRecovery(req.recovery), address(this))).code);
    }
}
