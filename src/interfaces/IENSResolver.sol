// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

interface IENSResolver {
    function addr(bytes32 node) external view returns (address);
}
