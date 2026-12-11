// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISMRVerifier} from "../../src/verifiers/ISMRVerifier.sol";

/// @dev Test double. Actual inputs are recorded in the Foundry call trace since verify is a STATICCALL.
contract MockSMRVerifier is ISMRVerifier {
    bytes private response = abi.encode(true);
    bool private shouldRevert;

    function setResponse(bytes memory data, bool reverts) external {
        response = data;
        shouldRevert = reverts;
    }

    function verify(bytes calldata, uint256[10] calldata) external view returns (bool) {
        bytes memory data = response;
        bool reverts = shouldRevert;
        assembly ("memory-safe") {
            if reverts { revert(add(data, 32), mload(data)) }
            return(add(data, 32), mload(data))
        }
    }
}
