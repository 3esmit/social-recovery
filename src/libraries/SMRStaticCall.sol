// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

library SMRStaticCall {
    /// @dev Accept one complete ABI word. Even a revert can supply arbitrary returndata.
    function word(address target, bytes memory data) internal view returns (bool valid, bytes32 result) {
        assembly ("memory-safe") {
            let success := staticcall(gas(), target, add(data, 32), mload(data), 0, 32)
            valid := and(success, eq(returndatasize(), 32))
            result := mload(0)
        }
    }
}
