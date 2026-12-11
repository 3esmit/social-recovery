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

An account holder who loses their signing key can open an encrypted address book with a password, ask selected friends to approve a new owner, and relay their signatures together. A zero-knowledge proof links the password-derived key and the signing friends to a weighted policy registered before the loss. The chain learns which addresses approved when the request is submitted. The protocol keeps unselected guardian identities, individual weights, the threshold and tree openings out of calldata. An ERC-7579 executor delays first enrollment, policy replacements and scheduled recoveries. The current owner can cancel during the delay. A finalized recovery replaces the owner and policy atomically.

## Motivation

Remembering a password and contacting people who recognize you is a practical way to regain access to your own account. Here, each friend answers one question: “Should this account give control to this new address?” They need neither a list of the other friends nor ETH to submit their answer. The old signing key can remain lost. The account holder initiates recovery. There is no beneficiary, inactivity trigger or inheritance transfer.

Status Idea 152 described a semi-private secret, a large address book with few approvals needed, and signing without paying gas. The closed ERC-2429 draft combined a user secret with weighted friends. This proposal preserves that intent and confines the recovery authority to changing the account owner. A friend can remain unaware of enrollment until contacted. Receiving an invitation already gives that friend reason to infer their role. [Idea 152][idea] · [ERC-2429 proposal][old-setup] · [PR history][old-pr]

## Specification

The key words “MUST”, “MUST NOT”, “REQUIRED”, “SHALL”, “SHALL NOT”, “SHOULD”, “SHOULD NOT”, “RECOMMENDED”, “NOT RECOMMENDED”, “MAY”, and “OPTIONAL” in this section are to be interpreted as described in BCP 14 when, and only when, they appear in all capitals. [RFC 2119][r2119] · [RFC 8174][r8174]

### Participants and profile

The **account** is the smart account being recovered. Its **owner** is the authority managed by the account's recovery hook. A **guardian** is an enrolled Ethereum address with a positive integer weight. A **requester** has recovered the private policy and controls the proposed new owner. A **relayer** supplies gas. These roles need no shared operator. Guardians sign offchain. Any address MAY schedule, expire, or finalize a recovery.

The REQUIRED profile accepts Ethereum secp256k1 signatures and deployed ERC-1271 wallets. Enrollment publishes a commitment and salt. It MUST NOT publish the roster. Guardians sign individually offchain. The module MUST admit approvals only as one batch at scheduling and MUST NOT emit a per-guardian approval event. It MUST NOT require public disclosure of unselected members, tree openings, individual weights, threshold, password or password-derived keys. Each submitted signature and signer address is public. The requester MAY choose any relayer.

Each deployment MUST have an immutable module, proof verifier, verification key, account action and delay, with no administrator able to change their meaning. A wallet MUST select a trusted deployment before loss, confirm installation as an ERC-7579 executor, and authenticate the account's recovery hook. Anyone choosing a different verifier suite deploys a different module with its own EIP-712 domain. [ERC-7579][erc7579]

### Bytes, keys and enrollment

`H` is SHA-256. `||` concatenates bytes without padding or implicit lengths. `U8`, `U16`, `U32`, `U64` and `U256` encode unsigned integers in exactly 1, 2, 4, 8 and 32 big-endian bytes. Addresses are 20 raw bytes. Hashes, blinds and derived keys are 32 bytes. Salts are 16 bytes. All arithmetic affecting state, constraints or decoding MUST reject out-of-range values and MUST NOT wrap. Clients MUST validate field widths before any ABI padding.

For each new policy, including on another chain, the enrolling client MUST generate an independent, nonzero salt and independent uniformly random blinds for all occupied leaves using a cryptographic random source. The first policy targets epoch 1. A proposed policy or signed recovery successor targets the last effective epoch plus one. Only activation or successful finalization makes that epoch effective. Derive the password material outside the circuit:

```text
P     = UTF8(NFC(password))
M     = Argon2id(P, salt, version=0x13, m=65536 KiB, t=3, p=4, outlen=32)
scope = H(0x00 || U256(chainId) || account || module || U64(epoch) || salt)
K     = H(0x08 || M)
B     = H(0x07 || M || scope)
```

The last three lines are the policy scope, witness key and backup key entries in the [hash-domain table](#hash-domains).

The input password MUST be nonempty Unicode scalar text. Preserve case, spaces and punctuation, apply NFC, encode as UTF-8 with no BOM, reject ill-formed input, and supply no Argon2 secret or associated data. Clients MUST use this profile without a cheaper fallback. `K` is the secret witness key and `B` the backup key. A client SHOULD erase intermediate keys after use and SHOULD ask for a fresh passphrase after suspected disclosure. No onchain function accepts the password. [Unicode normalization][nfc] · [Argon2id][argon]

A policy occupies a binary tree with 64 indexed slots. Assign each of 1–64 guardians to a different slot. Each guardian has a kind (0 for an Ethereum signing key, 1 for an ERC-1271 wallet), a nonzero address, a weight in 1–65535, and a blind. The enrolling client MUST reject duplicate slots and addresses, including across kinds. The `uint32` threshold MUST be in `[1, sum(largest min(16, guardianCount) weights)]`. This makes the policy reachable within the 16-approval limit. Enrollment checks the full policy. A recovery proof checks only the submitted quorum.

#### Hash domains

Clients, circuits and modules MUST use `H(tag || fields)` exactly as specified below wherever they compute a listed value. Each tag is one byte and identifies one construction. Lengths count the tag. In the signer list, `n` is the exact number of real entries, in the order specified under guardian consent.

| Tag | Output | Fields after the tag, in order | Bytes |
| --- | --- | --- | ---: |
| `0x00` | Policy scope | `U256(chainId) ‖ account ‖ module ‖ U64(epoch) ‖ salt` | 97 |
| `0x01` | Occupied leaf | `U8(kind) ‖ address ‖ U16(weight) ‖ blind` | 56 |
| `0x02` | Empty leaf | Empty string of bytes | 1 |
| `0x03` | Parent | `left ‖ right` | 65 |
| `0x04` | Policy commitment `C` | `scope ‖ K ‖ root ‖ U32(threshold)` | 101 |
| `0x05` | Signer digest `S` | `U8(n)` then exactly `n` copies of `U8(kind) ‖ signer` | 2 + 21 × n |
| `0x06` | Request tag `T` | `scope ‖ K ‖ root ‖ D ‖ S` | 161 |
| `0x07` | Backup key `B` | `M ‖ scope` | 65 |
| `0x08` | Witness key `K` | `M` | 33 |

Here `‖` has the same meaning as `||`. Fixed widths and the one counted list give each tag a single parse. In particular, a parent MUST use `0x03`, including when either child is empty. Stage 1 used the same 64-byte preimage shape for leaves and parents and relied on the separately checked approval to disambiguate them. Here the circuit distinguishes those roles at the hash itself. EIP-712 uses Keccak-256 and its own framing. The kit's occupancy byte and AEAD authentication tag are serialization fields. [Stage 1 security considerations](../erc2429-implementation.md#security-considerations)

Build exactly six levels of parents by pairing positions (0,1), (2,3), and so on in each level. Preserve left/right order. At depth `j = 0..5` from the leaf, bit `(slot >> j) & 1` is 0 for a left child and 1 for a right child. Onchain policy data consists of `(C, salt)`. A zero commitment denotes an inactive or absent policy.

A guardian MAY be selected by ENS name. At enrollment the client MUST normalize the name, resolve it on the intended chain, and display the chain, nonzero 20-byte address and signing kind for the owner's confirmation. A missing or ambiguous chain record MUST fail unless the owner independently supplies and confirms the literal address. The leaf commits to the confirmed kind and address. Keep the name and lookup context as private contact data. [ERC-137][erc137] · [ENS normalization][ens15] · [Wildcard resolution][ens10] · [Chain-specific records][ens11]

Before soliciting signatures the requester MUST check the restored kit against the active account, chain, module, epoch and commitment. The requester MUST use the pinned kind and address for each invitation and verify each reply against them. Guardian software MUST check the selected signing wallet and kind against the invitation and the request's chain, module and account before signing. A fresh lookup MAY warn about a changed contact record. Signing, scheduling and finalization MUST NOT use a fresh resolution as authority. ERC-2429 resolved names at approval time, so a changed or compromised resolver could redirect later approvals. Following a new address here requires confirming it and enrolling it in a new policy. [Stage 1 ENS findings](../erc2429-implementation.md#security-considerations)

### Portable recovery kit

A conforming enrollment client MUST offer an export and a tested means to find it after losing the account key and original device. A conforming recovery client MUST accept the following kit. Storage and discovery are chosen by the user, for example an encrypted file in an independently accessible backup. The account, module, chain, kit locator, and an authenticated content address for the deployment's prover manifest MUST be recoverable independently of the lost key and the original wallet provider. The current salt, epoch and commitment are readable from the module. Clients SHOULD back up contact routes that are usable from a replacement device.

```text
file      = ASCII("SMR1") || nonce12 || ciphertext || tag16
AAD       = ASCII("SMR1") || scope || C
plaintext = U32(threshold) || slot[0] || ... || slot[63] || U32(L) || hints[L] || pad
```

Use RFC 8439 IETF ChaCha20-Poly1305 with key `B`, a 12-byte nonce unique under that key, this exact AAD, and a 16-byte authentication tag. An exporter can seal once per policy key and copy the resulting file for additional backups. If it re-encrypts under the same key, it MUST ensure nonce uniqueness across all writers, including after a restore. Both `scope` and `C` in the AAD MUST be exactly 32 bytes. Each empty slot is 56 zero bytes. An occupied slot is `0x01 || U8(kind) || address || U16(weight) || blind`. The fixed plaintext prefix through `U32(L)` is 3,592 bytes. `L` counts UTF-8 bytes. For nonempty hints the JSON object MUST have unique keys equal to canonical decimal indices of occupied slots (no leading zeros) and Unicode scalar strings as values. Exporters and importers MUST reject unpaired surrogates, including escaped ones. Empty hints use `L = 0`. Importers MUST reject truncated records, lengths beyond the authenticated plaintext and nonzero padding. An exporter SHOULD pad kits to a common size when their lengths would distinguish contact directories. [AEAD construction][aead]

The importer MUST authenticate the entire ciphertext before using its contents, check all enrollment constraints, rebuild the tree and recompute `C`. For recovery the requester MUST compare with the **active** commitment, salt and effective epoch read from the installed module. A pending policy or a stale kit MUST NOT be used to solicit signatures. Separately, the requester MUST prepare, back up and test-restore the successor kit against its **proposed** commitment, salt and target epoch before soliciting approvals. This local check is possible before the successor activates. Enrollment and recovery MUST NOT send the plaintext roster or proof witness to guardians or relayers. A party that receives an encrypted kit can test password guesses offline.

### Guardian consent and request identifier

Guardians sign the following EIP-712 types, including the field order, case and widths shown. The domain values are name `Secret Multisig Recovery`, version `1`, current EVM chain ID, and the module address as verifying contract. The primary type is `Recovery`. [EIP-712][eip712]

```text
EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
Recovery(address account,uint64 epoch,uint64 nonce,address newOwner,bytes32 nextCommitment,bytes16 nextSalt,uint48 validUntil)
D = keccak256(0x1901 || domainSeparator || hashStruct(Recovery))
```

Use EIP-712's 32-byte field encoding inside each struct hash. `bytes16` is right-padded. Addresses and in-range integers are left-padded. The request identifier is `D`. Each effective epoch MUST identify exactly one active commitment for that account, chain and module. The signed epoch selects that commitment indirectly. The proof opens its root directly. The nonce selects the next admission within the epoch. At admission, the module MUST compare both fields with active state and require `block.timestamp <= validUntil`. This inclusive uint48 deadline limits **scheduling** only. The signed successor targets the same account, chain and module at `epoch + 1`.

A proposal alone MUST NOT retire old signatures. Once a replacement **activates**, even without recovery execution, the module MUST advance the epoch and reject every earlier epoch, including if the numeric nonce matches again. Stage 1 needed a fresh partial reveal to invalidate consent when only the root changed. Before admission, the account can retire all outstanding signatures immediately using `invalidateApprovals()`. The baseline gives guardians no onchain withdrawal method. A guardian can withhold a signature or ask a recipient to discard it, but a delivered copy can still be submitted until it expires or its epoch/nonce is retired. A public per-guardian revocation registry would also disclose guardian activity. A contract wallet may change its own validation result before admission. After scheduling, only the lifecycle rules for the queued request apply.

Before solicitation the requester MUST confirm control of the new owner and verify the successor kit. Before signing, clients MUST check the host installation, active policy and epoch, next nonce, unexpired deadline and absence of a queued recovery for the intended account, chain and module. Each invitation identifies the recipient's own signer address and kind, the common typed request and domain, and a private reply route. Guardian software SHOULD display the chain, account, module, new owner, successor commitment, deadline and delay and prompt for independent identity and destination verification. Additional friends may sign the same request independently. [Stage 1 approval lifetime](../erc2429-implementation.md#security-considerations)

A submitted array has 1–16 approvals in strictly increasing numerical order by signer address regardless of kind. The module MUST reject zero addresses, duplicate addresses, unordered entries and unknown kinds. Compute:

```text
S = H(0x05 || U8(number of approvals) || (U8(kind) || signer)[0] || ... || (U8(kind) || signer)[last])
T = H(0x06 || scope || K || root || D || S)
```

For each entry the module MUST verify the signature over exactly `D` before admission using the single signing kind committed in its leaf. A failed approval MUST abort scheduling without trying another kind.

- **Kind 0.** The module MUST accept only a 65-byte `r || s || v` with 32-byte big-endian scalars, `1 <= r < n`, `1 <= s <= floor(n/2)` and a final byte 27 or 28, where `n` is the secp256k1 group order. It MUST reject EIP-2098 compact signatures. The recovered address MUST be nonzero and equal the submitted signer. This kind authorizes the signing key even when the address has delegated code. [EIP-2][eip2]
- **Kind 1.** The module MUST require deployed code and issue a `STATICCALL` to the signer using the current `isValidSignature(bytes32,bytes)` ABI with arguments `(D, signature)`. Schedule-time EVM state determines validity. On success the return size MUST be exactly 32 bytes, containing `0x1626ba7e` followed by 28 zero bytes. The caller MUST copy at most one word of returndata, even on failure. A revert, failed call, short or long return, wrong magic or nonzero padding MUST cause the module to revert with `InvalidApproval()`, without bubbling wallet revert data. If the caller itself exhausts gas the transaction reverts. The module MUST NOT try the legacy `isValidSignature(bytes,bytes)` selector and magic `0x20c13b0b`, switch to ECDSA, or execute ERC-6492 preparation calls. Stage 1 accepted legacy wallets and fallback signatures. One ABI and one signing kind per leaf make the authority a guardian grants here explicit. A counterfactual wallet can deploy first and return a native signature. [ERC-1271][erc1271] · [ERC-6492][erc6492] · [Stage 1 signature handling](../erc2429-implementation.md#configuration-and-approvals)
- **Passkeys.** A deployed kind-1 wallet MAY validate a WebAuthn assertion. A client using this option MUST use the 32 raw bytes of `D` as the challenge. Its wallet verifier MUST check the registered credential/key, `webauthn.get`, the base64url challenge, allowed origin, RP ID hash, user presence and user verification, enforce its cross-origin policy, and verify the signature over `authenticatorData || SHA256(original clientDataJSON bytes)`. For ES256, P-256 verification is one step in this check. Clients MUST confirm support on the actual chain and reject missing or malformed precompile results. [WebAuthn assertion verification][webauthn] · [RIP-7212][rip7212] · [EIP-7951][eip7951]

### Zero-knowledge statement

The module MUST derive `scope` and `C` from trusted current state, `D` from the submitted request and domain, and `S` from the exact approvals it verifies. Only `T` and the opaque proof come from the prover as proof-specific calldata. The verifier's ten public inputs are the high then low 128-bit unsigned limbs of **scope, C, D, S, T**, in that order. For each 32-byte string, decode its first and last 16 bytes separately as big-endian integers. No reduction of a 256-bit digest modulo a scalar field is permitted. Every limb is constrained to 128 bits.

The REQUIRED proof is a zero-knowledge argument of knowledge for the following relation. The private witness consists of `K`, the root, the uint32 threshold, the uint8 count, and the active entries' kinds, addresses, weights, blinds, slot indices and six siblings each. The count is checked through `S` and is visible from the submitted approval array. No signature bytes are private circuit inputs in this profile.

1. Range-constrain every value to its specified width, including bytes and six Boolean slot bits. The count MUST equal the number of active rows, from 1 through 16. Each row has a valid kind, nonzero address, weight in 1–65535, and a distinct slot in 0–63. Active rows form a prefix. Any unused witness rows in a padded representation MUST be zero and contribute nothing.
2. Use exactly that ordered prefix for all three checks: recomputing `S`, verifying paths and summing weights. Addresses MUST be strictly increasing, including across kinds. For **every** active row start at its tag-`0x01` leaf. Consume its six 32-byte siblings leaf first. At level `j` use tag `0x03` with the current node on the left if slot bit `j` is zero, on the right otherwise. Bit 0 is used first. Each resulting root MUST equal the same private root. Omission of any path or crediting a detached row MUST fail.
3. Check `1 <= threshold <= sum(active weights)` with ordinary integer arithmetic. The largest possible sum, `16 × 65535 = 1,048,560`, fits 20 bits. The circuit MUST range-constrain the accumulator and comparison to prevent field wraparound.
4. Recompute and equate `C` and `T` using the exact formulas above. This binds the same secret key and tree to the current policy, request **and** the signer list actually checked by the EVM. Verifying a proof for a different digest, signer list, chain, epoch, account or module MUST fail.

The proof establishes knowledge of the **password-derived key and tree openings**. Honest enrollment derives that key with Argon2id outside the circuit. Possession of copied witness material suffices to prove the statement. The proof does not attest to the user's memory, a fresh KDF evaluation or the identity of the human operating the client.

Stage 1 checked an ordered public multiproof in which every disclosed leaf contributes to the final root, each non-root input or intermediate value is consumed exactly once, and disclosed leaves plus proof nodes total at most 256. Here each active row proves one complete private path in the same 64-slot tree. Different rows may share ancestors. The baseline MUST NOT accept a public multiproof as a substitute for this relation. [Stage 1 ordered multiproofs](../erc2429-implementation.md#ordered-multiproofs)

The module MUST call its pinned verifier with `STATICCALL`, copy at most one word of returndata, and accept only success with exactly 32 bytes encoding the unsigned integer 1 (ABI Boolean true). A failed call, a revert, or any other length or value MUST cause the module to revert with `InvalidProof()`, without bubbling verifier revert data. A caller out of gas reverts the transaction.

A deployment MUST publish a content-addressed manifest identifying the relation version, proof system and zero-knowledge variant, curve, proof byte encoding including point validation, compiler/backend versions, circuit artifact, proving and verification key digests, verifier address and bytecode hash, and setup parameters and provenance. It MUST make the proving artifacts available to independent clients. The verifier MUST reject malformed proofs, noncanonical encodings and invalid public inputs. Clients MUST check the manifest against the enrolled content address, the installed verifier address and its deployed code hash, then verify artifact digests before use. Proof bytes are interoperable within that deployment's suite. There is no global verification key for this draft.

### Module and account interfaces

The Solidity ABI below defines the profile. The account authenticates its management calls before calling the module. All account-owned operations use `msg.sender` as the account key. Methods with a caller-supplied account argument are public operations or views.

```solidity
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
```

### Installation, admission and execution

The immutable deployment delay `d` MUST be 86,400–2,592,000 seconds inclusive. Seven days is RECOMMENDED for a general-purpose wallet. Both policy proposals and recoveries use `d`. A scheduled recovery has a further 604,800-second execution window. Use `now = block.timestamp`. Compute deadlines in wide integers and reject a transition if a stored time would exceed `uint48`. Epoch and nonce increments MUST reject `uint64` overflow. No clock or counter wraps.

The host MUST support ERC-7579 module type 2, mode `bytes32(0)` (single CALL with default revert-on-failure behavior), authenticated module management, both lifecycle callbacks, and the two account hook methods. The module MUST report true only for type 2. The host MUST restrict `executeFromExecutor` to authorized installed executors and `recoverOwner` to authenticated account self-calls. The hook MUST change the actual managed authority on all validation paths that use it. While this module is installed, any change of that owner outside this recovery flow MUST atomically uninstall the module and invoke its cleanup callback before the new owner can use it. This prevents the old owner's guardian policy from surviving an independent owner change. The wallet MUST disclose independent powers that survive rotation, including the underlying EIP-7702 key. [ERC-7579 modes and encoding][modes]

**State and authority.** Each account has a local installation flag, last effective epoch `e`, next recovery nonce `n`, active policy, one pending **policy change** `P = (targetEpoch, candidate, activateAfter)`, and one pending **recovery** `R = (D, executeAfter, executeUntil)`. Initially all are zero. The two queues are independent. Their views return all-zero fields when empty. The all-zero policy is inactive. An effective epoch identifies at most one active commitment for that account, module and chain. Only activation and successful finalization increment `e`. Uninstall retains `e`, including when a bootstrap proposal was never activated.

Account management and lifecycle calls use `msg.sender` as the account. The host MUST perform authenticated installation/removal and its respective successful callback atomically. All other mutating actions require the local installation flag and the host's `isModuleInstalled(2, module, "")` to return true for that account. The integration MUST prevent same-account reentry to **every** mutating entry point, including management and lifecycle callbacks, throughout each transition. Views MUST remain read-only. A finalizer MUST still perform installation and owner readbacks while holding the guard.

**Policy proposals.** A candidate and a signed successor MUST each have a nonzero commitment and salt. If an active policy exists, both fields MUST differ individually from their corresponding active fields. Clients MUST generate fresh salts and leaf blinds for each policy and test the kit for its target epoch. The chain cannot check a candidate's private opening. A proposal targets `e + 1` and starts a new delay. Queueing, replacing or withdrawing it preserves `e`, `n` and the effective policy. Clients MUST confirm actual activation via `policyOf` before treating a new kit as current. A monitoring wallet SHOULD alert its owner to proposals during the delay. The module MUST enforce the following transitions.

| Operation | Preconditions | Atomic effects and module events |
| --- | --- | --- |
| Install | Authenticated host calls `onInstall(abi.encode(candidate))` while locally uninstalled. The candidate is valid. | Set installed with inactive policy and nonce zero. Queue `P` for `now + d`. Emit `PolicyChangeRequested`. Bootstrap cannot admit a recovery before activation. |
| Propose or replace | Installed calling account invokes `replacePolicy(candidate)` with a valid candidate. May have an active policy, an earlier proposal, or a scheduled recovery. | Discard any previous `P` and emit `PolicyChangeCancelled` for it. Queue the new `P` at `e + 1` for `now + d` and emit `PolicyChangeRequested`. Preserve `R`. This operation also enables proposing again after cancelling bootstrap. |
| Cancel policy change | Calling account invokes `cancelPolicyChange(targetEpoch, expected)`. A `P` exists and the target epoch, commitment and salt match exactly. | Clear only `P`. Emit `PolicyChangeCancelled`. |
| Activate policy | Anyone calls `activatePolicy(account, targetEpoch, expected)`. The pending identity matches as above, `targetEpoch == e + 1`, `now >= activateAfter`, and `R` is empty. | Install the exact candidate at its target epoch, reset `n = 0`, clear `P` and emit `PolicyChanged`. Every prior effective-epoch approval is now unusable, including one signed at nonce zero. |
| Invalidate approvals | Installed calling account has an active policy and empty `R`. | `invalidateApprovals()` increments `n`, emits `ApprovalsInvalidated` with the new nonce, and preserves `P`. |
| Schedule | Active policy, empty `R`, request matches the effective `e` and `n`, `now <= validUntil`, valid signatures, proof and signed successor. Both counters can advance. | Increment `n` once. Store `R = (D, now + d, now + d + 604800)` and emit `RecoveryScheduled`. Preserve `P` and the current owner. |
| Veto recovery | Installed calling account invokes `cancel(D)` for its exact nonempty `R`. | Clear only `R` and emit `RecoveryCancelled`. Its nonce stays consumed. Preserve the policy, epoch and any `P`. |
| Expire recovery | Anyone calls `expire(account, D)` for the exact stored digest with `now > executeUntil`. | Clear only `R`, emit `RecoveryExpired`, and leave the consumed nonce, active policy and `P` intact. |
| Finalize | Anyone supplies the scheduled request. Recompute `D` in the current domain. It MUST equal the stored digest in `R`. The current epoch MUST equal the signed epoch and `executeAfter <= now <= executeUntil`. | Consume `R`, discard any `P`, activate the **signed successor** at `e + 1`, reset `n = 0`, and rotate the owner as specified below. The recovery has already waited `d`. Emit `PolicyChangeCancelled` for any discarded candidate, then `RecoveryFinalized` and `PolicyChanged`. |
| Uninstall | Authenticated host removes the module and calls `onUninstall(hex"01")` while locally installed. | Clear installation, active policy, nonce and both queues; retain `e`. Emit `PolicyChangeCancelled` for any discarded candidate, `RecoveryCancelled` for any cleared recovery, then `PolicyChanged` with the retained epoch and the zero commitment and salt. Reinstallation always starts a fresh bootstrap delay. |

A mature proposal never activates automatically. While `R` exists, activation MUST revert even if the proposal is mature or the recovery window has elapsed. Expiry requires an explicit `expire`. Before scheduling, an old-policy recovery and a mature proposal can race. Activation first retires the old epoch; scheduling first reserves the recovery window. A candidate proposed before or after scheduling cannot displace that recovery. Owner veto and authenticated uninstall remain available. The scope is key **loss**. While the live key is stolen, its holder can drain the account, veto a recovery, uninstall the module or submit another proposal. The bootstrap delay gives observers time to react, but an account without an active policy has no guardian recovery during that interval.

**Admission and cancellation.** Scheduling MUST reject the reserved zero digest and a `newOwner` equal to zero, the account, module or current managed owner. The request's `nextCommitment` and `nextSalt` designate its successor at the next epoch. A guardian who has released a signature and changes their mind SHOULD notify the owner promptly. The account can invalidate the entire current nonce before scheduling or veto the matching digest after scheduling. A vetoed or expired request needs fresh approvals at the currently effective nonce. [Guardian consent and request identifier](#guardian-consent-and-request-identifier)

**Atomic host call.** The stored digest authenticates the admitted nonce and admission deadline. Finalization MUST NOT require the original nonce to equal the advanced next nonce, reapply `validUntil`, or recheck mutable signatures. A changed chain ID changes the EIP-712 domain and prevents finalization of the old digest there; expiry or owner veto can still clear it by stored digest. Mode, target, selector and zero value are fixed. For the host `account` at `request.account`, the module MUST execute only:

```solidity
bytes memory action = abi.encodeCall(ISMRAccount.recoverOwner, (request.newOwner));
account.executeFromExecutor(bytes32(0), abi.encodePacked(address(account), uint256(0), action));
```

Before handing control to the host the module MUST provisionally apply the finalization effects under its guard. The host MUST revert on any failed inner call. The module MUST propagate a host revert and MUST NOT catch or convert failure into successful finalization. After the call it MUST require valid readbacks of `recoveryOwner() == request.newOwner` and continued module installation. Failure of the call, either readback or any postcondition MUST revert the entire finalization, including the owner change, effective policy, epoch and nonce updates, both queues, and events. A direct finalization transaction therefore reverts in full. An enclosing smart account that catches the revert can commit unrelated work, but none of the failed recovery’s effects can persist. A relayer can supply too little gas for the forwarded call, including under the EVM's 63/64 forwarding rule. On failure the exact request retains its original window and any competing proposal remains queued. Another relayer can retry without new approvals. Atomic rollback supplies this guarantee without a pre-call `gasleft()` threshold. Normal account transactions continue through the delay. [Stage 1 execution and account integration](../erc2429-implementation.md#execution-and-account-integration)

A failed transition MUST leave state unchanged. Implementations SHOULD use `InvalidState` for a phase, installation, reentry or exhausted state counter, `InvalidPolicy` for a candidate or candidate-identity mismatch, `InvalidRequest` for request fields or digest, `InvalidApproval` for signer failures, `InvalidProof` for verifier failure and `OutsideWindow` for a time bound or unrepresentable deadline. `ExecutionFailed` describes a locally detected unsuccessful host postcondition. A host revert propagates; out-of-gas need not return an encoded error. The exact wallet and verifier failure rules above take precedence over this general error guidance. The order of independent precondition checks is unspecified.

## Rationale

### Why approvals are public in the baseline

A wallet signature authorizes a new owner and successor policy. A private Merkle opening establishes that this signer has weight. Checking the signature in the EVM accommodates contract wallets whose quorum or passkey can change. Stage 1 published an `Approved` event for each guardian before execution and later disclosed participating leaves, weights and proof nodes. The successor gathers signatures offchain and publishes them together at scheduling. [ERC-1271][erc1271] · [Stage 1 disclosure](../erc2429-implementation.md#security-considerations)

| Phase | Who learns what in the baseline |
| --- | --- |
| Invitation | Each recipient sees the chain, module, account, epoch, nonce, proposed owner, successor commitment and salt, admission deadline, their own signing details and reply route. They can infer their selection. The requester already knows the roster. With individual encrypted invitations, transport observers can still correlate endpoints, times, sizes and replies. |
| Signing and collection | The requester learns who replied, the wallet kind, signature and receipt time. A wallet service may see the signing prompt. The signature binds the digest `D` and its admission deadline. It records no signing timestamp. The protocol emits no transaction or event at signing. A chosen relayer or simulation service receiving the batch can see its contents before broadcast. |
| Scheduling | A public mempool can expose the batch before inclusion. Transaction calldata reveals the exact signer count, addresses, kinds, signature bytes, proof, request-bound tag `T` and full request, including its successor commitment and salt. Anyone can derive the request digest `D` and signer-list hash `S`. Successful scheduling logs `D`, the account, new owner and execution window. Observers see the transaction sender, visible relay or sponsor, block time, fees and gas used. Reverted transactions can still expose their calldata. |
| Finalization | The finalizer resubmits the request. Its digest links the public owner and policy change to the earlier batch. The finalizer, timing and transaction gas are visible. Finalization asks for no new signatures or openings, and the schedule data remains public. |

Each private invitation can use an independently authenticated channel. Offchain message and kit padding can limit size-based inference. Choosing an independent relayer can reduce links to the requester. Onchain observers can count and identify every submitted signer. The baseline admits only real approvals and has no dummy-signer padding or public-multiproof fallback. The Stage 1 public multiproof rules are described under [Zero-knowledge statement](#zero-knowledge-statement).

#### Private-signer extension (“solution C”, non-normative)

An optional future profile could hide the identities and count of approving signers onchain. It would require separate enrollment, a distinct module and EIP-712 domain, and a distinct verifier and verification key. A fixed-size padded proof would replace the public approval array and public signer-list hash. Its circuit would verify each active signature over the exact request digest, derive its enrolled address, check distinct signers and slots, and sum only fully verified rows. The public inputs could include the scope, policy commitment, request digest and a secret-keyed tag. A private signature alone cannot authenticate arbitrary live ERC-1271 code or its mutable state. This profile has no assigned ABI, proof format or baseline fallback. [Wallet-team privacy discussion][abc] · [ERC-1271][erc1271]

One-time keys or blinded approvals also introduce a credential lifecycle. A public certificate binding a wallet to a one-time key can relink it. The Magicians discussion and ERC-2429 PR cover address-book proofs, weights and the password. Luozhu's later wallet-team account describes the A/B/C alternatives and credits the hidden-signature idea to Vitalik. The weighted password-bound construction is this draft's elaboration. [Magicians thread][forum] · [Vitalik on Merkle branches][v-branch] · [Vitalik on leaf hashes][v-list] · [A/B/C account][abc]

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

Logos Messaging, formerly Waku, can carry invitations and replies. For example, use a common content topic `/secret-recovery/1/invite/proto`. Encrypt and authenticate one payload per friend with a previously established contact key or one-to-one encrypted chat. Include the typed request and domain, the recipient's own signer address and kind, the admission deadline, and a fresh private reply route. Send the signature privately to the requester. A wallet address or ENS name alone cannot supply an authenticated encryption endpoint. The message needs no roster, witness, or guardian weight. [Naming announcement][logos-name] · [Logos Messaging][logos] · [Encryption model][logos-faq]

Where enabled, RLN limits publication under a membership credential. It does not authenticate a recovery or limit offline password guesses. Store can help an offline guardian catch up during a provider's retention period. Delivery and long-term retention are best-effort. Retry privately or use another contact channel before the signature deadline. A common topic hides recipient-specific routing labels, but service peers and observers can still correlate topic interests, PeerIDs, times, sizes and replies. Pad or stagger messages where practical. The encrypted kit needs its own durable storage. [RLN and Store][logos-protocols] · [Topic privacy][logos-topics] · [Store handler][logos-store]

## Backwards Compatibility

- **ERC-2429.** The closed PR never merged. Its commitment, password hash chain, signature message, ENS lookup timing and arbitrary-call execution differ. A current owner can enroll a fresh policy in the new module, check its backup, confirm activation of the successor commitment after the delay, and then retire the old recovery authority using the account's authenticated controls. An ERC-2429 root or approval alone cannot migrate an account after key loss. [PR and disposition][old-pr] · [Original setup][old-setup] · [Original execution][old-exec] · [Prototype ENS path][status-ens]
- **ERC-7093.** A wallet can present a common start/cancel/execute experience. This profile does not implement the ERC-7093 ABI or an address membership oracle. An adapter serving real guardian arrays would disclose the protected policy. [ERC-7093][erc7093] · [Account interfaces][r7093-src]
- **ERC-7579 and ERC-4337.** The executor uses a compatible, preinstalled account hook. ERC-7579 defines module installation and execution but supplies no universal owner setter. A wallet with another recovery module, validator format, or multiple signing principals needs an explicit account-side integration and a policy for retiring overlapping recovery powers. A relayer can pay for a direct call or submit it in the execution phase of its own authorized ERC-4337 UserOperation, optionally sponsored by a paymaster. The lost account need not validate a UserOperation to start recovery. Its EntryPoint nonce is independent. ERC-4337 is a host dependency via ERC-7579. The recovery message and ABI have no UserOperation fields. [ERC-7579][erc7579] · [ERC-4337][erc4337] · [ZK Email integration example][zk-action]
- **EIP-7702.** A delegated EOA can enroll while its key is available if its delegate implements the required host interfaces, authenticates initialization, and stores authority in that EOA's context. Use the EOA address as the account. Recovery changes the delegate-managed owner. The original EOA key retains power to originate transactions, replace the delegate or clear delegation. Past key loss cannot authorize initial delegation. An application cannot use this module to revoke a stolen protocol-level EOA key. [Delegation and initialization][eip7702]
- **Multiple chains.** Each chain needs a separate installation, salt, kit, commitment, approvals and completed recovery. Equal account or module addresses on two distinct chain IDs do not make their requests interchangeable. Forks maintaining the same chain ID and identical state can replay pre-fork approvals. A chain-ID change makes the prior policy opening unusable in the new scope. Restoring recovery on that chain requires owner-authorized enrollment with a fresh local kit. A holder who has already lost the owner key needs another prearranged authority. This profile provides no bridge or automatic synchronization.

## Test Cases

The public fixture uses chain 1, epoch 7, nonce 2 and threshold 8. In ascending signer-address order, slot 17 (kind 0, weight 3) and slot 3 (kind 1, weight 5) meet the threshold exactly. Slot 60 (weight 2) abstains. The test password includes leading and trailing spaces and a combining accent. The JSON includes both policies, the two leaf-first paths, domain and struct hashes, and all ten decimal public-input limbs. The passwords and blinds are public test data. [Full fixture](../reference/vectors.json)

| JSON field | Expected bytes |
| --- | --- |
| `master` | `0xdb9d5ccd871f255112c7da95ef746714a5125686b1ee9c0af00dedf94a788d3c` |
| `root` | `0x285aec09249557faee961640fa547721333a4da432f80090058933bed778ec4e` |
| `commitment` | `0x71dfc97aed5fa923ab3e1a8cb3b97961fa4508c59632516f2793a4eb87bf4490` |
| `request.nextCommitment` | `0x50db3c820751b889fcbe8b8b146c5cc26ea4a5a1d5db68e9ef686987e00b6571` |
| `eip712.digest` | `0x347c82469d980e4d2a248446bdd727d1778a2893844a6ff0b27b1d3bbcc0082d` |
| `signersHash` | `0xcab11e826e1ebe9d33abc6f3b15ccd0f615d7b85710bc6a7e802746a9d9e5eff` |
| `tag` | `0xcd5fb2fef8423f4ac20d9939748f52dc6b882dd0240d3d17c47771a7c6f70587` |
| `replacementWithoutRecovery.oldApprovalDigest` | `0x176b2c3621b33f44ef23d149713a35e1b3a6132197131f1ac303335cb552a531` |
| `replacementWithoutRecovery.epochOnlyDigestControl` | `0x21543de09da65c17256753911aa88f09f99f7c53ebd10df6b282b633094c8dce` |

The separate `replacementWithoutRecovery` fixture starts at epoch 7, **nonce 0**. Its active commitment changes from `commitment` to `request.nextCommitment` upon activation of a replacement at epoch 8, again at nonce 0. No recovery is scheduled or finalized. The first digest belongs to the old request. The second changes only the epoch to isolate its effect on the signed digest. It reuses the now-active successor commitment, which disqualifies it as a new request. At epoch 8 the module must reject the old request. A new recovery requires fresh consent and a proof for the new active policy.

The following are conformance cases for a future module, host and verifier. The Python fixture exercises encodings and private paths. It supplies no EVM signatures or SNARK proof bytes.

| Case | Required outcome |
| --- | --- |
| Install, then try to schedule before activation | The policy is pending. Scheduling and activation at `activateAfter - 1` fail. In the absence of a recovery, anyone can activate the matching candidate at `activateAfter`. |
| Withdraw a bootstrap proposal, propose again, or uninstall/reinstall | Withdrawal leaves no active authority. Each new proposal waits the full delay. Uninstall retains the last effective epoch and clears both queues. Old approvals do not revive on reinstall. |
| Replace a policy while idle at nonce zero | Queueing preserves the effective policy and approvals. Activating the replacement changes the epoch even at the same numeric nonce. The original signed request and proof fail. |
| Propose, then schedule under the active policy, or propose after scheduling | Both queues coexist. Even a mature proposal cannot activate while the recovery is queued, including after its window until explicit expiry. Replacing or withdrawing the proposal preserves the scheduled request and its times. |
| Invalidate approvals, veto a queued digest, or expire it | Invalidation while idle advances the nonce. While a recovery is queued, invalidation fails. Veto of its exact digest or permissionless expiry after its window clears only the recovery, preserves the proposal, and leaves the nonce consumed. |
| Schedule the main fixture with valid proof and signatures, including two relayers racing | Exactly one admission consumes nonce 2 and sets it to 3. Finalization activates the signed successor, clears both queues, advances the epoch to 8 and resets the nonce to zero. |
| Change the chain, module, account, epoch, nonce, new owner, successor commitment, successor salt or deadline | The original approvals and proof cannot authorize the changed context or request. |
| Duplicate address across kinds, duplicate slot, reversed signer order, unknown kind, or a seventeenth signer | Reject even if including that entry would reach the threshold. Reject enrollment when a threshold is reachable only by using a seventeenth weight. |
| Missing path, wrong side, modified sibling or weight, detached row, underweight subset, changed signer hash or changed public limb | Reject the proof. Each row needs one valid six-level opening to the common root. Their combined weight must meet or exceed the threshold. |
| Kind 0 compact signature, zero or out-of-range scalar, high `s`, bad `v`, zero or different recovered address | Reject the approval. |
| Kind 1 returns canonical current magic, then changes policy after admission | Accept valid consent at schedule time. Later wallet state does not change the queued authorization. Revert, legacy-only support, wrong magic, nonzero padding, or a short or long return at admission must fail. |
| Pinned verifier reverts or returns fewer or more than 32 bytes, zero, or 2 | Reject without consuming the nonce. Only a canonical ABI word encoding true can admit a proof. |
| Admission at `validUntil` or one second later | Accept at the inclusive deadline if the remaining checks pass. Reject later. A queued request keeps its execution window after the admission deadline. |
| Finalize at either endpoint of the execution window, just before, or just after | Both endpoints are inclusive. Reject outside the window. Expiry is permitted only after `executeUntil`. Reject a transition with an unrepresentable time or counter. |
| Host call fails, exhausts gas or returns without setting the owner, or installation readback fails | Roll back the whole finalization. Preserve the old owner, effective epoch, post-scheduling nonce, policy and both queues with their original times. Emit no finalization events. A retry with sufficient gas and a conforming host can succeed within the same window. |

## Reference Implementation

From the repository root, run the following with Python 3, libargon2, PyCryptodomex and solc 0.9.0. The first command compares freshly generated output with the published JSON. The kit example exercises active and prospective restores, commitment checks, malformed inputs and authentication failures. [Vector generator](../reference/vectors.py) · [Kit example](../reference/kit.py)

```sh
python3 -B docs/reference/vectors.py | diff -u docs/reference/vectors.json -
python3 -B docs/reference/kit.py
solc docs/reference/ISecretMultisigRecovery.sol
```

Both Python checks passed. The three Solidity interfaces compiled with solc 0.9.0 (`e1c1dafd`) without diagnostics. The typed-data digests were also reproduced independently with Foundry's ABI and Keccak commands. The reference supplies an ABI and executable client encodings. End-to-end execution, verifier soundness, proving latency and total recovery gas still need a concrete successor module, host and proof suite. [Solidity interfaces](../reference/ISecretMultisigRecovery.sol)

## Security Considerations

**Who can authorize a change.** A password by itself can open a stolen kit and expose the social graph. A colluding quorum alone still lacks the key and private openings under honest enrollment. An adversary with both factors can schedule a takeover. Distinct addresses can share people, devices or service providers. A single key can control several enrolled smart wallets. Two wallets may even accept the same signature over the common digest. Prefer guardians with independent failure modes and contract wallets whose signature policy binds consent to that wallet. Check whether one highly weighted friend or one shared custodian can meet the threshold alone. [ERC-1271 validation semantics][erc1271]

**Password guesses and copied witnesses.** Salts prevent reuse of KDF work across independent enrollments. KDF memory cost raises the price of each guess, while a copied kit still supports unmetered offline guessing. A random hidden root only protects an observer lacking its opening. A copied unlocked kit, browser memory, proof witness, or compromised client can expose the factors needed to make requests. Separate proof and backup derivations limit direct key reuse. Human identity checks by friends remain essential. Online throttles and transport spam controls do not apply to stolen ciphertext. [Argon2id security considerations][argon-sec]

**Request phishing and social engineering.** Anyone can send a plausible invitation. The password proof is checked on chain after signatures have been collected. Receiving a correctly formatted request provides no evidence of the sender's identity or knowledge of the password. A guardian should contact the person using independently known details and compare the account, chain, new owner and request digest over that channel. A link in the invitation cannot establish its own authenticity. Show readable authorization fields and the module identity, with no seed phrase, login password or blind-signing prompt. A passkey origin check authenticates a site, while the person still needs to understand the requested new owner. An ENS label is a convenience for enrollment. The pinned address determines which wallet has weight. [WebAuthn][webauthn] · [ENS][erc137]

**Privacy over time.** Enrollment and policy changes expose the account, commitments, salts and transaction timing. ENS lookup providers may see queried names. The scheduling batch lets guardians learn who else signed and may expose wallet-specific identifying data in signatures. If everyone signs, every guardian address is visible. Reusing addresses can link rounds, and successive subsets can identify the full roster. Veto, expiry and policy rotation leave past calldata available. The chain learns no individual weights, threshold or Merkle paths from the proof. Social context, routing metadata and what signers disclose can still identify abstaining friends. [Disclosure by phase](#why-approvals-are-public-in-the-baseline) · [Logos topic privacy][logos-topics]

**Delay, front-running and denial of service.** Install independent monitoring if the veto is meant to protect an unattended account. A lost key cannot cancel. A copied valid transaction can start the clock earlier than its relay operator intended, but cannot redirect the signed recovery or collect a protocol reward. Concurrent successful attempts compete for the same nonce. Once an owner and a finalizer can both act, the first transaction included wins. Chain timestamps, censorship, reorganizations and fee spikes can shorten the practical veto or execution window. Invalid calls cost the sender gas and leave the account operational. A valid but abandoned request expires. A message flood may still exhaust a person's attention. [EIP-712 replay and front-running][eip712]

A single kind-1 guardian wallet can exhaust the gas forwarded to its `STATICCALL` or revert. Either failure rejects the whole scheduling batch and leaves the nonce unconsumed. If the remaining signers meet the threshold, the requester can drop that approval, recompute `S` and `T`, generate a proof for the smaller set, and resubmit the same unexpired request with the remaining signatures. The profile specifies no per-call gas cap for ERC-1271. A fixed cap could reject valid wallets on chains where verification costs more, for example when a passkey wallet must verify P-256 in software. Relayers should simulate the full batch on the target chain before submission, bound untrusted data processing and returndata copying, and budget for wallet verification. [ERC-1271 gas considerations][erc1271]

**Compromised authority and mutable guardians.** A stolen live owner key can move assets, uninstall immediately, veto each genuine recovery, or queue a replacement and wait to activate it. If the account has never enrolled, the thief can propose their own guardians and activate them once the bootstrap delay passes. Until activation there is no active guardian policy. An installed module can be monitored and its pending policy withdrawn; a thief retaining the live key can keep acting. During replacement the old policy can still admit a recovery, which blocks activation until that request is resolved. These delays address loss of the owner key and provide notice; they do not cure key theft. Recovery offers no exclusive remedy against that adversary. A contract guardian can change its ownership or implementation before a request is admitted. Once admitted, its later revocation has no automatic effect. The delay and account veto are the available response. Other installed account modules, session keys, outstanding token allowances and independent owner powers may survive rotation. A delegated EOA's original key remains especially powerful. An account integration should document and review these residual authorities. [ERC-1271][erc1271] · [EIP-7702][eip7702]

**Liveness and recovery mistakes.** Loss of the password, backup locator, usable kit, proving artifacts, sufficiently weighted friends, transport, or relayer funding can prevent recovery. Changing a guardian's ENS record does not repair a lost signing key. Periodically test a kit restore without disclosing real credentials, replace unavailable guardians while an owner can still act, and keep a separate route to reach them. A signed but unopenable successor policy could strand the next recovery. A wrong new owner could take control permanently. The requester should test the new credential and restore the next kit before solicitation. Friends or service peers should never need the kit to help.

**Proof-system integrity and long-term assumptions.** A verifier accepting a false statement could let arbitrary signing addresses satisfy a nonexistent quorum. Sound constraints, canonical field and proof parsing, verification-key integrity, setup trust and immutable deployed semantics are account-critical. A verifier code hash alone cannot pin an upgradeable implementation or mutable external key registry. The ERC-7579 executor can exercise broad host power if its own code is compromised. Audit both ends of the fixed self-call and the readback. Curve signatures and pairing-based proofs rely on classical hardness assumptions. A sufficiently capable quantum computer running Shor's algorithm threatens these primitives. Grover's algorithm also changes idealized search bounds. A migration would need an authenticated path to replace both the signing and proving systems while the old authorities still hold. [Groth16][groth] · [PLONK][plonk] · [Shor][shor] · [Grover][grover]

## References

Immutable GitHub links identify the repository, commit, file and cited line range. The [research notes](../notes/research.md) record source comparisons and the decisions adopted from each.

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

## Changelog

The [revision history](CHANGES.md) is non-normative and links each change to the [Stage 2 review](REVIEW-stage2.md).

## Copyright

Copyright and related rights waived via [CC0](../../LICENSE).

<!-- Open questions:
1. Which audited proof suite and setup should define a mandatory cross-wallet deployment, and what proving-key size, peak RAM and latency are acceptable on a replacement phone?
2. Would measured savings justify a field-native hash or a different 64-slot / 16-approval limit before freezing the wire format?
3. Is a separate signature-hiding enrollment profile worth restricting eligible guardian credentials? Which wallet teams could implement it?
4. Which account integrations can reliably revoke all advertised owner privileges, provide the readback, and support the proposed veto and execution windows?
5. Should a later kit profile support an independently held second factor or a rate-limited unlock service, given the recoverability and privacy costs?
-->
