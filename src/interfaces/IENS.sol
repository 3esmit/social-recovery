// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

interface IENS {
    function resolver(bytes32 node) external view returns (address);
}
