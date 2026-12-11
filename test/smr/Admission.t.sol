// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {VmSafe} from "forge-std/Vm.sol";
import {IERC1271} from "../../src/interfaces/IERC1271.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {ISMRVerifier} from "../../src/verifiers/ISMRVerifier.sol";
import {SMRFixture} from "./SMRFixture.sol";

contract AdmissionTest is SMRFixture {
    uint256 private constant SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;

    function setUp() public override {
        // Fixed CREATE addresses make the independently encoded public inputs reproducible.
        VM.chainId(31337);
        VM.startPrank(address(0xDE0100));
        super.setUp();
        VM.stopPrank();
        _enroll();
    }

    function testMixedAdmissionChecksExactSignerBatchAndPublicInputs() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        require(batch[0].kind == 1 && batch[1].kind == 0);
        bytes32 digest = _digest(request);
        // STATICCALL cannot write recording slots. Capture the actual external calls in Foundry.
        VM.startStateDiffRecording();
        module.schedule(request, batch, TAG, PROOF);
        VmSafe.AccountAccess[] memory trace = VM.stopAndReturnStateDiff();
        _assertStaticCall(trace, address(verifier), abi.encodeCall(ISMRVerifier.verify, (PROOF, _referenceLimbs())));
        _assertStaticCall(
            trace, address(contractSigner), abi.encodeCall(IERC1271.isValidSignature, (digest, batch[0].signature))
        );
        (bytes32 queued, uint48 earliest, uint48 latest) = module.pendingOf(address(host));
        (, uint64 nonce,) = module.policyOf(address(host));
        require(queued == digest && nonce == 1);
        require(earliest == block.timestamp + DELAY && latest == earliest + 7 days);
        require(host.recoveryOwner() == owner);
    }

    function testRejectsZeroSignerUnknownKindDuplicateAndUnorderedBatch() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        address first = batch[0].signer;
        batch[0].signer = address(0);
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[0].signer = first;
        batch[0].kind = 2;
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[0].kind = 1;
        SMR.Approval memory second = batch[1];
        batch[1] = batch[0];
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[0] = second;
        _reject(request, batch, SMR.InvalidApproval.selector);
    }

    function testRejectsEmptyAndOversizedBatch() public {
        SMR.Recovery memory request = _request();
        _reject(request, new SMR.Approval[](0), SMR.InvalidApproval.selector);
        _reject(request, new SMR.Approval[](17), SMR.InvalidApproval.selector);
    }

    function testRejectsHighSBadVAndCompactSignatures() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(SIGNER_KEY, _digest(request));
        batch[1].signature = abi.encodePacked(r, bytes32(SECP256K1_N - uint256(s)), uint8(55 - v));
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[1].signature = abi.encodePacked(r, s, uint8(1));
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[1].signature = abi.encodePacked(r, bytes32(uint256(s) | uint256(v - 27) << 255));
        _reject(request, batch, SMR.InvalidApproval.selector);
    }

    function testKindSelectsExactlyOneSigningMethod() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        batch[1].kind = 1;
        _reject(request, batch, SMR.InvalidApproval.selector);
        VM.etch(batch[1].signer, hex"00");
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[1].kind = 0;
        module.schedule(request, batch, TAG, PROOF);
    }

    function testRejectsScalarsOutsideSecp256k1Range() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(SIGNER_KEY, _digest(request));
        batch[1].signature = abi.encodePacked(bytes32(0), s, v);
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[1].signature = abi.encodePacked(bytes32(SECP256K1_N), s, v);
        _reject(request, batch, SMR.InvalidApproval.selector);
        batch[1].signature = abi.encodePacked(r, bytes32(0), v);
        _reject(request, batch, SMR.InvalidApproval.selector);
    }

    function testRejectsWrongEpochNonceAndExpiredConsent() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        ++request.epoch;
        _reject(request, batch, SMR.InvalidRequest.selector);
        --request.epoch;
        ++request.nonce;
        _reject(request, batch, SMR.InvalidRequest.selector);
        --request.nonce;
        request.validUntil = 0;
        _reject(request, batch, SMR.OutsideWindow.selector);
    }

    function testAcceptsConsentAtItsInclusiveDeadline() public {
        SMR.Recovery memory request = _request();
        request.validUntil = DELAY * 2;
        VM.warp(request.validUntil);
        _schedule(request);
    }

    function testRejectsReservedOwnersAndReusedSuccessorPolicyFields() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        address[4] memory forbidden = [address(0), address(host), address(module), owner];
        for (uint256 i; i < forbidden.length; ++i) {
            request.newOwner = forbidden[i];
            _reject(request, batch, SMR.InvalidRequest.selector);
        }
        request.newOwner = NEW_OWNER;
        request.nextSalt = initialPolicy().salt;
        _reject(request, batch, SMR.InvalidPolicy.selector);
        request.nextSalt = nextPolicy().salt;
        request.nextCommitment = initialPolicy().commitment;
        _reject(request, batch, SMR.InvalidPolicy.selector);
    }

    function testRejectsMalformedERC1271ResultsAndWalletRevert() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        bytes memory check = abi.encodeCall(IERC1271.isValidSignature, (_digest(request), batch[0].signature));
        bytes32 magic = bytes32(IERC1271.isValidSignature.selector);
        VM.mockCall(address(contractSigner), check, abi.encodePacked(IERC1271.isValidSignature.selector));
        _reject(request, batch, SMR.InvalidApproval.selector);
        VM.mockCall(address(contractSigner), check, abi.encodePacked(magic, hex"00"));
        _reject(request, batch, SMR.InvalidApproval.selector);
        VM.mockCall(address(contractSigner), check, abi.encode(magic | bytes32(uint256(1))));
        _reject(request, batch, SMR.InvalidApproval.selector);
        VM.mockCall(address(contractSigner), check, abi.encode(bytes4(0x20c13b0b)));
        _reject(request, batch, SMR.InvalidApproval.selector);
        VM.mockCallRevert(address(contractSigner), check, hex"baadf00d");
        _reject(request, batch, SMR.InvalidApproval.selector);
    }

    function testRejectsFalseNoncanonicalShortLongAndRevertingVerifier() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        verifier.setResponse(abi.encode(false), false);
        _reject(request, batch, SMR.InvalidProof.selector);
        verifier.setResponse(abi.encode(uint256(2)), false);
        _reject(request, batch, SMR.InvalidProof.selector);
        verifier.setResponse(hex"01", false);
        _reject(request, batch, SMR.InvalidProof.selector);
        verifier.setResponse(abi.encodePacked(uint256(1), hex"00"), false);
        _reject(request, batch, SMR.InvalidProof.selector);
        verifier.setResponse(hex"baadf00d", true);
        _reject(request, batch, SMR.InvalidProof.selector);
    }

    function testRejectsChangedVerifierRuntimeEvenWhenItReturnsCanonicalTrue() public {
        SMR.Recovery memory request = _request();
        SMR.Approval[] memory batch = _approvals(request);
        // Replacement returns the ABI word for true regardless of its calldata.
        VM.etch(address(verifier), hex"600160005260206000f3");
        require(verifier.verify(PROOF, _referenceLimbs()));
        _reject(request, batch, SMR.InvalidProof.selector);
    }

    function _reject(SMR.Recovery memory request, SMR.Approval[] memory batch, bytes4 reason) private {
        VM.expectRevert(reason);
        module.schedule(request, batch, TAG, PROOF);
        (bytes32 digest, uint48 start, uint48 end) = module.pendingOf(address(host));
        (, uint64 nonce,) = module.policyOf(address(host));
        require(digest == 0 && start == 0 && end == 0 && nonce == 0);
    }

    function _assertStaticCall(VmSafe.AccountAccess[] memory trace, address target, bytes memory expected)
        private
        view
    {
        uint256 count;
        for (uint256 i; i < trace.length; ++i) {
            if (trace[i].kind == VmSafe.AccountAccessKind.StaticCall && trace[i].account == target) {
                require(trace[i].accessor == address(module) && keccak256(trace[i].data) == keccak256(expected));
                ++count;
            }
        }
        require(count == 1);
    }

    // Computed independently using viem hashTypedData and Node SHA-256 on the EIP wire bytes.
    // Each pair is the big-endian high/low half of scope, C, D, S and T, respectively.
    function _referenceLimbs() private pure returns (uint256[10] memory) {
        return [
            uint256(0x4a5796753d6f2dd4f2284ffce5c34564),
            0xf8fb48b64c39929886052f010b40d020,
            0x71dfc97aed5fa923ab3e1a8cb3b97961,
            0xfa4508c59632516f2793a4eb87bf4490,
            0x86ac43387eb0e1086aed321c09051398,
            0x78f088636cbeef4d249a669c8963fc2b,
            0x83ce1b3c54dbfb553e3e480ef5f83a78,
            0x76affa3a769e8b41f9ef637e2e4f952f,
            0xcd5fb2fef8423f4ac20d9939748f52dc,
            0x6b882dd0240d3d17c47771a7c6f70587
        ];
    }
}
