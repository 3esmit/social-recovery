// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {MerkleMultiProof} from "../../src/libraries/MerkleMultiProof.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract MerkleMultiProofTest {
    struct Proof {
        bytes32 root;
        bytes32[] leaves;
        bytes32[] siblings;
        uint256[] indexes;
    }

    // ABI boundary supplies calldata arrays to the production verifier.
    function verify(Proof calldata proof) external pure returns (bool) {
        return MerkleMultiProof.verify(proof.root, proof.leaves, proof.siblings, proof.indexes);
    }

    function testEipFourLeafExample() public view {
        Proof memory proof = _eipExample();
        assert(this.verify(proof));
    }

    function testIndependentPairsCanBeComputedInReverseOrder() public view {
        Proof memory proof = _eipExample();
        // Compute C/D first, A/B second, then concatenate A/B with C/D.
        proof.indexes = _schedule([uint256(1), 3, 0, 2, 5, 4]);
        assert(this.verify(proof));
    }

    function testRejectsSwappedChildren() public view {
        Proof memory proof = _eipExample();
        (proof.indexes[0], proof.indexes[1]) = (proof.indexes[1], proof.indexes[0]);
        assert(!this.verify(proof));
    }

    function testRejectsOutOfRangeIndex() public view {
        Proof memory proof = _eipExample();
        proof.indexes[0] = type(uint256).max;
        assert(!this.verify(proof));
    }

    function testRejectsForwardReference() public view {
        Proof memory proof = _eipExample();
        proof.indexes[0] = 4; // Slot 4 is created by the first pair.
        assert(!this.verify(proof));
    }

    function testRejectsOddIndexCount() public view {
        Proof memory proof = _eipExample();
        uint256[] memory indexes = new uint256[](proof.indexes.length + 1);
        for (uint256 i; i < proof.indexes.length; ++i) {
            indexes[i] = proof.indexes[i];
        }
        proof.indexes = indexes;
        assert(!this.verify(proof));
    }

    function testRejectsSameIndexTwiceInOnePair() public view {
        Proof memory proof;
        proof.leaves = new bytes32[](2);
        proof.leaves[0] = _leaf(address(1));
        proof.leaves[1] = proof.leaves[0];
        proof.root = RecoveryHelper.merkleRoot(proof.leaves);
        proof.indexes = new uint256[](2); // [0,0] would produce the right hash.
        assert(!this.verify(proof));
    }

    function testRejectsReuseAcrossPairs() public view {
        Proof memory proof = _eipExample();
        // Equal hashes at two positions ensure a root comparison alone would pass.
        proof.leaves[1] = proof.leaves[0];
        proof.root = _parent(_parent(proof.leaves[0], proof.siblings[0]), _parent(proof.leaves[1], proof.siblings[1]));
        proof.indexes[2] = 0;
        assert(!this.verify(proof));
    }

    function testRejectsUnusedDisclosedLeaf() public view {
        Proof memory proof;
        proof.leaves = new bytes32[](3);
        proof.leaves[0] = _leaf(address(1));
        proof.leaves[1] = _leaf(address(2));
        proof.leaves[2] = _leaf(address(3));
        proof.root = _parent(proof.leaves[0], proof.leaves[1]);
        proof.indexes = new uint256[](2);
        proof.indexes[1] = 1; // The valid root covers only the first two leaves.
        assert(!this.verify(proof));
    }

    function testRejectsWrongRoot() public view {
        Proof memory proof = _eipExample();
        proof.root ^= bytes32(uint256(1));
        assert(!this.verify(proof));
    }

    function testSingleLeafIsItsOwnRoot() public view {
        Proof memory proof;
        proof.leaves = new bytes32[](1);
        proof.leaves[0] = _leaf(address(1));
        proof.root = proof.leaves[0];
        assert(this.verify(proof));
        proof.root ^= bytes32(uint256(1));
        assert(!this.verify(proof));
    }

    function testRejectsEmptyDisclosure() public view {
        Proof memory proof;
        proof.siblings = new bytes32[](1);
        proof.siblings[0] = _leaf(address(1));
        proof.root = proof.siblings[0];
        assert(!this.verify(proof));
    }

    function testCombinedInputLimit() public view {
        assert(this.verify(_proofWithSiblings(255))); // One leaf and 255 sibling nodes.
        assert(!this.verify(_proofWithSiblings(256)));
    }

    function _eipExample() private pure returns (Proof memory proof) {
        bytes32[] memory tree = new bytes32[](4);
        tree[0] = _leaf(address(1));
        tree[1] = _leaf(address(2));
        tree[2] = _leaf(address(3));
        tree[3] = _leaf(address(4));
        proof.root = RecoveryHelper.merkleRoot(tree);
        proof.leaves = new bytes32[](2);
        proof.leaves[0] = tree[0];
        proof.leaves[1] = tree[2];
        proof.siblings = new bytes32[](2);
        proof.siblings[0] = tree[1];
        proof.siblings[1] = tree[3];
        proof.indexes = _schedule([uint256(0), 2, 1, 3, 4, 5]);
    }

    function _leaf(address guardian) private pure returns (bytes32) {
        return RecoveryHelper.treeLeaf(RecoveryHelper.leafHash(guardian, bytes32(0)), 50e18);
    }

    function _schedule(uint256[6] memory pairs) private pure returns (uint256[] memory indexes) {
        indexes = new uint256[](pairs.length);
        for (uint256 i; i < pairs.length; ++i) {
            indexes[i] = pairs[i];
        }
    }

    function _parent(bytes32 left, bytes32 right) private pure returns (bytes32) {
        bytes32[] memory pair = new bytes32[](2);
        pair[0] = left;
        pair[1] = right;
        return RecoveryHelper.merkleRoot(pair);
    }

    function _proofWithSiblings(uint256 siblings) private pure returns (Proof memory proof) {
        proof.leaves = new bytes32[](1);
        proof.leaves[0] = _leaf(address(1));
        proof.root = proof.leaves[0];
        proof.siblings = new bytes32[](siblings);
        proof.indexes = new uint256[](2 * siblings);
        uint256 leftIndex;
        for (uint256 i; i < siblings; ++i) {
            proof.siblings[i] = bytes32(i + 1);
            proof.indexes[2 * i] = leftIndex;
            proof.indexes[2 * i + 1] = i + 1;
            leftIndex = siblings + 1 + i;
            proof.root = _parent(proof.root, proof.siblings[i]);
        }
    }
}
