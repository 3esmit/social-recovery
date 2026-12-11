// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IERC1271} from "../interfaces/IERC1271.sol";
import {ISecretMultisigRecovery} from "../interfaces/ISecretMultisigRecovery.sol";
import {ISMRVerifier} from "../verifiers/ISMRVerifier.sol";
import {ECDSA} from "./ECDSA.sol";
import {SMRHash} from "./SMRHash.sol";
import {SMRStaticCall} from "./SMRStaticCall.sol";

library SMRAdmission {
    function verify(
        address verifier,
        ISecretMultisigRecovery.Recovery calldata request,
        ISecretMultisigRecovery.Approval[] calldata approvals,
        ISecretMultisigRecovery.Policy memory current,
        bytes32 digest,
        bytes32 tag,
        bytes calldata proof
    ) internal view {
        bytes32 signers = _verifyApprovals(digest, approvals);
        bytes32 scope = SMRHash.scope(request.account, request.epoch, current.salt);
        uint256[10] memory inputs = SMRHash.publicInputs(scope, current.commitment, digest, signers, tag);
        (bool valid, bytes32 result) =
            SMRStaticCall.word(verifier, abi.encodeCall(ISMRVerifier.verify, (proof, inputs)));
        if (!valid || result != bytes32(uint256(1))) revert ISecretMultisigRecovery.InvalidProof();
    }

    function _verifyApprovals(bytes32 digest, ISecretMultisigRecovery.Approval[] calldata approvals)
        private
        view
        returns (bytes32)
    {
        if (approvals.length == 0 || approvals.length > 16) revert ISecretMultisigRecovery.InvalidApproval();
        // The batch limit above guarantees the count fits the one-byte wire field.
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes memory encoded = abi.encodePacked(hex"05", uint8(approvals.length));
        address previous = address(0);
        for (uint256 i; i < approvals.length; ++i) {
            ISecretMultisigRecovery.Approval calldata approval = approvals[i];
            if (approval.signer <= previous || !_validSignature(digest, approval)) {
                revert ISecretMultisigRecovery.InvalidApproval();
            }
            previous = approval.signer;
            encoded = bytes.concat(encoded, bytes1(approval.kind), bytes20(approval.signer));
        }
        return sha256(encoded);
    }

    function _validSignature(bytes32 digest, ISecretMultisigRecovery.Approval calldata approval)
        private
        view
        returns (bool)
    {
        if (approval.kind == 0) {
            // The batch rejects zero signers. ecrecover rejects r or s outside [1, n).
            return ECDSA.recover(digest, approval.signature) == approval.signer;
        }
        if (approval.kind != 1 || approval.signer.code.length == 0) return false;
        bytes memory data = abi.encodeCall(IERC1271.isValidSignature, (digest, approval.signature));
        (bool valid, bytes32 result) = SMRStaticCall.word(approval.signer, data);
        return valid && result == bytes32(IERC1271.isValidSignature.selector);
    }
}
