// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IENSResolver} from "../../src/interfaces/IENSResolver.sol";

contract MockResolver is IENSResolver {
    mapping(bytes32 node => address) public override addr;

    function setAddr(bytes32 node, address signer) external {
        addr[node] = signer;
    }
}
