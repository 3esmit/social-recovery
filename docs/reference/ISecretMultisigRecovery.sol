// SPDX-License-Identifier: CC0-1.0
pragma solidity ^0.9.0;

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

    event PolicyChangeRequested(address indexed account, uint64 indexed targetEpoch, bytes32 commitment,
                                bytes16 salt, uint48 activateAfter);
    event PolicyChangeCancelled(address indexed account, uint64 indexed targetEpoch, bytes32 commitment, bytes16 salt);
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

    /// @notice Initialize the calling account and propose its first policy for delayed activation.
    function onInstall(bytes calldata data) external;
    /// @notice Retire the calling account's policy and clear both queues, retaining its last effective epoch.
    function onUninstall(bytes calldata data) external;
    /// @notice Identify the module as an ERC-7579 executor (type 2).
    function isModuleType(uint256 moduleTypeId) external view returns (bool);

    /// @notice Return the last effective epoch, next request nonce and current policy (zero when inactive).
    function policyOf(address account) external view returns (uint64 epoch, uint64 nonce, Policy memory policy);
    /// @notice Return the proposed policy and its earliest activation time. All-zero fields mean no proposal.
    function pendingPolicyOf(address account) external view returns (uint64 targetEpoch, Policy memory candidate,
                                                                    uint48 activateAfter);
    /// @notice Return the queued digest and execution window. Zero fields indicate an empty queue.
    function pendingOf(address account) external view returns (bytes32 digest, uint48 executeAfter, uint48 executeUntil);
    /// @notice Return the delay in seconds for policy activation and recovery execution.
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

    /// @notice Propose a policy for the calling account or replace its existing proposal, restarting the delay.
    function replacePolicy(Policy calldata replacement) external;
    /// @notice Activate the exact mature proposal when the account has no scheduled recovery.
    function activatePolicy(address account, uint64 targetEpoch, Policy calldata expected) external;
    /// @notice Discard the calling account's matching policy proposal.
    function cancelPolicyChange(uint64 targetEpoch, Policy calldata expected) external;
    /// @notice Veto only the calling account's matching scheduled recovery.
    function cancel(bytes32 digest) external;
    /// @notice Advance the calling active account's nonce when it has no scheduled recovery.
    function invalidateApprovals() external;
}
