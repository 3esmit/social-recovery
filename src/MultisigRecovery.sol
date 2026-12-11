// SPDX-License-Identifier: CC0-1.0
pragma solidity 0.9.0;

import {IERC2429} from "./interfaces/IERC2429.sol";
import {IENS} from "./interfaces/IENS.sol";
import {IENSResolver} from "./interfaces/IENSResolver.sol";
import {ECDSA} from "./libraries/ECDSA.sol";
import {MerkleMultiProof} from "./libraries/MerkleMultiProof.sol";

/// @notice ERC-2429 singleton. Each account installs and manages its own one-use recovery commitment.
contract MultisigRecovery is IERC2429 {
    uint256 public constant THRESHOLD = 100e18;
    // Preserve the historical ens() getter.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    IENS public immutable ens;

    mapping(address account => RecoverySet) public active;
    mapping(address account => RecoverySet) public pending;
    mapping(address account => uint256) public nonce;
    mapping(address account => mapping(bytes32 publicHash => bool)) public used;
    mapping(bytes32 leafHash => mapping(bytes32 approveHash => bool)) public approved;
    bool private transient executing;

    error InvalidCommitment();
    error CommitmentAlreadyUsed();
    error NoPendingSetup();
    error SetupDelayPending();
    error InvalidSignature();
    error InvalidENS();
    error InvalidLeafData();
    error MissingApproval(bytes32 leafHash);
    error InsufficientWeight();
    error InvalidProof();
    error RecoveryCallFailed();
    error ReentrantExecution();

    constructor(IENS registry) {
        ens = registry;
    }

    /// @inheritdoc IERC2429
    function setup(bytes32 publicHash, uint256 setupDelay) external {
        if (publicHash == bytes32(0)) revert InvalidCommitment();
        if (used[msg.sender][publicHash]) revert CommitmentAlreadyUsed();
        used[msg.sender][publicHash] = true;
        RecoverySet memory next =
            RecoverySet({publicHash: publicHash, setupDelay: setupDelay, timestamp: block.timestamp});
        RecoverySet storage current = active[msg.sender];
        if (current.publicHash == bytes32(0)) {
            active[msg.sender] = next;
            emit Activated(msg.sender);
        } else {
            pending[msg.sender] = next;
            // Saturate only the event field when the mathematical deadline exceeds uint256.
            uint256 delay = current.setupDelay;
            uint256 activation =
                delay > type(uint256).max - block.timestamp ? type(uint256).max : block.timestamp + delay;
            emit SetupRequested(msg.sender, activation);
        }
    }

    /// @inheritdoc IERC2429
    function activate(address who) external {
        RecoverySet storage next = pending[who];
        if (next.publicHash == bytes32(0)) revert NoPendingSetup();
        if (block.timestamp - next.timestamp < active[who].setupDelay) revert SetupDelayPending();
        active[who] = next;
        delete pending[who];
        emit Activated(who);
    }

    /// @inheritdoc IERC2429
    function cancelSetup() external {
        if (pending[msg.sender].publicHash == bytes32(0)) revert NoPendingSetup();
        delete pending[msg.sender];
        emit SetupRequested(msg.sender, 0);
    }

    /// @inheritdoc IERC2429
    function approve(bytes32 approveHash, bytes32 ensNode) external {
        _approve(msg.sender, approveHash, ensNode);
    }

    /// @inheritdoc IERC2429
    function approvePreSigned(address signer, bytes32 approveHash, bytes32 ensNode, bytes calldata signature) external {
        bytes32 signingHash = keccak256(abi.encodePacked(hex"1900", address(this), block.chainid, approveHash, ensNode));
        if (!ECDSA.isValidSignature(signer, signingHash, signature)) revert InvalidSignature();
        _approve(signer, approveHash, ensNode);
    }

    function _approve(address signer, bytes32 approveHash, bytes32 ensNode) private {
        bytes32 leafHash;
        if (ensNode == bytes32(0)) {
            leafHash = keccak256(abi.encodePacked(bytes1(0x00), bytes32(uint256(uint160(signer)))));
        } else {
            address resolver = ens.resolver(ensNode);
            if (resolver == address(0) || IENSResolver(resolver).addr(ensNode) != signer) revert InvalidENS();
            leafHash = keccak256(abi.encodePacked(bytes1(0x01), ensNode));
        }
        approved[leafHash][approveHash] = true;
        emit Approved(approveHash, leafHash);
    }

    /// @inheritdoc IERC2429
    function execute(
        bytes32 executeHash,
        bytes32 merkleRoot,
        address calldest,
        bytes calldata callData,
        bytes32[] calldata leafHashes,
        bytes32[] calldata proofs,
        uint256[] calldata indexes
    ) external {
        if (executing) revert ReentrantExecution();
        bytes32 partialReveal = keccak256(abi.encodePacked(executeHash));
        bytes32 commitment = active[calldest].publicHash;
        if (
            commitment == bytes32(0)
                || commitment != keccak256(abi.encodePacked(partialReveal, keccak256(abi.encodePacked(merkleRoot))))
        ) {
            revert InvalidCommitment();
        }
        bytes32[] memory leaves = _consumeApprovals(leafHashes, partialReveal, calldest, callData);
        if (!MerkleMultiProof.verify(merkleRoot, leaves, proofs, indexes)) revert InvalidProof();

        ++nonce[calldest];
        delete active[calldest];
        delete pending[calldest];
        executing = true;
        (bool success,) = calldest.call(callData);
        if (!success) revert RecoveryCallFailed();
        executing = false;
        emit Execution(calldest, true);
    }

    function _consumeApprovals(
        bytes32[] calldata leafHashes,
        bytes32 partialReveal,
        address calldest,
        bytes calldata callData
    ) private returns (bytes32[] memory leaves) {
        uint256 length = leafHashes.length;
        if (length == 0 || length % 2 != 0 || length > 2 * MerkleMultiProof.MAX_INPUTS) revert InvalidLeafData();
        leaves = new bytes32[](length / 2);
        // Subtract from the threshold so even a sum exceeding uint256 can be evaluated.
        uint256 remaining = THRESHOLD;
        for (uint256 i = 0; i < leaves.length; ++i) {
            bytes32 leafHash = leafHashes[2 * i];
            uint256 weight = uint256(leafHashes[2 * i + 1]);
            bytes32 approveHash = keccak256(abi.encodePacked(leafHash, partialReveal, calldest, callData));
            if (!approved[leafHash][approveHash]) revert MissingApproval(leafHash);
            delete approved[leafHash][approveHash];
            leaves[i] = keccak256(abi.encodePacked(leafHash, weight));
            remaining = weight >= remaining ? 0 : remaining - weight;
        }
        if (remaining != 0) revert InsufficientWeight();
    }
}
