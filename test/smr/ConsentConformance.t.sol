// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {SecretMultisigRecovery} from "../../src/SecretMultisigRecovery.sol";
import {SMRDemoAccount} from "../../src/demo/SMRDemoAccount.sol";
import {IERC1271, IERC1271Legacy} from "../../src/interfaces/IERC1271.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {MockERC1271Wallet} from "../mocks/MockERC1271Wallet.sol";
import {RealProofFixture} from "./RealProofFixture.sol";

contract ConsentConformanceTest is RealProofFixture {
    // The public fixture uses key 1 for the EOA and key 2 for the contract wallet's owner.
    uint256 private constant EOA_KEY = 1;
    uint256 private constant CONTRACT_OWNER_KEY = 2;
    bytes32 private constant DOMAIN_TYPE =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant REQUEST_TYPE = keccak256(
        "Recovery(address account,uint64 epoch,uint64 nonce,address newOwner,bytes32 nextCommitment,bytes16 nextSalt,uint48 validUntil)"
    );

    function testRequestFieldsBindBothSignaturesAndProof() public {
        string memory json = _fixture();
        SMR.Recovery memory original = _request(json);
        SMR.Recovery memory changed = _request(json);
        changed.newOwner = address(0xCAFE);
        _rejectOldConsent(module, changed, json);

        changed.newOwner = original.newOwner;
        changed.nextCommitment ^= bytes32(uint256(1));
        _rejectOldConsent(module, changed, json);

        changed.nextCommitment = original.nextCommitment;
        changed.nextSalt ^= bytes16(uint128(1));
        _rejectOldConsent(module, changed, json);

        changed.nextSalt = original.nextSalt;
        --changed.validUntil;
        _rejectOldConsent(module, changed, json);
    }

    function testNonceBindsBothSignaturesAndProof() public {
        string memory json = _fixture();
        SMR.Recovery memory request = _request(json);
        host.execute(
            bytes32(0), abi.encodePacked(address(module), uint256(0), abi.encodeCall(SMR.invalidateApprovals, ()))
        );
        ++request.nonce;
        _rejectOldConsent(module, request, json);
    }

    function testEpochBindsBothSignaturesAndProof() public {
        string memory json = _fixture();
        SMR.Recovery memory request = _request(json);
        SMR.Policy memory replacement =
            SMR.Policy({commitment: keccak256("independent replacement"), salt: "replacement"});
        host.execute(
            bytes32(0), abi.encodePacked(address(module), uint256(0), abi.encodeCall(SMR.replacePolicy, (replacement)))
        );
        ++request.epoch;
        _activate(module, host, request.epoch, replacement);
        _rejectOldConsent(module, request, json);
    }

    function testChainBindsBothSignaturesAndProof() public {
        string memory json = _fixture();
        VM.chainId(block.chainid + 1);
        _rejectOldConsent(module, _request(json), json);
    }

    function testModuleBindsBothSignaturesAndProof() public {
        string memory json = _fixture();
        (,, SMR.Policy memory policy) = module.policyOf(address(host));
        host.uninstallModule(2, address(module), hex"01");
        SecretMultisigRecovery other =
            new SecretMultisigRecovery(address(adapter), module.verificationKeyId(), module.delay());
        host.installModule(2, address(other), abi.encode(policy));
        _activate(other, host, 1, policy);
        _rejectOldConsent(other, _request(json), json);
    }

    function testAccountBindsBothSignaturesAndProof() public {
        string memory json = _fixture();
        (,, SMR.Policy memory policy) = module.policyOf(address(host));
        SMRDemoAccount other = new SMRDemoAccount(address(this));
        other.installModule(2, address(module), abi.encode(policy));
        _activate(module, other, 1, policy);
        SMR.Recovery memory request = _request(json);
        request.account = address(other);
        _rejectOldConsent(module, request, json);
    }

    function _activate(SecretMultisigRecovery executor, SMRDemoAccount account, uint64 epoch, SMR.Policy memory policy)
        private
    {
        (,, uint48 activateAfter) = executor.pendingPolicyOf(address(account));
        VM.warp(activateAfter);
        executor.activatePolicy(address(account), epoch, policy);
    }

    function _rejectOldConsent(SecretMultisigRecovery executor, SMR.Recovery memory request, string memory json)
        private
    {
        bytes32 digest = _typedDigest(address(executor), request);
        VM.assertNotEq(digest, VM.parseJsonBytes32(json, ".digest"));
        bytes32 tag = VM.parseJsonBytes32(json, ".tag");
        bytes memory proof = _proof(json);
        SMR.Approval[] memory batch = _approvals(json);
        VM.expectRevert(SMR.InvalidApproval.selector);
        executor.schedule(request, batch, tag, proof);

        // Renew only the first (contract-wallet) signature, so the original EOA signature is tested independently.
        bytes32 bound = keccak256(abi.encodePacked(hex"1900", batch[0].signer, block.chainid, digest));
        batch[0].signature = _sign(CONTRACT_OWNER_KEY, bound);
        VM.expectRevert(SMR.InvalidApproval.selector);
        executor.schedule(request, batch, tag, proof);

        // Even with fresh consent from both original signers, the real proof is bound to the original inputs.
        batch[1].signature = _sign(EOA_KEY, digest);
        VM.expectRevert(SMR.InvalidProof.selector);
        executor.schedule(request, batch, tag, proof);
        (uint64 epoch, uint64 nonce,) = executor.policyOf(request.account);
        (bytes32 queued,,) = executor.pendingOf(request.account);
        VM.assertEq(epoch, request.epoch);
        VM.assertEq(nonce, request.nonce);
        VM.assertEq(queued, bytes32(0));
    }

    function _typedDigest(address executor, SMR.Recovery memory request) private view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPE, keccak256("Secret Multisig Recovery"), keccak256("1"), block.chainid, executor)
        );
        return keccak256(abi.encodePacked(hex"1901", domain, keccak256(abi.encode(REQUEST_TYPE, request))));
    }

    function _sign(uint256 key, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function testRejectsSignatureRecoveredToDifferentKey() public {
        string memory json = _fixture();
        SMR.Approval[] memory batch = _approvals(json);
        batch[1].signature = _sign(3, VM.parseJsonBytes32(json, ".digest"));
        SMR.Recovery memory request = _request(json);
        bytes32 tag = VM.parseJsonBytes32(json, ".tag");
        bytes memory proof = _proof(json);
        VM.expectRevert(SMR.InvalidApproval.selector);
        module.schedule(request, batch, tag, proof);
    }

    function testLegacyOnlyContractWalletCannotAuthorizeKindOne() public {
        string memory json = _fixture();
        SMR.Approval[] memory original = _approvals(json);
        MockERC1271Wallet legacy = new MockERC1271Wallet(true);
        bytes32 digest = VM.parseJsonBytes32(json, ".digest");
        bytes memory signature = original[0].signature;
        legacy.setSignature(digest, signature);
        VM.assertEq(
            legacy.isValidSignature(abi.encodePacked(digest), signature), IERC1271Legacy.isValidSignature.selector
        );
        SMR.Approval[] memory batch = new SMR.Approval[](1);
        batch[0] = SMR.Approval({kind: 1, signer: address(legacy), signature: signature});
        SMR.Recovery memory request = _request(json);
        bytes32 tag = VM.parseJsonBytes32(json, ".tag");
        bytes memory proof = _proof(json);
        VM.expectRevert(SMR.InvalidApproval.selector);
        module.schedule(request, batch, tag, proof);
    }

    function testFinalizationHonorsAdmittedContractWalletConsentAfterOwnerChange() public {
        string memory json = _fixture();
        SMR.Recovery memory request = _request(json);
        SMR.Approval[] memory batch = _approvals(json);
        bytes32 digest = VM.parseJsonBytes32(json, ".digest");
        SMRDemoAccount guardian = SMRDemoAccount(payable(batch[0].signer));
        VM.assertEq(guardian.isValidSignature(digest, batch[0].signature), IERC1271.isValidSignature.selector);
        module.schedule(request, batch, VM.parseJsonBytes32(json, ".tag"), _proof(json));
        VM.prank(VM.addr(CONTRACT_OWNER_KEY));
        guardian.transferOwnership(address(0x1234));
        VM.assertEq(guardian.isValidSignature(digest, batch[0].signature), bytes4(0xffffffff));
        (bytes32 queued, uint48 executeAfter,) = module.pendingOf(address(host));
        VM.assertEq(queued, digest);
        VM.warp(executeAfter);
        module.finalize(request);
        VM.assertEq(host.recoveryOwner(), request.newOwner);
    }
}
