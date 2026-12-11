// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

/// @notice Verifies ERC-2429's ordered, indexed Merkle multiproof.
library MerkleMultiProof {
    uint256 internal constant MAX_INPUTS = 256;

    function verify(bytes32 root, bytes32[] memory leaves, bytes32[] calldata proofs, uint256[] calldata indexes)
        internal
        pure
        returns (bool)
    {
        uint256 inputs = leaves.length + proofs.length;
        if (leaves.length == 0 || inputs > MAX_INPUTS) return false;

        // A binary tree with N inputs uses N - 1 pairs. This also covers the one-leaf case.
        if (indexes.length != 2 * (inputs - 1)) return false;
        if (inputs == 1) return leaves[0] == root;

        bytes32[] memory values = new bytes32[](2 * inputs - 1);
        bool[] memory consumed = new bool[](values.length);
        for (uint256 i; i < leaves.length; ++i) {
            values[i] = leaves[i];
        }
        for (uint256 i; i < proofs.length; ++i) {
            values[leaves.length + i] = proofs[i];
        }

        uint256 next = inputs;
        for (uint256 i; i < indexes.length; i += 2) {
            uint256 left = indexes[i];
            uint256 right = indexes[i + 1];
            if (left >= next || right >= next || left == right || consumed[left] || consumed[right]) return false;
            consumed[left] = true;
            consumed[right] = true;
            values[next++] = keccak256(abi.encodePacked(values[left], values[right]));
        }
        // The pairs consumed 2N - 2 distinct, already available values. Only the final root remains.
        return values[next - 1] == root;
    }
}
