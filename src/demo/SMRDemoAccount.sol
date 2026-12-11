// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISMRAccount, ISecretMultisigRecovery} from "../interfaces/ISecretMultisigRecovery.sol";
import {ISMRHost} from "../interfaces/ISMRHost.sol";
import {IERC1271} from "../interfaces/IERC1271.sol";
import {ECDSA} from "../libraries/ECDSA.sol";
import {SMRStaticCall} from "../libraries/SMRStaticCall.sol";

/// @notice Single-owner demo host for the recovery profile's one executor and single CALL mode.
contract SMRDemoAccount is ISMRAccount, ISMRHost, IERC1271 {
    event ModuleInstalled(uint256 moduleTypeId, address module);
    event ModuleUninstalled(uint256 moduleTypeId, address module);

    error Unauthorized();
    error InvalidModule();
    error InvalidAction();
    error InvalidOwner();

    address public override recoveryOwner;
    address private executor;
    bool private transient recovering;

    constructor(address initialOwner) {
        _setOwner(initialOwner);
    }

    function _requireOwner() private view {
        require(msg.sender == recoveryOwner, Unauthorized());
    }

    receive() external payable {}

    function accountId() external pure returns (string memory) {
        return "demo.smr.1.0.0";
    }

    /// @notice Owner signs keccak256(0x1900 || account || uint256(chainId) || digest).
    /// @dev Contract owners validate the same account-bound digest using current ERC-1271.
    function isValidSignature(bytes32 digest, bytes calldata signature) external view override returns (bytes4) {
        address owner = recoveryOwner;
        bytes32 boundDigest = keccak256(abi.encodePacked(hex"1900", address(this), block.chainid, digest));
        bool accepted;
        if (owner.code.length == 0) {
            accepted = ECDSA.recover(boundDigest, signature) == owner;
        } else {
            (bool valid, bytes32 word) =
                SMRStaticCall.word(owner, abi.encodeCall(IERC1271.isValidSignature, (boundDigest, signature)));
            accepted = valid && word == bytes32(IERC1271.isValidSignature.selector);
        }
        return accepted ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }

    function supportsModule(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == 2;
    }

    function supportsExecutionMode(bytes32 mode) external pure returns (bool) {
        return mode == bytes32(0);
    }

    function isModuleInstalled(uint256 moduleTypeId, address module, bytes calldata)
        external
        view
        override
        returns (bool)
    {
        return moduleTypeId == 2 && module != address(0) && module == executor;
    }

    function installModule(uint256 moduleTypeId, address module, bytes calldata data) external {
        _requireOwner();
        require(moduleTypeId == 2 && executor == address(0) && module.code.length != 0, InvalidModule());
        require(module != address(this) && module != recoveryOwner && data.length == 64, InvalidModule());
        require(ISecretMultisigRecovery(module).isModuleType(2), InvalidModule());
        ISecretMultisigRecovery(module).onInstall(data);
        executor = module;
        emit ModuleInstalled(2, module);
    }

    function uninstallModule(uint256 moduleTypeId, address module, bytes calldata data) external {
        _requireOwner();
        require(moduleTypeId == 2 && module != address(0) && module == executor, InvalidModule());
        require(data.length == 1 && data[0] == 0x01, InvalidModule());
        _uninstall(module);
    }

    function _uninstall(address module) private {
        delete executor;
        ISecretMultisigRecovery(module).onUninstall(hex"01");
        emit ModuleUninstalled(2, module);
    }

    /// @notice A rotation by the current owner retires the old guardian authority atomically.
    function transferOwnership(address newOwner) external {
        _requireOwner();
        address module = executor;
        if (module != address(0)) _uninstall(module);
        _setOwner(newOwner);
    }

    /// @notice Execute a normal owner-authorized single CALL, including module management requests.
    function execute(bytes32 mode, bytes calldata executionCalldata) external payable {
        _requireOwner();
        require(mode == bytes32(0) && executionCalldata.length >= 52, InvalidAction());
        address target = address(bytes20(executionCalldata[:20]));
        uint256 value = uint256(bytes32(executionCalldata[20:52]));
        bytes calldata action = executionCalldata[52:];
        // Lifecycle callbacks must be paired with the account's installation state change.
        if (action.length >= 4) {
            bytes4 selector = bytes4(action[:4]);
            require(
                selector != ISecretMultisigRecovery.onInstall.selector
                    && selector != ISecretMultisigRecovery.onUninstall.selector,
                InvalidAction()
            );
        }
        _call(target, value, action);
    }

    function executeFromExecutor(bytes32 mode, bytes calldata executionCalldata)
        external
        override
        returns (bytes[] memory results)
    {
        require(executor != address(0) && msg.sender == executor, Unauthorized());
        require(mode == bytes32(0) && executionCalldata.length == 88, InvalidAction());
        require(
            address(bytes20(executionCalldata[:20])) == address(this) && bytes32(executionCalldata[20:52]) == bytes32(0)
                && bytes4(executionCalldata[52:56]) == ISMRAccount.recoverOwner.selector,
            InvalidAction()
        );
        results = new bytes[](1);
        recovering = true;
        results[0] = _call(address(this), 0, executionCalldata[52:]);
        recovering = false;
    }

    function recoverOwner(address newOwner) external override {
        require(msg.sender == address(this) && recovering, Unauthorized());
        _setOwner(newOwner);
    }

    function _setOwner(address newOwner) private {
        require(newOwner != address(0) && newOwner != address(this) && newOwner != executor, InvalidOwner());
        recoveryOwner = newOwner;
    }

    function _call(address target, uint256 value, bytes calldata data) private returns (bytes memory result) {
        bool success;
        (success, result) = target.call{value: value}(data);
        if (!success) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
    }
}
