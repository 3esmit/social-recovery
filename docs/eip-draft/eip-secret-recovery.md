---
eip: TBD
title: Secret Multisig Account Recovery
description: A password and a private weighted set of friends authorize delayed owner replacement on a modular smart account.
author: Ricardo Guilherme Schmidt (@3esmit)
discussions-to: TBD
status: Draft
type: Standards Track
category: ERC
created: 2026-12-11
requires: 712, 1271, 7579
---

## Abstract

An account holder who loses their signing key can open an encrypted address book with a password, ask selected friends to approve a new owner, and relay their signatures together. A zero-knowledge proof links the password-derived key and the signing friends to a weighted policy registered before the loss. The chain learns which addresses approved when the request is submitted. The protocol keeps unselected guardian identities, individual weights, the threshold and tree openings out of calldata. A preinstalled ERC-7579 executor enforces a delay, allows the current owner to cancel, and replaces the owner and recovery policy atomically.

## Motivation

Remembering a password and contacting people who recognize you is a practical way to regain access to your own account. Here, each friend answers one question: “Should this account give control to this new address?” They need neither a list of the other friends nor ETH to submit their answer. The old signing key can remain lost. The account holder initiates recovery. There is no beneficiary, inactivity trigger or inheritance transfer.

Status Idea 152 described a semi-private secret, a large address book with few approvals needed, and signing without paying gas. The closed ERC-2429 draft combined a user secret with weighted friends. This proposal preserves that intent and confines the recovery authority to changing the account owner. A friend can remain unaware of enrollment until contacted. Receiving an invitation already gives that friend reason to infer their role. [Idea 152][idea] · [ERC-2429 proposal][old-setup] · [PR history][old-pr]

## Specification

The key words “MUST”, “MUST NOT”, “REQUIRED”, “SHALL”, “SHALL NOT”, “SHOULD”, “SHOULD NOT”, “RECOMMENDED”, “NOT RECOMMENDED”, “MAY”, and “OPTIONAL” in this section are to be interpreted as described in BCP 14 when, and only when, they appear in all capitals. [RFC 2119][r2119] · [RFC 8174][r8174]

### Participants and profile

The **account** is the smart account being recovered. Its **owner** is the authority managed by the account's recovery hook. A **guardian** is an enrolled Ethereum address with a positive integer weight. A **requester** has recovered the private policy and controls the proposed new owner. A **relayer** supplies gas. These roles need no shared operator. Guardians sign offchain. Any address MAY schedule, expire, or finalize a recovery.

The REQUIRED profile accepts Ethereum secp256k1 signatures and deployed ERC-1271 wallets. It discloses the approving addresses in transaction calldata. All members and the full policy are private at enrollment. The protocol MUST NOT require disclosure of unselected members, leaves, paths, threshold, weights, password, or password-derived keys on chain. If all guardians approve, all their addresses become visible.

Each deployment MUST have an immutable module, proof verifier, verification key, account action and delay, with no administrator able to change their meaning. A wallet MUST select a trusted deployment before loss, confirm installation as an ERC-7579 executor, and authenticate the account's recovery hook. Anyone choosing a different verifier suite deploys a different module with its own EIP-712 domain. [ERC-7579][erc7579]

### Bytes, keys and enrollment

`H` is SHA-256. `||` concatenates bytes without padding or lengths. `U8`, `U16`, `U32`, `U64` and `U256` encode an unsigned integer in exactly 1, 2, 4, 8 and 32 bytes respectively, most significant byte first. Addresses are raw 20-byte values. Each leading `0x00` through `0x08` in the constructions below is **one byte**. Keccak-256 is used separately for EIP-712. All arithmetic affecting state, constraints and decoding MUST reject out-of-range values and MUST NOT wrap.

For each new policy, including on another chain, the enrolling client MUST generate an independent, nonzero 16-byte salt and independent uniformly random 32-byte blinds for all occupied leaves using a cryptographic random source. The first installation uses epoch 1. Subsequent policies use the next epoch from the module's persistent counter. Let:

```text
scope = H(0x00 || U256(chainId) || account || module || U64(epoch) || salt)
P     = UTF8(NFC(password))
M     = Argon2id(P, salt, version=0x13, m=65536 KiB, t=3, p=4, outlen=32)
K     = H(0x08 || M)
B     = H(0x07 || M || scope)
```

The input password MUST be nonempty Unicode scalar text. Preserve case, spaces and punctuation, apply NFC, encode as UTF-8 with no BOM, reject ill-formed input, and supply no Argon2 secret or associated data. Clients MUST use this profile without a cheaper fallback. `K` is the secret witness key and `B` the backup key. A client SHOULD erase intermediate keys after use and SHOULD ask for a fresh passphrase after suspected disclosure. No onchain function accepts the password. [Unicode normalization][nfc] · [Argon2id][argon]

A policy occupies a binary tree with 64 indexed slots. Assign each of 1–64 guardians to a different slot. Each guardian has a kind (0 for an Ethereum signing key, 1 for an ERC-1271 wallet), a nonzero address, a weight in 1–65535, and a blind. Enrollment MUST reject duplicate addresses, including across kinds, and a threshold outside 1 through the sum of the largest 16 weights (or all weights if fewer). At most 16 approvals fit in one request. The enrolling client MUST validate the full policy before committing it. The chain can validate the disclosed quorum without learning whether the owner chose other members wisely.

```text
occupied leaf = H(0x01 || U8(kind) || address || U16(weight) || blind)
empty leaf    = H(0x02)
parent        = H(0x03 || left || right)
C             = H(0x04 || scope || K || root || U32(threshold))
```

Build exactly six levels of parents by pairing positions (0,1), (2,3), and so on in each level. Preserve left/right order. Siblings in a path are supplied leaf first. At level j, bit j of the slot, starting with its least significant bit, determines whether the current node is the right child. Only `(C, salt)` is installed. The all-zero commitment is reserved for an inactive policy.

A guardian MAY be selected by ENS name. A client offering this option MUST normalize the name, resolve and display a nonzero 20-byte address for the intended chain at enrollment, and obtain the owner's confirmation of the address and signing kind. A missing or ambiguous chain record MUST fail unless the owner independently supplies and confirms the literal address. Keep the name and lookup context as private contact data. A transfer, expiry, wildcard response or later resolver change MUST NOT change the committed signer. Re-enroll to follow a new address. [ERC-137][erc137] · [ENS normalization][ens15] · [Wildcard resolution][ens10] · [Chain-specific records][ens11]

### Portable recovery kit

A conforming enrollment client MUST offer an export and a tested means to find it after losing the account key and original device. A conforming recovery client MUST accept the following kit. Storage and discovery are chosen by the user, for example an encrypted file in an independently accessible backup. The account, module, chain, kit locator, and an authenticated content address for the deployment's prover manifest MUST be recoverable independently of the lost key and the original wallet provider. The current salt, epoch and commitment are readable from the module. Clients SHOULD back up contact routes that are usable from a replacement device.

```text
file      = ASCII("SMR1") || nonce12 || ciphertext || tag16
AAD       = ASCII("SMR1") || scope || C
plaintext = U32(threshold) || slot[0] || ... || slot[63] || U32(L) || hints[L] || pad
```

Use RFC 8439 IETF ChaCha20-Poly1305 with key `B`, a 12-byte nonce unique under that key, this exact AAD, and a 16-byte tag. Each empty slot is 56 zero bytes. An occupied slot is `0x01 || U8(kind) || address || U16(weight) || blind`. Nonempty hints are a UTF-8 JSON object with unique keys equal to the canonical decimal indices of occupied slots (no leading zeros) and string contact hints as values. Empty hints use length zero. Padding is any number of zero bytes. An exporter SHOULD pad kits to a common size when their lengths would distinguish contact directories. [AEAD construction][aead]

After authenticating the entire ciphertext, the importer MUST check the encoding, slots, threshold and current onchain commitment by rebuilding the tree. It MUST reject stale kits or mismatches before asking friends to sign. The next kit MUST be prepared, backed up and checked under the proposed next epoch before requesting approvals for it. Enrollment and recovery MUST NOT send the plaintext roster or proof witness to guardians or relayers. A party that receives an encrypted kit can test password guesses offline.

### Guardian consent and request identifier

Guardians sign the following EIP-712 types, including the field order, case and widths shown. The domain values are name `Secret Multisig Recovery`, version `1`, current EVM chain ID, and the module address as verifying contract. The primary type is `Recovery`. [EIP-712][eip712]

```text
EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
Recovery(address account,uint64 epoch,uint64 nonce,address newOwner,bytes32 nextCommitment,bytes16 nextSalt,uint48 validUntil)
D = keccak256(0x1901 || domainSeparator || hashStruct(Recovery))
```

Use EIP-712's 32-byte field encoding inside each struct hash. In particular `bytes16` is right-padded and integer and address values are left-padded. The request identifier is `D`. The epoch selects the current commitment. The nonce is the account's next recovery nonce within that epoch. `validUntil` is the last block timestamp, in seconds, at which the request can be **scheduled**. The replacement policy in the signature targets the same account, chain and module at `epoch + 1`. The requester MUST confirm control of the new owner and the successor policy before solicitation, for example by validating a fresh local challenge using the new credential and restoring the next kit. Guardian software SHOULD display the chain, account, module, new owner, successor commitment, deadline and delay and prompt for independent identity and destination verification. Individual invitations need contain only the common request and the recipient's reply route. Additional friends can sign the same request without consulting earlier signers.

A submitted array has 1–16 approvals in strictly increasing numerical order by signer address regardless of kind. The module MUST reject zero addresses, duplicate addresses, unordered entries and unknown kinds. Compute:

```text
S = H(0x05 || U8(number of approvals) || (U8(kind) || signer)[0] || ... || (U8(kind) || signer)[last])
T = H(0x06 || scope || K || root || D || S)
```

For each entry verify the signature over exactly `D` before admission. The committed kind determines the check. Failure MUST reject the request without trying another kind.

- **Kind 0.** Accept exactly 65 bytes `r || s || v` with 32-byte big-endian scalars, `1 <= r < n`, `1 <= s <= floor(n/2)`, and a final byte 27 or 28, where `n` is the secp256k1 group order. The EVM recovery result MUST equal the nonzero signer. This kind deliberately authorizes the signing key even if the address has delegated code. [EIP-2][eip2]
- **Kind 1.** Require deployed code and a successful `STATICCALL` to `isValidSignature(bytes32,bytes)` on the signer with `(D, signature)`. Require a properly ABI-encoded `bytes4` result with magic value `0x1626ba7e`. Empty, malformed or reverting answers fail. Pass only the enrolled wallet's signature encoding. The module MUST NOT invoke a factory, run ERC-6492 preparation calls or grant an ECDSA fallback for this kind. A counterfactual wallet can deploy first and return a native signature. Approvals are evaluated against EVM state at scheduling. [ERC-1271][erc1271] · [ERC-6492][erc6492]
- **Passkeys.** A deployed kind-1 wallet MAY validate a WebAuthn assertion. A client using this option MUST use the 32 raw bytes of `D` as the challenge. Its wallet verifier MUST check the registered credential/key, `webauthn.get`, the base64url challenge, allowed origin, RP ID hash, user presence and user verification, enforce its cross-origin policy, and verify the signature over `authenticatorData || SHA256(original clientDataJSON bytes)`. For ES256, P-256 verification is one step in this check. Clients MUST confirm support on the actual chain and reject missing or malformed precompile results. [WebAuthn assertion verification][webauthn] · [RIP-7212][rip7212] · [EIP-7951][eip7951]

### Zero-knowledge statement

The module MUST derive `scope` and `C` from trusted current state, `D` from the submitted request and domain, and `S` from the exact approvals it verifies. Only `T` and the opaque proof come from the prover as proof-specific calldata. The verifier's ten public inputs are the high then low 128-bit unsigned limbs of **scope, C, D, S, T**, in that order. For each 32-byte string, decode its first and last 16 bytes separately as big-endian integers. No reduction of a 256-bit digest modulo a scalar field is permitted. Every limb is constrained to 128 bits.

The REQUIRED proof is a zero-knowledge argument of knowledge for the following relation. The private witness consists of `K`, the root, threshold, count, and the active entries' kinds, addresses, weights, blinds, slot indices and six siblings each. No signature bytes are private circuit inputs in this profile.

1. Range-constrain every value to its specified width, including bytes and path bits. Require 1–16 active entries, each with a valid kind, nonzero address, positive weight and slot in 0–63. Active rows form a prefix. Any unused witness rows in a padded representation MUST be zero and contribute nothing.
2. Recompute `S` from exactly the active, strictly address-ordered entries. Require distinct active slots. For each entry recompute the occupied leaf and all six ordered parents and require the same private root.
3. Check `1 <= threshold <= sum(active weights)` with ordinary integer arithmetic. The largest possible sum is 1,048,560. Constrain the accumulator and comparison to prevent field wraparound.
4. Recompute and equate `C` and `T` using the exact formulas above. This binds the same secret key and tree to the current policy, request **and** the signer list actually checked by the EVM. Verifying a proof for a different digest, signer list, chain, epoch, account or module MUST fail.

The proof establishes knowledge of the **password-derived key and tree openings**. Honest enrollment derives that key with Argon2id outside the circuit. Possession of copied witness material suffices to prove the statement. The proof does not attest to the user's memory, a fresh KDF evaluation or the identity of the human operating the client.

The module MUST call its pinned verifier with `STATICCALL` and accept only a successful ABI-encoded Boolean true. A deployment MUST publish a content-addressed manifest identifying the relation version, proof system and zero-knowledge variant, curve, proof byte encoding including point validation, compiler/backend versions, circuit artifact, proving and verification key digests, verifier address and bytecode hash, and setup parameters and provenance. It MUST make the proving artifacts available to independent clients. The verifier MUST reject malformed proofs, noncanonical encodings and invalid public inputs. Clients MUST check the manifest against the enrolled content address, the installed verifier address and its deployed code hash, then verify artifact digests before use. Proof bytes are interoperable within that deployment's suite. There is no global verification key for this draft.

### Module and account interfaces

The Solidity ABI below defines the profile. The account authenticates its management calls before calling the module. All account-owned operations use `msg.sender` as the account key. Methods with a caller-supplied account argument are public operations or views.

```solidity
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
```

### Installation, admission and execution

A deployment's delay MUST be an immutable integer from 86,400 through 2,592,000 seconds, inclusive. Seven days is RECOMMENDED for a general-purpose wallet. The execution window is always 604,800 seconds. All times below use `block.timestamp`. The host MUST support module type 2, mode `bytes32(0)` (single CALL, default revert-on-failure), authenticated installation/removal, both lifecycle callbacks, and the two account hook methods above. The module MUST report true for type 2 only. The account MUST restrict `executeFromExecutor` to authorized installed executors and `recoverOwner` to authenticated account self-calls. The module MUST never accept a caller-specified selector, execution mode, value, target or arbitrary recovery calldata. [ERC-7579 modes and encoding][modes]

The hook MUST expose the actual current managed owner and replace its authority, including all account validation paths that use that owner. Compatible hosts MUST invalidate the policy (uninstall or rotate, cancelling any pending request) atomically when the managed owner is changed by other means. The wallet MUST disclose independent authorities that survive the hook, such as another installed executor or the underlying EIP-7702 key. Module calls and external hooks MUST be guarded against same-account reentrancy, including management and lifecycle callbacks during finalization.

Per account, retain an installation flag, a persistent last policy epoch, the next nonce, current `Policy`, and either no pending request or `(D, executeAfter, executeUntil)`. Initially all fields are zero. Public actions on an active policy MUST require both successful module initialization and current installation according to the host's `isModuleInstalled(2, module, "")`. In this profile the additional context is empty. A zero pending digest denotes no request, so scheduling MUST reject the reserved digest zero. Define the following transitions:

| Operation | Preconditions | Atomic effects |
| --- | --- | --- |
| Install | Account calls `onInstall` while uninstalled with `abi.encode(Policy)` and a valid new policy. | Set installed. Advance epoch by one, set nonce zero, store policy, emit `PolicyChanged`. |
| Replace | Installed calling account, no pending request. | Advance epoch, reset nonce, store valid replacement, emit `PolicyChanged`. Also enables recovery after a veto that disabled it. |
| Invalidate unsigned or unsubmitted attempts | Installed calling account, active policy, no pending request. | `invalidateApprovals` advances nonce by one. Emit `ApprovalsInvalidated` with the new nonce. |
| Schedule | Installed active account, no pending request, matching epoch and nonce, `now <= validUntil`, valid successor, valid signatures and proof. | Advance nonce by one. Store `(D, now + delay, now + delay + 604800)`. Emit `RecoveryScheduled`. Existing owner remains in control. |
| Cancel | Installed calling account, a nonempty pending request and its exact digest. Allowed until a finalize or expiry clears it. | Clear pending. Advance epoch, reset nonce, and store a valid replacement or the all-zero policy to disable recovery immediately. Emit `RecoveryCancelled` and `PolicyChanged`. |
| Finalize | Installed active account. Recompute `D` from supplied request under the current domain, match pending digest and current epoch, and require `executeAfter <= now <= executeUntil`. | Consume pending. Advance epoch, reset nonce, store the exact signed successor and execute the fixed owner rotation below, atomically. Emit `RecoveryFinalized` and `PolicyChanged` on success. |
| Expire | Nonempty pending request, exact digest, `now > executeUntil`. | Clear pending and emit `RecoveryExpired`. The nonce consumed at scheduling stays consumed. The same policy can authorize a fresh attempt. |
| Uninstall | Account removes this module and calls `onUninstall` with nonempty data `hex"01"`. | Clear installation, pending, policy and nonce. Retain the last epoch across deletion and reinstallation. Emit `RecoveryCancelled` for any cleared request and `PolicyChanged` with that epoch and zero policy. |

A valid new policy has a nonzero salt and commitment. On replacement or succession the module MUST also reject reuse of either field from the active policy. An honest client MUST reblind the tree and rederive the key under a fresh salt on every rotation. If the password may have been guessed or exposed, the client SHOULD choose a different password. The all-zero veto needs no prepared kit. Only the client can test the next opening and recoverability of the privately selected threshold.

At scheduling the module MUST check that `newOwner` is nonzero, differs from the current managed owner, account and module, and that the request's `(nextCommitment,nextSalt)` passes the new-policy checks. It MUST reject an epoch or nonce that cannot advance. Invalid calls, including insufficient signatures and failed proof checks, MUST revert with no persistent state change. Expired unsubmitted signatures cannot be scheduled. If a valid unsubmitted request leaks before its deadline, the owner can invalidate its nonce or replace the policy. After an exposed failed or expired attempt a client with account access SHOULD rotate the policy. A locked-out owner MAY retry with fresh approvals using the current nonce. A stranger's invalid transaction cannot burn an epoch or force a password change.

At finalization the stored digest authenticates the original nonce and admission deadline. The module MUST NOT require that original nonce to equal the **already advanced** next nonce, reapply the admission deadline, or recheck mutable ERC-1271 authorizations. It MUST call only:

```solidity
bytes memory action = abi.encodeCall(ISMRAccount.recoverOwner, (request.newOwner));
account.executeFromExecutor(bytes32(0), abi.encodePacked(address(account), uint256(0), action));
```

The host MUST revert if it cannot perform the rotation. The module MUST check after the call that `recoveryOwner() == request.newOwner` and that it remains installed. A malformed readback, execution failure or violated postcondition MUST revert the entire transaction, restoring the pending request and old policy. A correctly admitted request can be finalized by another relayer until the execution window closes. A successful recovery immediately retires the old policy. Normal account transactions continue throughout a pending recovery.

The interface errors identify invalid phase or installation (`InvalidState`), policy (`InvalidPolicy`), request fields or digest (`InvalidRequest`), guardian checks (`InvalidApproval`), proof (`InvalidProof`), time bounds (`OutsideWindow`) and host execution (`ExecutionFailed`). A module SHOULD use these errors for corresponding failures. Error precedence has no consensus significance.

## Rationale

### Why approvals are public in the baseline

A guardian signature and a Merkle opening answer different questions. The signature authorizes a particular new owner and successor policy. The opening establishes that this signer has weight in the policy. Checking the signature in the EVM lets a guardian use its existing contract wallet, including a wallet whose quorum or passkey can change. Proving the opening privately keeps even the signing guardian's weight and slot out of calldata. Each friend receives the same typed request. Their signing experience is independent of which other friends ultimately participate. [ERC-1271][erc1271]

Three alternatives illuminate the choice.

- **Public multiproof.** Publishing participating leaves and Merkle siblings is easier to implement and requires no SNARK for membership. It discloses more policy data and still needs a separate, replay-safe secret proof. The original proposal published an execution-secret derivative, root and used leaves. [ERC-2429 execution][old-exec]
- **Private signatures (“solution C”).** An optional future profile can hide even the approving addresses. Use a separately enrolled module/domain, no public approval array or signer hash, and one fixed-size, padded proof. Its public inputs can be scope, policy commitment, request digest and a secret-keyed tag on the request. The private witness adds the selected public keys and signatures to the baseline witness. The circuit derives each enrolled address from its key, validates its signature on the exact digest, checks distinct signers and slots, and sums the weights of valid active rows. For secp256k1 this introduces non-native curve arithmetic and address derivation. A native P-256 credential needs a new leaf schema and full WebAuthn context verification. The profile cannot substitute a private signature for arbitrary live ERC-1271 code and its current state. Proving state-dependent contract execution would need an authenticated state root, block choice and separate validity rules. This extension is a design target without an assigned ABI or interchangeable verification key. A wallet seeking signer anonymity would enroll directly in that profile. [Wallet-team privacy discussion][abc] · [ERC-1271][erc1271] · [WebAuthn][webauthn]
- **One-time keys and blinded approvals.** An enrolled, unlinkable signing key or a contract-wallet credential authorizing a blinded request could move signature checking outside the main circuit. Registering and delivering the deblinding material adds a credential lifecycle. A public certificate binding the wallet to the one-time key can relink it. A plain hash of an approval establishes neither signer authority nor membership. The baseline keeps one signing policy per guardian.

Miguel Mota's Magicians post and its replies document address-book Merkle proofs, the password, and configuration changes. Vitalik suggested weighted Merkle branches and later a flat list of leaf hashes in the PR. The explicit A/B/C labels appear in Luozhu's later account of wallet-team discussions: A uses ERC-1271, B uses stealth addresses, C hides approving signatures with a SNARK. A weighted threshold and a password-bound proof are this proposal's elaboration of C. [Magicians thread][forum] · [Vitalik on Merkle branches][v-branch] · [Vitalik on leaf hashes][v-list] · [A/B/C account][abc]

### Passwords, proofs and cost

A policy commitment that is recomputable from a guessed password and public inputs is a dictionary oracle. Including the account, chain, nonce or a public salt provides domain separation and makes precomputation less reusable. It provides no secret entropy. Here the private root contains random leaf blinds. An observer of the chain alone lacks that root, even with a good guess at every friend's address. Anyone obtaining the authenticated encrypted kit can nevertheless test guesses against its tag. Possession of the root and threshold likewise permits tests against `C`. The service holding a password-only kit is therefore part of the privacy threat model.

The KDF profile requests 64 MiB of memory, three passes and four lanes per evaluation. For an illustrative uniform million-entry dictionary the mean rank is about 500,000 guesses, each with that cost. Real password ranks, hardware, parallelism and memory/time tradeoffs determine elapsed attack time. The authenticated kit cannot promise an online guess limit. Personal details and reproducible biometric-derived strings can be particularly guessable. Guardians can independently decline or rate-limit **requests to authorize**, including requests from someone who successfully guessed the password. An independently held random backup factor improves resistance to kit theft but adds something the owner must retain. RFC 9106's second recommended Argon2id profile fixes one wire-compatible choice. scrypt is a viable separate KDF profile and requires its own algorithm identifier, parameters and vectors. [RFC 9106 §§4, 7.4][argon] · [RFC 7914][scrypt]

The baseline proves possession of `K` instead of putting a 64 MiB memory-hard computation into every proof. A literal proof of the password preimage would also constrain normalization or canonical password bytes, Argon2id, and derivation of `K`. That is a different and more expensive relation. Requiring a private opening as well as a signature quorum helps when guardians collude. Requiring signatures helps when a password is guessed or a kit is decrypted.

SHA-256 gives clients a portable, byte-oriented tree and an unambiguous test vector. A straightforward 16-signer circuit processes 96 interior Merkle hashes before handling leaves, commitments or the request tag. A field-native hash or shared-path circuit is worth benchmarking. A different hash changes the policy encoding and requires new enrollment. The proof hides weights and openings while the signature checks remain public.

Groth16 is a candidate deployment suite with three proof group elements and circuit-specific setup. A deployment would publish its ceremony transcript and pin the relation-specific keys. PLONK offers an updatable universal structured reference string bounded by size, with verification material for the concrete circuit. Noir is a language and toolchain. A Noir deployment using Barretenberg needs an explicitly zero-knowledge backend, such as the Keccak-ZK UltraHonk flavor, plus its exact proof format and verifier. A proving language name alone specifies neither privacy nor gas. [Groth16][groth] · [PLONK][plonk] · [Barretenberg flavors][ultra] · [Keccak-ZK flavor][ultrazk]

On a chain using EIP-1108 pricing, a BN254 pairing call with four pairs costs 181,000 gas (45,000 + 4 × 34,000). That example excludes public-input multiplications, calldata, signatures, storage, and the account call. The passkey precompile is also chain-specific: RIP-7212 specifies 3,450 gas and EIP-7951 specifies 6,900 gas at address 0x100, with differences in exceptional-case handling. Neither figure is a total recovery cost. A browser proving tutorial establishes tool availability. This draft has no measurements for phone or browser proving, proving-key download, peak RAM, or whole-transaction gas. Those measurements need the actual circuit, setup, device and EVM fork before a deployment promises usable latency. Outsourcing the witness to a remote prover exposes the password-equivalent and private social graph. [EIP-1108][gas] · [RIP-7212][rip7212] · [EIP-7951][eip7951] · [Noir browser guide][noir]

### Comparison with prior art

| Prior work | What it authorizes or restores | Decision for this proposal |
| --- | --- | --- |
| Status Idea 152, ERC-2429 and Status prototype | Friends authorize a recovery call. The draft supports weighted leaves and reveals the execution opening. The prototype verifies a Merkle multiproof and forwards guardian-approved calldata to the registered account. [Idea][idea] · [Proposal][old-exec] · [Contract][status-code] | Retain weighted friends, private enrollment and relaying. Restrict execution to one owner change and prove membership privately. |
| Soul Wallet | A guardian hash is stored. Scheduling checks the raw preimage and decodes the whole guardian address array, threshold and salt. [Registration][soul-reg] · [Admission][soul-start] · [Preimage][soul-list] | Keep abstaining friends private after scheduling. |
| Candide Safe Social Recovery Module | Public guardian roster, typed approvals, cancellable delayed execution. The UX API lists 3-, 7- and 14-day deployments. [Roster][cand-roster] · [Approvals][cand-sign] · [Delay options][cand-days] | Reuse delayed permissionless execution and owner veto. Keep the private weight policy offchain. |
| Safe{RecoveryHub} Custom | A designated recoverer proposes a Safe signer-policy change through a Zodiac delay. Safe documents a 28-day default and alternatives. [Safe guide][safe] | A veto window also works for a private friend quorum. Candide and Safe publish separate product settings. |
| ZK Email ERC-7579 recovery | DKIM-authenticated email commands drive weighted guardian votes. Installation exposes guardian proxy addresses and weights and allowlists an initial validator and selector. [Setup][zk-install] · [Email authentication][zk-mail] · [Voting][zk-vote] · [Execution][zk-action] | Reuse the restricted executor pattern. Authenticate wallet consent without a mail-provider trust dependency. |
| ERC-7093 | Separates guardian identity from policy evaluation and exposes account configuration and guardian queries. [Interfaces][r7093-src] | Reuse separate identity checks and timelocks. Omit public roster queries. |
| Vault12 | Distributed encrypted asset recovery. Its external utility combines guardian shares and an owner-supplied vault decryption key to recover original bytes. [Technology][vault] · [Utility][vault-code] | Preserve the social recovery experience. The account changes authority without reassembling an old private key. |
| Guardian Keyper | Selected devices hold encrypted Shamir shares of a secret. A quorum reconstructs that secret. [Project][keyper] · [Split/combine implementation][keyper-code] | Use individual private invitations. Friends need only their existing signing credentials, with no shards to keep. |

### Optional request transport over Logos Messaging

Logos Messaging, formerly Waku, can carry invitations and replies. For example, use a common content topic `/secret-recovery/1/invite/proto`. Encrypt and authenticate one payload per friend with a previously established contact key or one-to-one encrypted chat. Inside it put the typed request, module and chain, admission deadline, and a fresh private reply route. Send the signature privately to the requester. A wallet address or ENS name alone cannot supply an authenticated encryption endpoint. The message needs no roster, witness, or guardian weight. [Naming announcement][logos-name] · [Logos Messaging][logos] · [Encryption model][logos-faq]

Where enabled, RLN limits publication under a membership credential. It does not authenticate a recovery or limit offline password guesses. Store can help an offline guardian catch up during a provider's retention period. Delivery and long-term retention are best-effort. Retry privately or use another contact channel before the signature deadline. A common topic hides recipient-specific routing labels, but service peers and observers can still correlate topic interests, PeerIDs, times, sizes and replies. Pad or stagger messages where practical. The encrypted kit needs its own durable storage. [RLN and Store][logos-protocols] · [Topic privacy][logos-topics] · [Store handler][logos-store]

## Backwards Compatibility

- **ERC-2429.** The closed PR never merged. Its commitment, password hash chain, signature message, ENS lookup timing and arbitrary-call execution differ. A current owner can enroll a fresh policy in the new module, check its backup, and retire the old recovery authority using the account's authenticated controls. An ERC-2429 root or approval alone cannot migrate an account after key loss. [PR and disposition][old-pr] · [Original setup][old-setup] · [Original execution][old-exec] · [Prototype ENS path][status-ens]
- **ERC-7093.** A wallet can present a common start/cancel/execute experience. This profile does not implement the ERC-7093 ABI or an address membership oracle. An adapter serving real guardian arrays would disclose the protected policy. [ERC-7093][erc7093] · [Account interfaces][r7093-src]
- **ERC-7579 and ERC-4337.** The executor uses a compatible, preinstalled account hook. ERC-7579 defines module installation and execution but supplies no universal owner setter. A wallet with another recovery module, validator format, or multiple signing principals needs an explicit account-side integration and a policy for retiring overlapping recovery powers. A relayer can pay for a direct call or submit it in the execution phase of its own authorized ERC-4337 UserOperation, optionally sponsored by a paymaster. The lost account need not validate a UserOperation to start recovery. Its EntryPoint nonce is independent. ERC-4337 is a host dependency via ERC-7579. The recovery message and ABI have no UserOperation fields. [ERC-7579][erc7579] · [ERC-4337][erc4337] · [ZK Email integration example][zk-action]
- **EIP-7702.** A delegated EOA can enroll while its key is available if its delegate implements the required host interfaces, authenticates initialization, and stores authority in that EOA's context. Use the EOA address as the account. Recovery changes the delegate-managed owner. The original EOA key retains power to originate transactions, replace the delegate or clear delegation. Past key loss cannot authorize initial delegation. An application cannot use this module to revoke a stolen protocol-level EOA key. [Delegation and initialization][eip7702]
- **Multiple chains.** Each chain needs a separate installation, salt, kit, commitment, approvals and completed recovery. Equal account or module addresses on two distinct chain IDs do not make their requests interchangeable. Forks maintaining the same chain ID and identical state can replay pre-fork approvals. A chain-ID change also changes scope and can require an owner-authorized re-enrollment. This profile provides no bridge or automatic synchronization.

## Test Cases

The public fixture uses chain 1, epoch 7, nonce 2, three guardians, and threshold 8. Slots 17 and 3 approve, in address order, with weights 3 and 5. Slot 60 has weight 2 and abstains. The test password includes leading and trailing spaces and a combining accent. Production secrets and blinds need independent generation. Full inputs, siblings, both policies and ten public input limbs are provided in the [test vector](./reference/vectors.json).

| Output | Expected hexadecimal bytes |
| --- | --- |
| Argon2id output `M` | `db9d5ccd871f255112c7da95ef746714a5125686b1ee9c0af00dedf94a788d3c` |
| Current tree root | `285aec09249557faee961640fa547721333a4da432f80090058933bed778ec4e` |
| Commitment `C` | `71dfc97aed5fa923ab3e1a8cb3b97961fa4508c59632516f2793a4eb87bf4490` |
| Recovery digest `D` | `347c82469d980e4d2a248446bdd727d1778a2893844a6ff0b27b1d3bbcc0082d` |
| Signer digest `S` | `cab11e826e1ebe9d33abc6f3b15ccd0f615d7b85710bc6a7e802746a9d9e5eff` |
| Request-bound tag `T` | `cd5fb2fef8423f4ac20d9939748f52dc6b882dd0240d3d17c47771a7c6f70587` |

Additional conformance cases for a module and verifier implementation follow. These are expected outcomes, separate from the executed client vectors.

| Input or transition | Expected result |
| --- | --- |
| Active weights 3 and 5 against threshold 8, valid openings, signatures and proof | Schedule exactly once, advance nonce 2 to 3. |
| Same signer twice, including across kinds, reversed order, unknown kind, or combined weight 7 | Reject, with the account still idle and nonce 2. |
| Substitute a path, weight, digest limb, wrong sibling side, out-of-range limb or different public signer list | Reject proof. No state change. |
| Change new owner, successor salt/commitment, deadline, chain, module, account, epoch or nonce in a signed request | Original approvals and proof cannot admit changed request. |
| ECDSA with high s, zero signer, or ERC-1271 revert, empty return or wrong magic | Reject admission. |
| Contract guardian approves at scheduling and revokes during delay | Stored request remains executable. An owner veto supersedes it. |
| Schedule at `validUntil`, finalize at `executeAfter - 1`, then at `executeAfter` | Admission succeeds at the boundary. First finalize reverts. Second succeeds if all host checks pass. |
| Cancel with zero policy after scheduling, then replay the old proof | Cancel disables recovery immediately. Replay fails. A new installation or replacement uses a higher epoch. |
| Finalize at `executeUntil` or expire at `executeUntil + 1` | Finalization is permitted at the first boundary. After expiry, retry requires a new nonce and fresh signatures. |
| Owner hook reverts or succeeds without changing the owner | Entire finalization reverts. Old policy and pending request persist for retry. |
| Two relayers race or old approval survives uninstall/reinstall | At most one copy schedules. Reinstallation cannot revive a previous epoch or pending request. |

## Reference Implementation

The [Python generator](./reference/vectors.py) constructs both policies and checks membership paths, threshold equality, underweight subsets, ordering, forged openings and request/domain changes. The [kit example](./reference/kit.py) serializes, encrypts and restores the directory, then rejects tampering, context changes, inconsistent policies and malformed records. With Python 3, libargon2 and PyCryptodomex installed, run these commands from the draft directory:

```sh
python3 -B reference/vectors.py | diff - reference/vectors.json
python3 -B reference/kit.py
```

Both commands passed. An independent Node.js Argon2id and ethers EIP-712 calculation matched the policy commitments, typed digest, paths, tags and public limbs. A second ChaCha20-Poly1305 implementation authenticated the kit envelope. The [Solidity interfaces](./reference/ISecretMultisigRecovery.sol) compiled with solc 0.8.30 (`73712a01`) without diagnostics. The sketch contains no executable account module, proving circuit, generated proving keys or verifier. Signature checks, lifecycle transitions, end-to-end EVM execution, proving latency and total recovery gas have not been tested. The circuit relation and state-machine cases above specify what those implementations need to verify.

## Security Considerations

**Who can authorize a change.** A password by itself can open a stolen kit and expose the social graph. A colluding quorum alone still lacks the key and private openings under honest enrollment. An adversary with both factors can schedule a takeover. Distinct addresses can share people, devices or service providers. A single key can control several enrolled smart wallets. Two wallets may even accept the same signature over the common digest. Prefer guardians with independent failure modes and contract wallets whose signature policy binds consent to that wallet. Check whether one highly weighted friend or one shared custodian can meet the threshold alone. [ERC-1271 validation semantics][erc1271]

**Password guesses and copied witnesses.** Salts prevent reuse of KDF work across independent enrollments. KDF memory cost raises the price of each guess, while a copied kit still supports unmetered offline guessing. A random hidden root only protects an observer lacking its opening. A copied unlocked kit, browser memory, proof witness, or compromised client can expose the factors needed to make requests. Separate proof and backup derivations limit direct key reuse. Human identity checks by friends remain essential. Online throttles and transport spam controls do not apply to stolen ciphertext. [Argon2id security considerations][argon-sec]

**Request phishing and social engineering.** Anyone can send a plausible invitation. The password proof is checked on chain after signatures have been collected. Receiving a correctly formatted request provides no evidence of the sender's identity or knowledge of the password. A guardian should contact the person using independently known details and compare the account, chain, new owner and request digest over that channel. A link in the invitation cannot establish its own authenticity. Show readable authorization fields and the module identity, with no seed phrase, login password or blind-signing prompt. A passkey origin check authenticates a site, while the person still needs to understand the requested new owner. An ENS label is a convenience for enrollment. The pinned address determines which wallet has weight. [WebAuthn][webauthn] · [ENS][erc137]

**Privacy over time.** A storage observer sees enrollment timestamps, salts, policy changes, requests, outcomes and the replacement owner. Calldata and pending transactions expose all participating addresses and signature encodings, including data a contract wallet or authenticator chooses to include. Reverted and cancelled transactions can remain public. Friends can later inspect the batch and learn who else approved, although each initial invitation contained no roster. Reused addresses link rounds, and the union of several signing subsets may identify the whole group. Rotation and new blinds do not erase prior disclosures. Contact hints, sizes and routing metadata can also identify friends. Private forwarding and padding limit some observations. Neither mechanism guarantees anonymity. [Logos topic privacy][logos-topics]

**Delay, front-running and denial of service.** Install independent monitoring if the veto is meant to protect an unattended account. A lost key cannot cancel. A copied valid transaction can start the clock earlier than its relay operator intended, but cannot redirect the signed recovery or collect a protocol reward. Concurrent successful attempts compete for the same nonce. Once an owner and a finalizer can both act, the first transaction included wins. Chain timestamps, censorship, reorganizations and fee spikes can shorten the practical veto or execution window. Invalid calls cost the sender gas and leave the account operational. Relayers should simulate proof and contract-guardian calls, bound untrusted data processing and returndata copying, and budget for legitimate ERC-1271 execution. A valid but abandoned request expires. A message flood may still exhaust a person's attention. [EIP-712 replay and front-running][eip712] · [ERC-1271 gas considerations][erc1271]

**Compromised authority and mutable guardians.** A stolen live owner key can move assets, uninstall recovery, change the configuration, or cancel every genuine request. Recovery offers no exclusive remedy against that adversary. A contract guardian can change its ownership or implementation before a request is admitted. Once admitted, its later revocation has no automatic effect. The delay and account veto are the available response. Other installed account modules, session keys, outstanding token allowances and independent owner powers may survive rotation. A delegated EOA's original key remains especially powerful. An account integration should document and review these residual authorities. [ERC-1271][erc1271] · [EIP-7702][eip7702]

**Liveness and recovery mistakes.** Loss of the password, backup locator, usable kit, proving artifacts, sufficiently weighted friends, transport, or relayer funding can prevent recovery. Changing a guardian's ENS record does not repair a lost signing key. Periodically test a kit restore without disclosing real credentials, replace unavailable guardians while an owner can still act, and keep a separate route to reach them. A signed but unopenable successor policy could strand the next recovery. A wrong new owner could take control permanently. The requester should test the new credential and restore the next kit before solicitation. Friends or service peers should never need the kit to help.

**Proof-system integrity and long-term assumptions.** A verifier accepting a false statement could let arbitrary signing addresses satisfy a nonexistent quorum. Sound constraints, canonical field and proof parsing, verification-key integrity, setup trust and immutable deployed semantics are account-critical. A verifier code hash alone cannot pin an upgradeable implementation or mutable external key registry. The ERC-7579 executor can exercise broad host power if its own code is compromised. Audit both ends of the fixed self-call and the readback. Curve signatures and pairing-based proofs rely on classical hardness assumptions. A sufficiently capable quantum computer running Shor's algorithm threatens these primitives. Grover's algorithm also changes idealized search bounds. A migration would need an authenticated path to replace both the signing and proving systems while the old authorities still hold. [Groth16][groth] · [PLONK][plonk] · [Shor][shor] · [Grover][grover]

## References

Immutable GitHub links identify the repository, commit, file and cited line range. The [research notes](./notes/research.md) record source comparisons and the decisions adopted from each.

- **Origins.** [Status Idea 152][idea], [ERC-2429 PR and discussion][old-pr], [final PR diff][old-diff], [original enrollment][old-setup], [execution disclosure][old-exec], [Status prototype][status-code], [Magicians thread][forum], [A/B/C discussion][abc].
- **Account and signature standards.** [EIP-1][eip1], [EIP-712][eip712], [ERC-1271][erc1271], [ERC-4337][erc4337], [ERC-6492][erc6492], [ERC-7093][erc7093], [ERC-7579][erc7579], [EIP-7702][eip7702], [EIP-2][eip2].
- **Other recovery systems.** [Soul Wallet][soul-start], [Candide][cand-days], [Safe RecoveryHub][safe], [ZK Email][zk-install], [Vault12][vault-code], [Guardian Keyper][keyper-code].
- **Password, backup and proof primitives.** [RFC 2119][r2119], [RFC 8174][r8174], [RFC 9106][argon], [RFC 7914][scrypt], [RFC 8439][aead], [RFC 8259][json], [Unicode normalization][nfc], [SHA-256][sha], [Groth16][groth], [PLONK][plonk], [Noir][noir], [Barretenberg ZK flavor][ultrazk], [EIP-1108][gas].
- **Guardian identifiers and passkeys.** [ENSIP-1][ens1], [ERC-137][erc137], [ENSIP-9][ens9], [ENSIP-10][ens10], [ENSIP-11][ens11], [ENSIP-15][ens15], [WebAuthn][webauthn], [RIP-7212][rip7212], [EIP-7951][eip7951].
- **Message delivery and long-term security.** [Logos Messaging][logos], [RLN and Store][logos-protocols], [metadata privacy][logos-topics], [Shor][shor], [Grover][grover].

[idea]: https://github.com/status-im/ideas/blob/b0685dbc76abb1405398972c7add8e9e9a9596ea/ideas/152-friends-recovery.md#L21-L57
[old-pr]: https://github.com/ethereum/EIPs/pull/2429
[old-diff]: https://github.com/ethereum/EIPs/pull/2429.diff
[old-setup]: https://github.com/status-im/EIPs/blob/357cb8d0ad3e27ba2278908fda791e1fea50e93d/EIPS/eip-2429.md#L45-L69
[old-exec]: https://github.com/status-im/EIPs/blob/357cb8d0ad3e27ba2278908fda791e1fea50e93d/EIPS/eip-2429.md#L569-L600
[status-code]: https://github.com/status-im/account-contracts/blob/5fe8d7679e54349699469d055e3d96e4b220e50e/contracts/account/MultisigRecovery.sol#L157-L200
[status-ens]: https://github.com/status-im/account-contracts/blob/5fe8d7679e54349699469d055e3d96e4b220e50e/contracts/account/MultisigRecovery.sol#L208-L246
[forum]: https://ethereum-magicians.org/t/social-recovery-using-address-book-merkle-proofs/3790
[v-branch]: https://github.com/ethereum/EIPs/pull/2429#issuecomment-573381280
[v-list]: https://github.com/ethereum/EIPs/pull/2429#issuecomment-576070856
[abc]: https://hackmd.io/@luozhu/AA
[eip1]: https://eips.ethereum.org/EIPS/eip-1
[eip712]: https://eips.ethereum.org/EIPS/eip-712
[erc1271]: https://eips.ethereum.org/EIPS/eip-1271
[erc4337]: https://eips.ethereum.org/EIPS/eip-4337
[erc6492]: https://eips.ethereum.org/EIPS/eip-6492
[erc7093]: https://eips.ethereum.org/EIPS/eip-7093
[r7093-src]: https://github.com/ethereum/ERCs/blob/fa0050dea131907d7c538bb5dd715773c5b3e311/ERCS/erc-7093.md#L228-L267
[erc7579]: https://eips.ethereum.org/EIPS/eip-7579
[modes]: https://github.com/ethereum/ERCs/blob/fa0050dea131907d7c538bb5dd715773c5b3e311/ERCS/erc-7579.md#L107-L126
[eip7702]: https://eips.ethereum.org/EIPS/eip-7702
[eip2]: https://eips.ethereum.org/EIPS/eip-2
[soul-reg]: https://github.com/Elytro-eth/soul-wallet-contract/blob/fc7cc084563ad1bda870df841b77caa9ee3a3661/contracts/modules/socialRecovery/SocialRecoveryModule.sol#L36-L42
[soul-start]: https://github.com/Elytro-eth/soul-wallet-contract/blob/fc7cc084563ad1bda870df841b77caa9ee3a3661/contracts/modules/socialRecovery/base/BaseSocialRecovery.sol#L174-L188
[soul-list]: https://github.com/Elytro-eth/soul-wallet-contract/blob/fc7cc084563ad1bda870df841b77caa9ee3a3661/contracts/modules/socialRecovery/base/BaseSocialRecovery.sol#L436-L439
[cand-roster]: https://github.com/candidelabs/candide-contracts/blob/0420952321b324fda4db902189d946af19457915/contracts/modules/social_recovery/storage/GuardianStorage.sol#L153-L177
[cand-sign]: https://github.com/candidelabs/candide-contracts/blob/0420952321b324fda4db902189d946af19457915/contracts/modules/social_recovery/SocialRecoveryModule.sol#L195-L235
[cand-days]: https://docs.candide.dev/wallet/recovery/ux-api/#recovery-modules
[safe]: https://help.safe.global/articles/9622260218-account-recovery-with-saferecoveryhub
[zk-install]: https://github.com/zkemail/email-recovery/blob/19c3b733d7005a76a17461eb18b4b91976b77f78/src/modules/UniversalEmailRecoveryModule.sol#L133-L151
[zk-mail]: https://github.com/zkemail/email-recovery/blob/19c3b733d7005a76a17461eb18b4b91976b77f78/src/EmailAccountRecovery.sol#L263-L299
[zk-vote]: https://github.com/zkemail/email-recovery/blob/19c3b733d7005a76a17461eb18b4b91976b77f78/src/EmailRecoveryManager.sol#L467-L481
[zk-action]: https://github.com/zkemail/email-recovery/blob/19c3b733d7005a76a17461eb18b4b91976b77f78/src/modules/UniversalEmailRecoveryModule.sol#L283-L308
[vault]: https://vault12.com/technology/
[vault-code]: https://github.com/vault12/recovery-utility/blob/142c49893568c1423633b55393c96dec7fc0dc8a/index.ts#L185-L207
[keyper]: https://github.com/GuardianLabs/guardian-keyper/blob/ea6a9a38155f142a453961db3e368d4b6d7375a6/README.md#L62-L86
[keyper-code]: https://github.com/GuardianLabs/guardian-keyper/blob/ea6a9a38155f142a453961db3e368d4b6d7375a6/lib/feature/vault/domain/use_case/vault_sss_mixin.dart#L2-L27
[r2119]: https://www.rfc-editor.org/rfc/rfc2119
[r8174]: https://www.rfc-editor.org/rfc/rfc8174
[argon]: https://www.rfc-editor.org/rfc/rfc9106.html#section-4
[argon-sec]: https://www.rfc-editor.org/rfc/rfc9106.html#section-7.4
[scrypt]: https://www.rfc-editor.org/rfc/rfc7914.html#section-6
[aead]: https://www.rfc-editor.org/rfc/rfc8439.html#section-2.8
[json]: https://www.rfc-editor.org/rfc/rfc8259.html#section-4
[nfc]: https://www.unicode.org/reports/tr15/
[sha]: https://csrc.nist.gov/pubs/fips/180-4/upd1/final
[ens1]: https://docs.ens.domains/ensip/1/
[erc137]: https://eips.ethereum.org/EIPS/eip-137
[ens9]: https://docs.ens.domains/ensip/9/
[ens10]: https://docs.ens.domains/ensip/10/
[ens11]: https://docs.ens.domains/ensip/11/
[ens15]: https://docs.ens.domains/ensip/15/
[webauthn]: https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion
[rip7212]: https://github.com/ethereum/RIPs/blob/ef0bb21cf754386cf0f0d6e578f35ef58ebb72a6/RIPS/rip-7212.md#L93-L110
[eip7951]: https://eips.ethereum.org/EIPS/eip-7951
[groth]: https://discovery.ucl.ac.uk/id/eprint/1501201/1/Groth_SNARK9.pdf
[plonk]: https://eprint.iacr.org/2019/953.pdf
[ultra]: https://github.com/AztecProtocol/aztec-packages/blob/10ed5e21d8871df437975aa34424c6ca71a7ec2c/barretenberg/cpp/src/barretenberg/flavor/ultra_flavor.hpp#L23-L44
[ultrazk]: https://github.com/AztecProtocol/aztec-packages/blob/10ed5e21d8871df437975aa34424c6ca71a7ec2c/barretenberg/cpp/src/barretenberg/flavor/ultra_keccak_zk_flavor.hpp#L10-L16
[gas]: https://eips.ethereum.org/EIPS/eip-1108#specification
[noir]: https://noir-lang.org/docs/guides/building_a_web_app
[logos-name]: https://blog.waku.org/logos-messaging-monthly-update-november-2025/
[logos]: https://docs.logos.co/messaging
[logos-faq]: https://github.com/logos-co/logos-docs/blob/cb0296551f32cf606ae0aebc70fcf5acb8024a8b/docs/messaging/get-started/faq-logos-messaging.md#L21-L33
[logos-protocols]: https://github.com/logos-co/logos-docs/blob/cb0296551f32cf606ae0aebc70fcf5acb8024a8b/docs/messaging/concepts/understand-logos-delivery-protocols.md#L33-L58
[logos-topics]: https://github.com/logos-co/logos-docs/blob/cb0296551f32cf606ae0aebc70fcf5acb8024a8b/docs/messaging/concepts/about-content-topics.md#L53-L69
[logos-store]: https://github.com/logos-messaging/logos-delivery/blob/e89d7860ed10d9f0635171e25aad4b4360096fe1/logos_delivery/waku/waku_store/protocol.nim#L39-L85
[shor]: https://arxiv.org/abs/quant-ph/9508027
[grover]: https://arxiv.org/abs/quant-ph/9605043

## Copyright

Copyright and related rights waived via [CC0](../LICENSE.md).

<!-- Open questions:
1. Which audited proof suite and setup should define a mandatory cross-wallet deployment, and what proving-key size, peak RAM and latency are acceptable on a replacement phone?
2. Would measured savings justify a field-native hash or a different 64-slot / 16-approval limit before freezing the wire format?
3. Is a separate signature-hiding enrollment profile worth restricting eligible guardian credentials? Which wallet teams could implement it?
4. Which account integrations can reliably revoke all advertised owner privileges, provide the readback, and support the proposed veto and execution windows?
5. Should a later kit profile support an independently held second factor or a rate-limited unlock service, given the recoverability and privacy costs?
-->
