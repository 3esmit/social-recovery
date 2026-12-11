// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISecretMultisigRecovery} from "../interfaces/ISecretMultisigRecovery.sol";

library SMRHash {
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("Secret Multisig Recovery");
    bytes32 private constant VERSION_HASH = keccak256("1");
    bytes32 private constant RECOVERY_TYPEHASH = keccak256(
        "Recovery(address account,uint64 epoch,uint64 nonce,address newOwner,bytes32 nextCommitment,bytes16 nextSalt,uint48 validUntil)"
    );

    function digest(ISecretMultisigRecovery.Recovery calldata request) internal view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
        // Recovery contains only static fields. Its tuple encodes directly after the type hash.
        bytes32 structHash = keccak256(abi.encode(RECOVERY_TYPEHASH, request));
        return keccak256(abi.encodePacked(hex"1901", domain, structHash));
    }

    function scope(address account, uint64 epoch, bytes16 salt) internal view returns (bytes32) {
        return sha256(abi.encodePacked(hex"00", block.chainid, account, address(this), epoch, salt));
    }

    function publicInputs(bytes32 policyScope, bytes32 commitment, bytes32 requestDigest, bytes32 signers, bytes32 tag)
        internal
        pure
        returns (uint256[10] memory inputs)
    {
        _split(inputs, 0, policyScope);
        _split(inputs, 2, commitment);
        _split(inputs, 4, requestDigest);
        _split(inputs, 6, signers);
        _split(inputs, 8, tag);
    }

    function _split(uint256[10] memory inputs, uint256 offset, bytes32 value) private pure {
        inputs[offset] = uint256(value) >> 128;
        inputs[offset + 1] = uint256(value) & type(uint128).max;
    }
}
