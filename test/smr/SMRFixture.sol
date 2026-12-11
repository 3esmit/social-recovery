// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {SecretMultisigRecovery} from "../../src/SecretMultisigRecovery.sol";
import {SMRDemoAccount} from "../../src/demo/SMRDemoAccount.sol";
import {ISecretMultisigRecovery as SMR} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {MockERC1271Wallet} from "../mocks/MockERC1271Wallet.sol";
import {MockSMRVerifier} from "../mocks/MockSMRVerifier.sol";

abstract contract SMRFixture {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint48 internal constant DELAY = 1 days;
    bytes32 internal constant TAG = 0xcd5fb2fef8423f4ac20d9939748f52dc6b882dd0240d3d17c47771a7c6f70587;
    bytes internal constant PROOF = hex"a1b2c3";
    uint256 internal constant SIGNER_KEY = 1; // Public test key.
    address internal constant NEW_OWNER = address(0xB0B);
    address internal owner;
    SecretMultisigRecovery internal module;
    MockSMRVerifier internal verifier;
    SMRDemoAccount internal host;
    MockERC1271Wallet internal contractSigner;

    function setUp() public virtual {
        owner = address(this);
        verifier = new MockSMRVerifier();
        module = new SecretMultisigRecovery(address(verifier), keccak256("test verification key"), DELAY);
        host = _createHost(owner);
        contractSigner = new MockERC1271Wallet(false);
    }

    function _createHost(address initialOwner) internal virtual returns (SMRDemoAccount) {
        return new SMRDemoAccount(initialOwner);
    }

    function initialPolicy() internal pure returns (SMR.Policy memory) {
        return SMR.Policy(
            0x71dfc97aed5fa923ab3e1a8cb3b97961fa4508c59632516f2793a4eb87bf4490, hex"000102030405060708090a0b0c0d0e0f"
        );
    }

    function nextPolicy() internal pure returns (SMR.Policy memory) {
        return SMR.Policy(
            0x50db3c820751b889fcbe8b8b146c5cc26ea4a5a1d5db68e9ef686987e00b6571, hex"101112131415161718191a1b1c1d1e1f"
        );
    }

    function _manage(bytes memory data) internal {
        host.execute(bytes32(0), abi.encodePacked(address(module), uint256(0), data));
    }

    function _install() internal {
        host.installModule(2, address(module), abi.encode(initialPolicy()));
    }

    function _activate() internal {
        (uint64 epoch, SMR.Policy memory candidate, uint48 afterTime) = module.pendingPolicyOf(address(host));
        VM.warp(afterTime);
        module.activatePolicy(address(host), epoch, candidate);
    }

    function _enroll() internal {
        _install();
        _activate();
    }

    function _request() internal view returns (SMR.Recovery memory) {
        (uint64 epoch, uint64 nonce,) = module.policyOf(address(host));
        SMR.Policy memory next = nextPolicy();
        return SMR.Recovery(address(host), epoch, nonce, NEW_OWNER, next.commitment, next.salt, type(uint48).max);
    }

    function _digest(SMR.Recovery memory request) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Secret Multisig Recovery"),
                keccak256("1"),
                block.chainid,
                address(module)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "Recovery(address account,uint64 epoch,uint64 nonce,address newOwner,bytes32 nextCommitment,bytes16 nextSalt,uint48 validUntil)"
                ),
                request
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domain, structHash));
    }

    function _approvals(SMR.Recovery memory request) internal returns (SMR.Approval[] memory batch) {
        bytes32 digest = _digest(request);
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(SIGNER_KEY, digest);
        address signer = VM.addr(SIGNER_KEY);
        bytes memory walletSignature = hex"ab01";
        contractSigner.setSignature(digest, walletSignature);
        batch = new SMR.Approval[](2);
        uint256 keyIndex = signer < address(contractSigner) ? 0 : 1;
        batch[keyIndex] = SMR.Approval(0, signer, abi.encodePacked(r, s, v));
        batch[1 - keyIndex] = SMR.Approval(1, address(contractSigner), walletSignature);
    }

    function _schedule(SMR.Recovery memory request) internal returns (bytes32 digest) {
        SMR.Approval[] memory batch = _approvals(request);
        module.schedule(request, batch, TAG, PROOF);
        return _digest(request);
    }

    function _schedule() internal returns (SMR.Recovery memory request, bytes32 digest) {
        request = _request();
        digest = _schedule(request);
    }
}
