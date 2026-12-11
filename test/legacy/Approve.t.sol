// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {MultisigRecovery} from "../../src/MultisigRecovery.sol";
import {IERC2429} from "../../src/interfaces/IERC2429.sol";
import {MockAccount} from "../mocks/MockAccount.sol";
import {MockENS} from "../mocks/MockENS.sol";
import {MockResolver} from "../mocks/MockResolver.sol";
import {MockERC1271Wallet} from "../mocks/MockERC1271Wallet.sol";
import {RecoveryHelper} from "../utils/RecoveryHelper.sol";

contract RevertingApprovalWallet {
    error WalletUnavailable();

    fallback() external {
        revert WalletUnavailable();
    }
}

contract ShortReplyApprovalWallet {
    // A matching four-byte selector alone is shorter than the ABI return word.
    fallback(bytes calldata) external returns (bytes memory) {
        return abi.encodePacked(msg.sig);
    }
}

contract ApproveTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant GUARDIAN_KEY = 0xA11CE;
    uint256 private constant CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
    // namehash("guardian.eth")
    bytes32 private constant NODE = 0x9b06cab322c7c2ac4d96af674f721e24c46f82c2bd7bc29b6c7d0afc73aab747;

    MultisigRecovery private recovery;
    MockENS private registry;
    MockResolver private resolver;
    address private guardian;
    bytes32 private reveal;

    function setUp() public {
        registry = new MockENS();
        resolver = new MockResolver();
        recovery = new MultisigRecovery(registry);
        guardian = VM.addr(GUARDIAN_KEY);
        bytes32 secret = RecoveryHelper.privateHash(bytes("approval fixture"));
        reveal = RecoveryHelper.partialReveal(RecoveryHelper.executeHash(secret, address(recovery), 0));
    }

    function _request(address signer, bytes32 node) private view returns (bytes32 leaf, bytes32 approval) {
        leaf = RecoveryHelper.leafHash(signer, node);
        approval = RecoveryHelper.approveHash(
            leaf, reveal, address(0x2429), abi.encodeCall(MockAccount.recover, (address(0xB0B)))
        );
    }

    function _sign(uint256 key, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _digest(bytes32 approval) private view returns (bytes32) {
        return RecoveryHelper.signingHash(address(recovery), block.chainid, approval, bytes32(0));
    }

    function _expectApproval(bytes32 leaf, bytes32 approval) private {
        VM.expectEmit(address(recovery));
        emit IERC2429.Approved(approval, leaf);
    }

    function _expectInvalidSignature(address signer, bytes32 approval, bytes memory signature) private {
        VM.expectRevert(MultisigRecovery.InvalidSignature.selector);
        recovery.approvePreSigned(signer, approval, bytes32(0), signature);
        assert(!recovery.approved(RecoveryHelper.leafHash(signer, bytes32(0)), approval));
    }

    function testDirectEOAApproval() public {
        (bytes32 leaf, bytes32 approval) = _request(guardian, bytes32(0));
        _expectApproval(leaf, approval);
        VM.prank(guardian);
        recovery.approve(approval, bytes32(0));
        assert(recovery.approved(leaf, approval));
    }

    function testDirectContractApproval() public {
        (bytes32 leaf, bytes32 approval) = _request(address(this), bytes32(0));
        _expectApproval(leaf, approval);
        recovery.approve(approval, bytes32(0));
        assert(recovery.approved(leaf, approval));
    }

    function testDirectENSApprovalUsesNodeLeaf() public {
        registry.setResolver(NODE, address(resolver));
        resolver.setAddr(NODE, guardian);
        (bytes32 leaf, bytes32 approval) = _request(guardian, NODE);
        _expectApproval(leaf, approval);
        VM.prank(guardian);
        recovery.approve(approval, NODE);
        assert(recovery.approved(leaf, approval));
        assert(!recovery.approved(RecoveryHelper.leafHash(guardian, bytes32(0)), approval));
    }

    function testENSRejectsSignerMismatch() public {
        registry.setResolver(NODE, address(resolver));
        resolver.setAddr(NODE, address(0xB0B));
        (bytes32 leaf, bytes32 approval) = _request(guardian, NODE);
        VM.expectRevert(MultisigRecovery.InvalidENS.selector);
        VM.prank(guardian);
        recovery.approve(approval, NODE);
        assert(!recovery.approved(leaf, approval));
    }

    function testENSRejectsMissingResolver() public {
        (bytes32 leaf, bytes32 approval) = _request(guardian, NODE);
        VM.expectRevert(MultisigRecovery.InvalidENS.selector);
        VM.prank(guardian);
        recovery.approve(approval, NODE);
        assert(!recovery.approved(leaf, approval));
    }

    function testRelayedEOAApproval() public {
        (bytes32 leaf, bytes32 approval) = _request(guardian, bytes32(0));
        bytes memory signature = _sign(GUARDIAN_KEY, _digest(approval));
        _expectApproval(leaf, approval);
        recovery.approvePreSigned(guardian, approval, bytes32(0), signature);
        assert(recovery.approved(leaf, approval));
    }

    function testRejectsWrongSigner() public {
        (, bytes32 approval) = _request(guardian, bytes32(0));
        _expectInvalidSignature(guardian, approval, _sign(0xB0B, _digest(approval)));
    }

    function testRejectsZeroSigner() public {
        (, bytes32 approval) = _request(address(0), bytes32(0));
        _expectInvalidSignature(address(0), approval, hex"");
    }

    function testRejectsSignatureFromAnotherChain() public {
        (, bytes32 approval) = _request(guardian, bytes32(0));
        bytes memory signature = _sign(GUARDIAN_KEY, _digest(approval));
        VM.chainId(block.chainid + 1);
        _expectInvalidSignature(guardian, approval, signature);
    }

    function testRejectsSignatureForAnotherSingleton() public {
        MultisigRecovery other = new MultisigRecovery(registry);
        (, bytes32 approval) = _request(guardian, bytes32(0));
        bytes32 digest = RecoveryHelper.signingHash(address(other), block.chainid, approval, bytes32(0));
        _expectInvalidSignature(guardian, approval, _sign(GUARDIAN_KEY, digest));
    }

    function testRejectsHighS() public {
        (, bytes32 approval) = _request(guardian, bytes32(0));
        bytes32 digest = _digest(approval);
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(GUARDIAN_KEY, digest);
        bytes32 highS = bytes32(CURVE_ORDER - uint256(s));
        uint8 otherV = v == 27 ? 28 : 27;
        assert(ecrecover(digest, otherV, r, highS) == guardian);
        _expectInvalidSignature(guardian, approval, abi.encodePacked(r, highS, otherV));
    }

    function testRejectsBadSignatureLengths() public {
        (, bytes32 approval) = _request(guardian, bytes32(0));
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(GUARDIAN_KEY, _digest(approval));
        _expectInvalidSignature(guardian, approval, abi.encodePacked(r, s));
        _expectInvalidSignature(guardian, approval, abi.encodePacked(r, s, v, hex"00"));
    }

    function testRejectsBadV() public {
        (, bytes32 approval) = _request(guardian, bytes32(0));
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(GUARDIAN_KEY, _digest(approval));
        _expectInvalidSignature(guardian, approval, abi.encodePacked(r, s, v - 27));
    }

    function testAcceptsCurrentERC1271Approval() public {
        _checkContractApproval(false);
    }

    function testAcceptsLegacyERC1271Approval() public {
        _checkContractApproval(true);
    }

    function _checkContractApproval(bool legacy) private {
        MockERC1271Wallet wallet = new MockERC1271Wallet(legacy);
        (bytes32 leaf, bytes32 approval) = _request(address(wallet), bytes32(0));
        bytes memory signature = hex"babe";
        wallet.setSignature(_digest(approval), signature);
        _expectApproval(leaf, approval);
        recovery.approvePreSigned(address(wallet), approval, bytes32(0), signature);
        assert(recovery.approved(leaf, approval));
    }

    function testRejectsRevertingERC1271Wallet() public {
        address wallet = address(new RevertingApprovalWallet());
        (, bytes32 approval) = _request(wallet, bytes32(0));
        _expectInvalidSignature(wallet, approval, hex"babe");
    }

    function testRejectsWrongERC1271Magic() public {
        // The fixture returns 0xffffffff for any digest it has not accepted.
        address wallet = address(new MockERC1271Wallet(false));
        (, bytes32 approval) = _request(wallet, bytes32(0));
        _expectInvalidSignature(wallet, approval, hex"babe");
    }

    function testRejectsShortERC1271Reply() public {
        address wallet = address(new ShortReplyApprovalWallet());
        (, bytes32 approval) = _request(wallet, bytes32(0));
        _expectInvalidSignature(wallet, approval, hex"babe");
    }

    function testCodeBearingSignerCanApproveWithECDSA() public {
        VM.etch(guardian, type(RevertingApprovalWallet).runtimeCode);
        (bytes32 leaf, bytes32 approval) = _request(guardian, bytes32(0));
        bytes memory signature = _sign(GUARDIAN_KEY, _digest(approval));
        _expectApproval(leaf, approval);
        recovery.approvePreSigned(guardian, approval, bytes32(0), signature);
        assert(recovery.approved(leaf, approval));
    }
}
