// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

/// @notice ERC-7579 host operations used by the recovery executor.
interface ISMRHost {
    function isModuleInstalled(uint256 moduleTypeId, address module, bytes calldata additionalContext)
        external
        view
        returns (bool);

    function executeFromExecutor(bytes32 mode, bytes calldata executionCalldata)
        external
        returns (bytes[] memory returnData);
}
