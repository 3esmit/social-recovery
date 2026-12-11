// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IERC1271, IERC1271Legacy} from "../../src/interfaces/IERC1271.sol";

/// @dev Fixture wallet accepting one digest/signature pair through the selected ERC-1271 ABI.
contract MockERC1271Wallet is IERC1271, IERC1271Legacy {
    bool public immutable LEGACY_ABI;
    bytes32 private acceptedDigest;
    bytes32 private acceptedSignatureHash;

    constructor(bool legacy_) {
        LEGACY_ABI = legacy_;
    }

    function setSignature(bytes32 digest, bytes calldata signature) external {
        acceptedDigest = digest;
        acceptedSignatureHash = keccak256(signature);
    }

    function isValidSignature(bytes32 digest, bytes calldata signature) external view override returns (bytes4) {
        if (!LEGACY_ABI && _accepts(digest, signature)) return IERC1271.isValidSignature.selector;
        return 0xffffffff;
    }

    function isValidSignature(bytes calldata data, bytes calldata signature) external view override returns (bytes4) {
        if (LEGACY_ABI && data.length == 32 && _accepts(abi.decode(data, (bytes32)), signature)) {
            return IERC1271Legacy.isValidSignature.selector;
        }
        return 0xffffffff;
    }

    function _accepts(bytes32 digest, bytes calldata signature) private view returns (bool) {
        return digest == acceptedDigest && keccak256(signature) == acceptedSignatureHash;
    }
}
