// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {MerkleMultiProof} from "../../src/libraries/MerkleMultiProof.sol";

/// @notice Client-side encodings and ordered tree construction for ERC-2429 test fixtures.
library RecoveryHelper {
    error InvalidTree();

    function leafHash(address signer, bytes32 ensNode) internal pure returns (bytes32) {
        if (ensNode != bytes32(0)) return keccak256(abi.encodePacked(bytes1(0x01), ensNode));
        return keccak256(abi.encodePacked(bytes1(0x00), bytes32(uint256(uint160(signer)))));
    }

    function treeLeaf(bytes32 guardianId, uint256 weight) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(guardianId, weight));
    }

    function privateHash(bytes memory userSecret) internal pure returns (bytes32) {
        return keccak256(userSecret);
    }

    function executeHash(bytes32 privateHash_, address recovery, uint256 nonce) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(privateHash_, recovery, nonce));
    }

    function partialReveal(bytes32 executeHash_) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(executeHash_));
    }

    function publicHash(bytes32 partialReveal_, bytes32 root) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(partialReveal_, keccak256(abi.encodePacked(root))));
    }

    function approveHash(bytes32 guardianId, bytes32 partialReveal_, address account, bytes memory callData)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(guardianId, partialReveal_, account, callData));
    }

    function signingHash(address recovery, uint256 chainId, bytes32 approveHash_, bytes32 ensNode)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(hex"1900", recovery, chainId, approveHash_, ensNode));
    }

    /// @notice Pair neighbors in input order, promoting an unpaired final node unchanged at each level.
    function merkleRoot(bytes32[] memory leaves) internal pure returns (bytes32) {
        if (leaves.length == 0) revert InvalidTree();
        return _root(leaves, 0, leaves.length);
    }

    struct Builder {
        bytes32[] leaves;
        // prefix[i] is the number of selected leaves strictly before position i.
        uint256[] prefix;
        bytes32[] proofs;
        uint256[] indexes;
        uint256 nextProof;
        uint256 nextPair;
    }

    /// @notice Supply selected leaves to execute in their original left-to-right order.
    function multiProof(bytes32[] memory treeLeaves, bool[] memory selected)
        internal
        pure
        returns (bytes32[] memory proofs, uint256[] memory indexes)
    {
        uint256 size = treeLeaves.length;
        if (size == 0 || selected.length != size) revert InvalidTree();
        Builder memory builder;
        builder.leaves = treeLeaves;
        builder.prefix = new uint256[](size + 1);
        for (uint256 i; i < size; ++i) {
            builder.prefix[i + 1] = builder.prefix[i] + (selected[i] ? 1 : 0);
        }
        uint256 disclosed = builder.prefix[size];
        if (disclosed == 0 || disclosed > MerkleMultiProof.MAX_INPUTS) revert InvalidTree();
        uint256 proofCount = _proofCount(builder.prefix, 0, size);
        uint256 inputs = disclosed + proofCount;
        if (inputs > MerkleMultiProof.MAX_INPUTS) revert InvalidTree();
        builder.proofs = new bytes32[](proofCount);
        builder.indexes = new uint256[](2 * (inputs - 1));
        _emitSubtree(builder, 0, size);
        return (builder.proofs, builder.indexes);
    }

    function _proofCount(uint256[] memory prefix, uint256 start, uint256 end) private pure returns (uint256) {
        if (prefix[start] == prefix[end]) return 1;
        if (end - start == 1) return 0;
        uint256 middle = _split(start, end);
        return _proofCount(prefix, start, middle) + _proofCount(prefix, middle, end);
    }

    function _emitSubtree(Builder memory b, uint256 start, uint256 end) private pure returns (uint256) {
        uint256 disclosed = b.prefix[b.leaves.length];
        if (b.prefix[start] == b.prefix[end]) {
            uint256 proof = b.nextProof++;
            b.proofs[proof] = _root(b.leaves, start, end);
            return disclosed + proof;
        }
        if (end - start == 1) return b.prefix[start];

        uint256 middle = _split(start, end);
        uint256 left = _emitSubtree(b, start, middle);
        uint256 right = _emitSubtree(b, middle, end);
        uint256 pair = b.nextPair++;
        b.indexes[2 * pair] = left;
        b.indexes[2 * pair + 1] = right;
        return disclosed + b.proofs.length + pair;
    }

    function _root(bytes32[] memory leaves, uint256 start, uint256 end) private pure returns (bytes32) {
        if (end - start == 1) return leaves[start];
        uint256 middle = _split(start, end);
        return keccak256(abi.encodePacked(_root(leaves, start, middle), _root(leaves, middle, end)));
    }

    // In a tree that promotes odd nodes, the left subtree spans the largest power of two below the width.
    function _split(uint256 start, uint256 end) private pure returns (uint256) {
        uint256 width = end - start;
        uint256 leftWidth = 1;
        while (leftWidth * 2 < width) {
            leftWidth *= 2;
        }
        return start + leftWidth;
    }
}
