// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IENS} from "../../src/interfaces/IENS.sol";

contract MockENS is IENS {
    mapping(bytes32 node => address) public override resolver;

    function setResolver(bytes32 node, address resolver_) external {
        resolver[node] = resolver_;
    }
}
