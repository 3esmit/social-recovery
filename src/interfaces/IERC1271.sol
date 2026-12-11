// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

interface IERC1271 {
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
}

/// @dev Historic ERC-1271 interface used by the original ERC-2429 implementation.
interface IERC1271Legacy {
    function isValidSignature(bytes calldata data, bytes calldata signature) external view returns (bytes4);
}
