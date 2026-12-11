// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IERC2429} from "../../src/interfaces/IERC2429.sol";

contract MockAccount {
    error Unauthorized();
    error ZeroOwner();

    IERC2429 public immutable RECOVERY;
    address public owner;

    constructor(IERC2429 recovery_, address owner_) {
        RECOVERY = recovery_;
        _setOwner(owner_);
    }

    function setupRecovery(bytes32 publicHash, uint256 setupDelay) external {
        if (msg.sender != owner) revert Unauthorized();
        RECOVERY.setup(publicHash, setupDelay);
    }

    function recover(address newOwner) public {
        if (msg.sender != address(RECOVERY)) revert Unauthorized();
        _setOwner(newOwner);
    }

    function recoverAndSetup(address newOwner, bytes32 publicHash, uint256 setupDelay) external {
        recover(newOwner);
        RECOVERY.setup(publicHash, setupDelay);
    }

    function _setOwner(address newOwner) private {
        if (newOwner == address(0)) revert ZeroOwner();
        owner = newOwner;
    }
}
