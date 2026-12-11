// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

/// @notice Secret Multisig Recovery, as proposed in ethereum/EIPs#2429.
interface IERC2429 {
    event SetupRequested(address indexed who, uint256 activation);
    event Activated(address indexed who);
    event Approved(bytes32 indexed approveHash, bytes32 leaf);
    event Execution(address indexed who, bool success);

    struct RecoverySet {
        bytes32 publicHash;
        uint256 setupDelay;
        uint256 timestamp;
    }

    /// @notice Install the caller's first commitment or request a delayed replacement.
    function setup(bytes32 publicHash, uint256 setupDelay) external;

    /// @notice Activate the account's pending commitment once the active policy's delay elapses.
    function activate(address who) external;

    /// @notice Cancel the caller's pending replacement.
    function cancelSetup() external;

    /// @notice Approve as the caller, optionally identified by a currently resolving ENS node.
    function approve(bytes32 approveHash, bytes32 ensNode) external;

    /// @notice Relay a guardian's EIP-191 version 0 approval.
    function approvePreSigned(address signer, bytes32 approveHash, bytes32 ensNode, bytes calldata signature) external;

    /// @notice Execute the approved account call and retire its recovery configuration.
    /// @param leafHashes Alternating guardian identifiers and uint256 weights, one bytes32 per field.
    /// @param indexes Ordered pairs of indexes into weighted leaves, proofs, then computed parents.
    function execute(
        bytes32 executeHash,
        bytes32 merkleRoot,
        address calldest,
        bytes calldata callData,
        bytes32[] calldata leafHashes,
        bytes32[] calldata proofs,
        uint256[] calldata indexes
    ) external;
}
