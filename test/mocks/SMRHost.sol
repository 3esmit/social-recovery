// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISecretMultisigRecovery as SMR, ISMRAccount} from "../../src/interfaces/ISecretMultisigRecovery.sol";

/// @dev A test host that checks the module's per-account guard during the callback and the final readbacks.
contract SMRHost is ISMRAccount {
    SMR private immutable MODULE;
    address private managedOwner;
    bool private rotated;

    error GuardNotHeld();

    constructor(SMR module_, address owner_) {
        MODULE = module_;
        managedOwner = owner_;
    }

    function install(SMR.Policy calldata candidate) external {
        MODULE.onInstall(abi.encode(candidate));
    }

    function isModuleInstalled(uint256 moduleType, address candidate, bytes calldata context)
        external
        view
        returns (bool)
    {
        _checkReadbackGuard();
        return moduleType == 2 && candidate == address(MODULE) && context.length == 0;
    }

    function recoveryOwner() external view returns (address) {
        _checkReadbackGuard();
        return managedOwner;
    }

    function executeFromExecutor(bytes32 mode, bytes calldata callData) external returns (bytes[] memory results) {
        require(msg.sender == address(MODULE) && mode == bytes32(0));
        require(callData.length == 88 && address(bytes20(callData[:20])) == address(this));
        require(uint256(bytes32(callData[20:52])) == 0 && bytes4(callData[52:56]) == ISMRAccount.recoverOwner.selector);

        // Finalization has already rotated the policy and emptied R. Both operations below
        // would now be valid for this installed account if its guard had been released.
        (uint64 epoch, uint64 nonce,) = MODULE.policyOf(address(this));
        (bytes32 queued,,) = MODULE.pendingOf(address(this));
        require(epoch == 2 && nonce == 0 && queued == bytes32(0));
        (bool ok, bytes memory result) = address(MODULE).call(abi.encodeCall(SMR.invalidateApprovals, ()));
        _assertGuard(ok, result);
        (ok, result) = address(MODULE).call(abi.encodeCall(SMR.onUninstall, (hex"01")));
        _assertGuard(ok, result);

        this.recoverOwner(abi.decode(callData[56:], (address)));
        results = new bytes[](1);
    }

    function recoverOwner(address newOwner) external {
        require(msg.sender == address(this));
        managedOwner = newOwner;
        rotated = true;
    }

    function _checkReadbackGuard() private view {
        if (rotated && msg.sender == address(MODULE)) {
            // A prohibited storage write under STATICCALL fails without this error. Require
            // the explicit guard failure before the module performs an installation read.
            (bool ok, bytes memory result) =
                address(MODULE).staticcall{gas: 50_000}(abi.encodeCall(SMR.invalidateApprovals, ()));
            _assertGuard(ok, result);
        }
    }

    function _assertGuard(bool ok, bytes memory result) private pure {
        if (ok || keccak256(result) != keccak256(abi.encodeWithSelector(SMR.InvalidState.selector))) {
            revert GuardNotHeld();
        }
    }
}
