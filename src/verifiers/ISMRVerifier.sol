// SPDX-License-Identifier: CC0-1.0
pragma solidity ^0.9.0;

/// @notice Deployment-specific verifier for the weighted membership and secret proof.
interface ISMRVerifier {
    /// @notice Verify the proof against the ten canonical public input limbs.
    function verify(bytes calldata proof, uint256[10] calldata inputs) external view returns (bool);
}
