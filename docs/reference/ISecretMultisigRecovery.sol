// SPDX-License-Identifier: CC0-1.0
pragma solidity ^0.8.24;

/// @notice Deployment-specific verifier for the weighted membership and secret proof.
interface ISMRVerifier {
    /// @notice Verify the proof against the ten canonical public input limbs.
    function verify(bytes calldata proof, uint256[10] calldata inputs) external view returns (bool);
}

/// @notice Account hook reached through an authorized ERC-7579 executor self-call.
interface ISMRAccount {
    /// @notice Replace the account's recovery-managed owner with newOwner.
    function recoverOwner(address newOwner) external;
    /// @notice Return the address currently holding the recovery-managed owner role.
    function recoveryOwner() external view returns (address);
}

/// @notice ERC-7579 executor for delayed, owner-cancellable secret multisig recovery.
interface ISecretMultisigRecovery {
    struct Policy {
        bytes32 commitment;
        bytes16 salt;
    }

    struct Recovery {
        address account;
        uint64 epoch;
        uint64 nonce;
        address newOwner;
        bytes32 nextCommitment;
        bytes16 nextSalt;
        uint48 validUntil;
    }

    struct Approval {
        uint8 kind;
        address signer;
        bytes signature;
    }

    event PolicyChanged(address indexed account, uint64 indexed epoch, bytes32 commitment, bytes16 salt);
    event ApprovalsInvalidated(address indexed account, uint64 indexed epoch, uint64 nonce);
    event RecoveryScheduled(address indexed account, bytes32 indexed digest, address indexed newOwner,
                            uint48 executeAfter, uint48 executeUntil);
    event RecoveryCancelled(address indexed account, bytes32 indexed digest);
    event RecoveryExpired(address indexed account, bytes32 indexed digest);
    event RecoveryFinalized(address indexed account, bytes32 indexed digest);

    error InvalidState();
    error InvalidPolicy();
    error InvalidRequest();
    error InvalidApproval();
    error InvalidProof();
    error OutsideWindow();
    error ExecutionFailed();

    /// @notice Install a recovery policy for the calling account.
    function onInstall(bytes calldata data) external;
    /// @notice Retire the calling account's policy and clear its pending request.
    function onUninstall(bytes calldata data) external;
    /// @notice Identify the module as an ERC-7579 executor (type 2).
    function isModuleType(uint256 moduleTypeId) external view returns (bool);

    /// @notice Return the account's epoch, next request nonce and current policy.
    function policyOf(address account) external view returns (uint64 epoch, uint64 nonce, Policy memory policy);
    /// @notice Return the queued digest and execution window. Zero fields indicate an empty queue.
    function pendingOf(address account) external view returns (bytes32 digest, uint48 executeAfter, uint48 executeUntil);
    /// @notice Return this deployment's recovery delay in seconds.
    function delay() external view returns (uint48);
    /// @notice Return the proof verifier for this deployment.
    function verifier() external view returns (address);

    /// @notice Queue a request after verifying the approvals and their proof.
    function schedule(Recovery calldata request, Approval[] calldata approvals,
                      bytes32 tag, bytes calldata proof) external;
    /// @notice Execute the exact queued request within its execution window.
    function finalize(Recovery calldata request) external;
    /// @notice Clear the matching request after its execution window ends.
    function expire(address account, bytes32 digest) external;

    /// @notice Install a replacement policy for the calling idle account.
    function replacePolicy(Policy calldata replacement) external;
    /// @notice Veto the matching request and replace the calling account's policy.
    function cancel(bytes32 digest, Policy calldata replacement) external;
    /// @notice Advance the calling idle account's nonce and retire outstanding approvals.
    function invalidateApprovals() external;
}
