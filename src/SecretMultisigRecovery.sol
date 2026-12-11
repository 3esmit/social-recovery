// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {ISecretMultisigRecovery, ISMRAccount} from "./interfaces/ISecretMultisigRecovery.sol";
import {ISMRHost} from "./interfaces/ISMRHost.sol";
import {SMRAdmission} from "./libraries/SMRAdmission.sol";
import {SMRHash} from "./libraries/SMRHash.sol";
import {SMRStaticCall} from "./libraries/SMRStaticCall.sol";

/// @notice ERC-7579 executor for delayed policy activation and proof-backed recovery of a managed owner.
contract SecretMultisigRecovery is ISecretMultisigRecovery {
    // The immutable getters are part of the deployment ABI.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable override verifier;
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    uint48 public immutable override delay;
    /// @notice Digest of the deployment's verification key, for comparison with its authenticated manifest.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    bytes32 public immutable verificationKeyId;
    bytes32 private immutable VERIFIER_CODE_HASH;

    struct Proposal {
        uint64 targetEpoch;
        uint48 activateAfter;
        Policy candidate;
    }

    struct QueuedRecovery {
        bytes32 digest;
        uint48 executeAfter;
        uint48 executeUntil;
    }

    struct AccountState {
        uint64 epoch;
        uint64 nonce;
        bool installed;
        bool busy;
        Policy active;
        Proposal proposal;
        QueuedRecovery recovery;
    }

    mapping(address account => AccountState) private accounts;

    constructor(address verifier_, bytes32 verificationKeyId_, uint48 delay_) {
        if (verifier_.code.length == 0 || verificationKeyId_ == bytes32(0)) revert InvalidProof();
        if (delay_ < 1 days || delay_ > 30 days) revert OutsideWindow();
        verifier = verifier_;
        VERIFIER_CODE_HASH = verifier_.codehash;
        verificationKeyId = verificationKeyId_;
        delay = delay_;
    }

    /// @dev Take this lock before consulting the host and hold it through the final readbacks.
    modifier transition(address account) {
        _enter(account);
        _;
        _leave(account);
    }

    function _enter(address account) private {
        AccountState storage state = accounts[account];
        if (state.busy) revert InvalidState();
        state.busy = true;
    }

    function _leave(address account) private {
        accounts[account].busy = false;
    }

    modifier installed(address account) {
        _requireInstalled(account);
        _;
    }

    function _requireInstalled(address account) private view {
        if (!accounts[account].installed || !_hostInstalled(account)) revert InvalidState();
    }

    function isModuleType(uint256 moduleTypeId) external pure override returns (bool) {
        return moduleTypeId == 2;
    }

    function policyOf(address account)
        external
        view
        override
        returns (uint64 epoch, uint64 nonce, Policy memory policy)
    {
        AccountState storage state = accounts[account];
        return (state.epoch, state.nonce, state.active);
    }

    function pendingPolicyOf(address account)
        external
        view
        override
        returns (uint64 targetEpoch, Policy memory candidate, uint48 activateAfter)
    {
        Proposal storage proposal = accounts[account].proposal;
        return (proposal.targetEpoch, proposal.candidate, proposal.activateAfter);
    }

    function pendingOf(address account)
        external
        view
        override
        returns (bytes32 digest, uint48 executeAfter, uint48 executeUntil)
    {
        QueuedRecovery storage request = accounts[account].recovery;
        return (request.digest, request.executeAfter, request.executeUntil);
    }

    function onInstall(bytes calldata data) external override transition(msg.sender) {
        AccountState storage state = accounts[msg.sender];
        if (state.installed) revert InvalidState();
        // abi.encode(Policy) has two words. The bytes16 salt is right-padded.
        if (data.length != 64 || bytes16(data[48:64]) != bytes16(0)) revert InvalidPolicy();
        Policy memory candidate = abi.decode(data, (Policy));
        state.installed = true;
        _propose(state, candidate);
    }

    function onUninstall(bytes calldata data) external override transition(msg.sender) {
        AccountState storage state = accounts[msg.sender];
        if (!state.installed || data.length != 1 || data[0] != 0x01) revert InvalidState();
        state.installed = false;
        delete state.nonce;
        delete state.active;
        _discardProposal(msg.sender, state);
        bytes32 digest = state.recovery.digest;
        if (digest != bytes32(0)) {
            delete state.recovery;
            emit RecoveryCancelled(msg.sender, digest);
        }
        emit PolicyChanged(msg.sender, state.epoch, bytes32(0), bytes16(0));
    }

    function replacePolicy(Policy calldata replacement) external override transition(msg.sender) installed(msg.sender) {
        _propose(accounts[msg.sender], replacement);
    }

    function cancelPolicyChange(uint64 targetEpoch, Policy calldata expected)
        external
        override
        transition(msg.sender)
        installed(msg.sender)
    {
        AccountState storage state = accounts[msg.sender];
        _requireProposal(state.proposal, targetEpoch, expected);
        _discardProposal(msg.sender, state);
    }

    function activatePolicy(address account, uint64 targetEpoch, Policy calldata expected)
        external
        override
        transition(account)
        installed(account)
    {
        AccountState storage state = accounts[account];
        _requireProposal(state.proposal, targetEpoch, expected);
        if (state.recovery.digest != bytes32(0) || targetEpoch != _increment(state.epoch)) revert InvalidState();
        if (block.timestamp < state.proposal.activateAfter) revert OutsideWindow();
        state.active = expected;
        state.epoch = targetEpoch;
        state.nonce = 0;
        delete state.proposal;
        emit PolicyChanged(account, targetEpoch, expected.commitment, expected.salt);
    }

    function invalidateApprovals() external override transition(msg.sender) installed(msg.sender) {
        AccountState storage state = accounts[msg.sender];
        if (state.active.commitment == bytes32(0) || state.recovery.digest != bytes32(0)) revert InvalidState();
        state.nonce = _increment(state.nonce);
        emit ApprovalsInvalidated(msg.sender, state.epoch, state.nonce);
    }

    function schedule(Recovery calldata request, Approval[] calldata approvals, bytes32 tag, bytes calldata proof)
        external
        override
        transition(request.account)
        installed(request.account)
    {
        AccountState storage state = accounts[request.account];
        if (state.active.commitment == bytes32(0) || state.recovery.digest != bytes32(0)) revert InvalidState();
        if (request.epoch != state.epoch || request.nonce != state.nonce) revert InvalidRequest();
        if (block.timestamp > request.validUntil) revert OutsideWindow();
        _validateNewOwner(request.account, request.newOwner);
        _validatePolicy(state.active, Policy({commitment: request.nextCommitment, salt: request.nextSalt}));
        if (state.epoch == type(uint64).max) revert InvalidState();
        uint64 nextNonce = _increment(state.nonce);
        bytes32 digest = SMRHash.digest(request);
        if (digest == bytes32(0)) revert InvalidRequest();

        if (verifier.codehash != VERIFIER_CODE_HASH) revert InvalidProof();
        SMRAdmission.verify(verifier, request, approvals, state.active, digest, tag, proof);

        uint48 executeAfter = _deadline(delay);
        uint48 executeUntil = _deadline(uint256(delay) + 7 days);
        state.nonce = nextNonce;
        state.recovery = QueuedRecovery({digest: digest, executeAfter: executeAfter, executeUntil: executeUntil});
        emit RecoveryScheduled(request.account, digest, request.newOwner, executeAfter, executeUntil);
    }

    function cancel(bytes32 digest) external override transition(msg.sender) installed(msg.sender) {
        AccountState storage state = accounts[msg.sender];
        _requireDigest(state.recovery, digest);
        delete state.recovery;
        emit RecoveryCancelled(msg.sender, digest);
    }

    function expire(address account, bytes32 digest) external override transition(account) installed(account) {
        AccountState storage state = accounts[account];
        _requireDigest(state.recovery, digest);
        if (block.timestamp <= state.recovery.executeUntil) revert OutsideWindow();
        delete state.recovery;
        emit RecoveryExpired(account, digest);
    }

    function finalize(Recovery calldata request)
        external
        override
        transition(request.account)
        installed(request.account)
    {
        address account = request.account;
        AccountState storage state = accounts[account];
        bytes32 digest = SMRHash.digest(request);
        _requireDigest(state.recovery, digest);
        if (request.epoch != state.epoch) revert InvalidRequest();
        if (block.timestamp < state.recovery.executeAfter || block.timestamp > state.recovery.executeUntil) {
            revert OutsideWindow();
        }

        delete state.recovery;
        _discardProposal(account, state);
        state.epoch = _increment(state.epoch);
        state.nonce = 0;
        state.active = Policy({commitment: request.nextCommitment, salt: request.nextSalt});

        bytes memory action = abi.encodeCall(ISMRAccount.recoverOwner, (request.newOwner));
        ISMRHost(account).executeFromExecutor(bytes32(0), abi.encodePacked(account, uint256(0), action));
        (bool valid, bytes32 owner) = SMRStaticCall.word(account, abi.encodeCall(ISMRAccount.recoveryOwner, ()));
        if (!valid || owner != bytes32(uint256(uint160(request.newOwner))) || !_hostInstalled(account)) {
            revert ExecutionFailed();
        }
        emit RecoveryFinalized(account, digest);
        emit PolicyChanged(account, state.epoch, request.nextCommitment, request.nextSalt);
    }

    function _hostInstalled(address account) private view returns (bool) {
        (bool valid, bytes32 result) =
            SMRStaticCall.word(account, abi.encodeCall(ISMRHost.isModuleInstalled, (2, address(this), "")));
        return valid && result == bytes32(uint256(1));
    }

    function _validateNewOwner(address account, address newOwner) private view {
        if (newOwner == address(0) || newOwner == account || newOwner == address(this)) revert InvalidRequest();
        (bool valid, bytes32 owner) = SMRStaticCall.word(account, abi.encodeCall(ISMRAccount.recoveryOwner, ()));
        if (!valid || uint256(owner) > type(uint160).max) revert InvalidState();
        if (owner == bytes32(uint256(uint160(newOwner)))) revert InvalidRequest();
    }

    function _propose(AccountState storage state, Policy memory candidate) private {
        _validatePolicy(state.active, candidate);
        uint64 targetEpoch = _increment(state.epoch);
        uint48 activateAfter = _deadline(delay);
        _discardProposal(msg.sender, state);
        state.proposal = Proposal({targetEpoch: targetEpoch, activateAfter: activateAfter, candidate: candidate});
        emit PolicyChangeRequested(msg.sender, targetEpoch, candidate.commitment, candidate.salt, activateAfter);
    }

    function _validatePolicy(Policy storage active, Policy memory candidate) private view {
        if (
            candidate.commitment == bytes32(0) || candidate.salt == bytes16(0)
                || candidate.commitment == active.commitment || candidate.salt == active.salt
        ) revert InvalidPolicy();
    }

    function _requireProposal(Proposal storage proposal, uint64 targetEpoch, Policy calldata expected) private view {
        if (proposal.targetEpoch == 0) revert InvalidState();
        if (
            proposal.targetEpoch != targetEpoch || proposal.candidate.commitment != expected.commitment
                || proposal.candidate.salt != expected.salt
        ) revert InvalidPolicy();
    }

    function _discardProposal(address account, AccountState storage state) private {
        Proposal storage proposal = state.proposal;
        if (proposal.targetEpoch == 0) return;
        emit PolicyChangeCancelled(
            account, proposal.targetEpoch, proposal.candidate.commitment, proposal.candidate.salt
        );
        delete state.proposal;
    }

    function _requireDigest(QueuedRecovery storage queued, bytes32 digest) private view {
        if (digest == bytes32(0) || digest != queued.digest) revert InvalidRequest();
    }

    function _increment(uint64 value) private pure returns (uint64) {
        if (value == type(uint64).max) revert InvalidState();
        return value + 1;
    }

    function _deadline(uint256 offset) private view returns (uint48) {
        if (block.timestamp > uint256(type(uint48).max) - offset) revert OutsideWindow();
        // forge-lint: disable-next-line(unsafe-typecast) -- The sum fits uint48 after the bound above.
        return uint48(block.timestamp + offset);
    }
}
