// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IERC1271, IERC1271Legacy} from "../interfaces/IERC1271.sol";

library ECDSA {
    uint256 private constant HALF_CURVE_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    /// @dev Returns zero for malformed signatures, including noncanonical high-s encodings.
    function recover(bytes32 digest, bytes calldata signature) internal pure returns (address) {
        if (signature.length != 65) return address(0);
        bytes32 r = bytes32(signature[:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if ((v != 27 && v != 28) || uint256(s) > HALF_CURVE_ORDER) return address(0);
        return ecrecover(digest, v, r, s);
    }

    function isValidSignature(address signer, bytes32 digest, bytes calldata signature) internal view returns (bool) {
        if (signer == address(0)) return false;
        if (signer.code.length != 0) {
            bytes memory current = abi.encodeCall(IERC1271.isValidSignature, (digest, signature));
            if (_returnsMagic(signer, current, IERC1271.isValidSignature.selector)) return true;

            bytes memory legacy = abi.encodeCall(IERC1271Legacy.isValidSignature, (abi.encodePacked(digest), signature));
            if (_returnsMagic(signer, legacy, IERC1271Legacy.isValidSignature.selector)) return true;
        }
        // An EIP-7702 delegated account can still sign with its own key.
        return recover(digest, signature) == signer;
    }

    function _returnsMagic(address signer, bytes memory callData, bytes4 magic) private view returns (bool) {
        bool success;
        uint256 returnSize;
        bytes32 result;
        // Copy at most one word of untrusted returndata, even on a revert.
        assembly ("memory-safe") {
            success := staticcall(gas(), signer, add(callData, 32), mload(callData), 0, 32)
            returnSize := returndatasize()
            result := mload(0)
        }
        return success && returnSize >= 32 && result == bytes32(magic);
    }
}
