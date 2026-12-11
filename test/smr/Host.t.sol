// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {Vm} from "forge-std/Vm.sol";
import {SMRDemoAccount} from "../../src/demo/SMRDemoAccount.sol";
import {IERC1271} from "../../src/interfaces/IERC1271.sol";
import {ISMRAccount} from "../../src/interfaces/ISecretMultisigRecovery.sol";
import {MockERC1271Wallet} from "../mocks/MockERC1271Wallet.sol";

/// @dev Records the host callbacks and can reject either transition.
contract HostCallbackStub {
    address public installedBy;
    address public ownerAtRemoval;
    bool public reject;

    error CallbackRejected();

    function isModuleType(uint256 moduleType) external pure returns (bool) {
        return moduleType == 2;
    }

    function setReject(bool fail) external {
        reject = fail;
    }

    function onInstall(bytes calldata) external {
        if (reject) revert CallbackRejected();
        installedBy = msg.sender;
    }

    function onUninstall(bytes calldata data) external {
        if (reject) revert CallbackRejected();
        assert(keccak256(data) == keccak256(hex"01"));
        ownerAtRemoval = ISMRAccount(msg.sender).recoveryOwner();
        installedBy = address(0);
    }
}

contract SMRDemoAccountTest {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address internal constant NEXT_OWNER = address(0xB0B);
    SMRDemoAccount internal host;
    HostCallbackStub internal module;
    address internal lastCaller;

    function setUp() public {
        host = new SMRDemoAccount(address(this));
        module = new HostCallbackStub();
    }

    function recordCall() external {
        lastCaller = msg.sender;
    }

    function _install() internal {
        host.installModule(2, address(module), abi.encode(bytes32(uint256(1)), bytes16(uint128(1))));
    }

    function _rotation() internal view returns (bytes memory) {
        return abi.encodePacked(address(host), uint256(0), abi.encodeCall(ISMRAccount.recoverOwner, (NEXT_OWNER)));
    }

    function testOnlyTheInstalledExecutorCanPerformTheRecoverySelfCall() public {
        _install();
        bytes memory rotation = _rotation();
        VM.expectRevert();
        host.recoverOwner(NEXT_OWNER);
        VM.expectRevert();
        host.execute(bytes32(0), rotation);
        VM.expectRevert();
        host.executeFromExecutor(bytes32(0), rotation);
        assert(host.recoveryOwner() == address(this));

        VM.prank(address(module));
        host.executeFromExecutor(bytes32(0), rotation);
        assert(host.recoveryOwner() == NEXT_OWNER);
        assert(host.isModuleInstalled(2, address(module), ""));
        bytes memory ordinary = abi.encodePacked(address(this), uint256(0), abi.encodeCall(this.recordCall, ()));
        VM.expectRevert();
        host.execute(bytes32(0), ordinary);
        VM.prank(NEXT_OWNER);
        host.execute(bytes32(0), ordinary);
        assert(lastCaller == address(host));
    }

    function testInstalledExecutorIsRestrictedToTheFixedAction() public {
        _install();
        bytes memory otherTarget = abi.encodePacked(address(this), uint256(0), abi.encodeCall(this.recordCall, ()));
        bytes memory otherSelector =
            abi.encodePacked(address(host), uint256(0), abi.encodeCall(host.transferOwnership, (NEXT_OWNER)));
        bytes memory nonzeroValue =
            abi.encodePacked(address(host), uint256(1), abi.encodeCall(ISMRAccount.recoverOwner, (NEXT_OWNER)));
        bytes memory rotation = _rotation();
        VM.startPrank(address(module));
        VM.expectRevert();
        host.executeFromExecutor(bytes32(0), otherTarget);
        VM.expectRevert();
        host.executeFromExecutor(bytes32(0), otherSelector);
        VM.expectRevert();
        host.executeFromExecutor(bytes32(0), nonzeroValue);
        VM.expectRevert();
        host.executeFromExecutor(bytes32(uint256(1)), rotation);
        VM.stopPrank();
        assert(host.recoveryOwner() == address(this));
        assert(lastCaller == address(0));
    }

    function testRejectedLifecycleCallbacksRevertTheInstallationChange() public {
        module.setReject(true);
        VM.expectRevert(HostCallbackStub.CallbackRejected.selector);
        _install();
        assert(!host.isModuleInstalled(2, address(module), ""));
        module.setReject(false);
        _install();
        assert(module.installedBy() == address(host));
        module.setReject(true);
        VM.expectRevert(HostCallbackStub.CallbackRejected.selector);
        host.uninstallModule(2, address(module), hex"01");
        assert(host.isModuleInstalled(2, address(module), ""));
        assert(module.installedBy() == address(host));
    }

    function testIndependentOwnerChangeRequiresSuccessfulCleanupUnderOldOwner() public {
        _install();
        module.setReject(true);
        VM.expectRevert(HostCallbackStub.CallbackRejected.selector);
        host.transferOwnership(NEXT_OWNER);
        assert(host.recoveryOwner() == address(this));
        assert(host.isModuleInstalled(2, address(module), ""));
        module.setReject(false);
        host.transferOwnership(NEXT_OWNER);
        assert(module.ownerAtRemoval() == address(this));
        assert(host.recoveryOwner() == NEXT_OWNER);
        assert(!host.isModuleInstalled(2, address(module), ""));
        assert(module.installedBy() == address(0));
        VM.expectRevert();
        _install();
    }

    function testOwnerExecutionCannotBypassTheLifecycleCallbacks() public {
        bytes memory installData = abi.encode(bytes32(uint256(1)), bytes16(uint128(1)));
        bytes memory unpairedInstall = abi.encodeCall(module.onInstall, (installData));
        VM.expectRevert();
        host.execute(bytes32(0), abi.encodePacked(address(module), uint256(0), unpairedInstall));
        assert(module.installedBy() == address(0));
        _install();
        bytes memory unpairedRemoval = abi.encodeCall(module.onUninstall, (hex"01"));
        VM.expectRevert();
        host.execute(bytes32(0), abi.encodePacked(address(module), uint256(0), unpairedRemoval));
        assert(module.installedBy() == address(host));
        assert(host.isModuleInstalled(2, address(module), ""));
    }

    function _ownerDigest(bytes32 digest) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1900", address(host), block.chainid, digest));
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function testAccountIdAndOwnerSignatureDomain() public {
        uint256 key = 0xA11CE;
        bytes32 digest = keccak256("demo wallet request");
        address owner = VM.addr(key);
        host = new SMRDemoAccount(owner);
        SMRDemoAccount other = new SMRDemoAccount(owner);
        assert(bytes(host.accountId()).length != 0);
        bytes memory signature = _sign(key, _ownerDigest(digest));
        assert(host.isValidSignature(digest, signature) == IERC1271.isValidSignature.selector);
        assert(other.isValidSignature(digest, signature) == 0xffffffff);
        assert(host.isValidSignature(digest, _sign(key, digest)) == 0xffffffff);
        VM.chainId(block.chainid + 1);
        assert(host.isValidSignature(digest, signature) == 0xffffffff);
    }

    function testRecoveredOwnerImmediatelyControlsWalletSignatures() public {
        uint256 oldKey = 0xA11CE;
        uint256 newKey = 0xB0B;
        address oldOwner = VM.addr(oldKey);
        address newOwner = VM.addr(newKey);
        host = new SMRDemoAccount(oldOwner);
        VM.prank(oldOwner);
        _install();
        bytes32 digest = keccak256("account consent");
        bytes memory before = _sign(oldKey, _ownerDigest(digest));
        bytes memory afterRotation = _sign(newKey, _ownerDigest(digest));
        assert(host.isValidSignature(digest, before) == IERC1271.isValidSignature.selector);
        assert(host.isValidSignature(digest, afterRotation) == 0xffffffff);
        VM.prank(address(module));
        host.executeFromExecutor(
            bytes32(0),
            abi.encodePacked(address(host), uint256(0), abi.encodeCall(ISMRAccount.recoverOwner, (newOwner)))
        );
        assert(host.isValidSignature(digest, before) == 0xffffffff);
        assert(host.isValidSignature(digest, afterRotation) == IERC1271.isValidSignature.selector);
    }

    function testContractOwnerValidatesWalletScopedDigest() public {
        MockERC1271Wallet owner = new MockERC1271Wallet(false);
        host = new SMRDemoAccount(address(owner));
        bytes32 digest = keccak256("contract owner consent");
        owner.setSignature(_ownerDigest(digest), hex"aa");
        assert(host.isValidSignature(digest, hex"aa") == IERC1271.isValidSignature.selector);
        assert(host.isValidSignature(digest, hex"bb") == 0xffffffff);
        VM.mockCall(
            address(owner),
            abi.encodeCall(IERC1271.isValidSignature, (_ownerDigest(digest), hex"aa")),
            abi.encodePacked(abi.encode(IERC1271.isValidSignature.selector), hex"00")
        );
        assert(host.isValidSignature(digest, hex"aa") == 0xffffffff);
    }
}
