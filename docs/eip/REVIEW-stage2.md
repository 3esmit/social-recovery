# Stage 2 review of Secret Multisig Account Recovery

2026-12-11. Line numbers refer to the [incoming draft at aa5d2e8](https://github.com/3esmit/social-recovery/blob/aa5d2e8/docs/eip-draft/eip-secret-recovery.md). This review precedes the revision. It compares the Solidity ABI, Python kit and generator, JSON fixture and circuit statement with the [Stage 1 implementation lessons](../erc2429-implementation.md#security-considerations) and [research notes](../notes/research.md).

1. <a id="r1"></a>**Hash domains — ambiguity.** Bytes and enrollment, lines 38–61, 93–95. The formulas already use nine distinct one-byte SHA-256 tags, but the rules and lengths are scattered. Stage 1 needed a separate approval lookup to distinguish two 64-byte interpretations. Specify the tagged preimages, exact lengths, ordered children, and disjoint roles in one normative table. Keep the existing bytes.

   **Resolved in 35fc696 (+ this revision)** — [Bytes, keys and enrollment](eip-secret-recovery.md#bytes-keys-and-enrollment) · [Hash domains](eip-secret-recovery.md#hash-domains).

2. <a id="r2"></a>**Disclosure and private signatures — ambiguity.** Participants, rationale and security, lines 30–32, 89–98, 249–259, 288–292, 350. “Private at enrollment” gives no timeline for offchain observers or public transactions. Describe invitation, signing, scheduling, and finalization separately, including metadata, reverted submissions and the limits of padding. Distinguish the optional, non-normative solution C design from the baseline.

   **Resolved in 35fc696 (+ this revision)** — [Why approvals are public in the baseline](eip-secret-recovery.md#why-approvals-are-public-in-the-baseline) · [Private-signer extension (“solution C”, non-normative)](eip-secret-recovery.md#private-signer-extension-solution-c-non-normative).

3. <a id="r3"></a>**Outstanding consent — normative bug.** Guardian consent and lifecycle, lines 81–101, 219–238, 322–327. The conditions under which a signature dies, survives queuing, or becomes a scheduled authorization are incomplete. Bind each effective epoch to exactly one commitment, enforce the active epoch/nonce and admission deadline, and define account invalidation, guardian withdrawal limits and owner veto. Add a replacement-without-execution case where the old and new numeric nonces are equal.

   **Resolved in 35fc696 (+ this revision)** — [Guardian consent and request identifier](eip-secret-recovery.md#guardian-consent-and-request-identifier) · [Installation, admission and execution](eip-secret-recovery.md#installation-admission-and-execution) · [Test Cases](eip-secret-recovery.md#test-cases).

4. <a id="r4"></a>**ENS and client checks — ambiguity.** Enrollment and recovery, lines 63, 77, 89, 296, 348. The draft pins resolution at enrollment but leaves later identity checks implicit. Require confirmation of chain, signer and kind, verification against the active policy during recovery, and deliberate re-enrollment to adopt a new record. Explain the risk of allowing a resolver change to redirect authority.

   **Resolved in 35fc696 (+ this revision)** — [Bytes, keys and enrollment](eip-secret-recovery.md#bytes-keys-and-enrollment).

5. <a id="r5"></a>**Bootstrap and competing policy changes — normative bug.** Interfaces and installation, lines 40, 61–77, 180–209, 213–236, 326, 354. Installation, replacement and veto-with-replacement can enable a new authority immediately. Specify an independent delayed policy proposal, cancellation, permissionless activation and precedence while a recovery is queued. Define clock bounds, persistent epochs, events/views, external owner changes, and uninstall/reinstall. Remove the immediate replacement path from veto. Be explicit about what a stolen key can still do.

   **Resolved in 35fc696 (+ this revision)** — [Module and account interfaces](eip-secret-recovery.md#module-and-account-interfaces) · [Installation, admission and execution](eip-secret-recovery.md#installation-admission-and-execution) · [Security Considerations](eip-secret-recovery.md#security-considerations).

6. <a id="r6"></a>**Atomic finalization — ambiguity.** Execution and tests, lines 217, 228, 236–245, 328, 352. The draft mentions rollback but leaves room to swallow a host failure or consume a request under insufficient gas. Require revert propagation and rollback of both queues, owner, counters, policy and logs. Specify postconditions and retry within the original window.

   **Resolved in 35fc696 (+ this revision)** — [Installation, admission and execution](eip-secret-recovery.md#installation-admission-and-execution) · [Test Cases](eip-secret-recovery.md#test-cases).

7. <a id="r7"></a>**Weighted membership — ambiguity.** Enrollment and circuit, lines 52–61, 104–115, 255, 319–321. The 64-slot tree, maximum 16 signers, six ordered siblings and top-16 threshold are internally consistent. Require the very same distinct, ordered active rows for the signer hash, openings and weight sum, including bit order and an integer sum bounded by 1,048,560. Explain the Stage 1 indexed-proof rule and the absence of a baseline public-proof fallback.

   **Resolved in 35fc696 (+ this revision)** — [Bytes, keys and enrollment](eip-secret-recovery.md#bytes-keys-and-enrollment) · [Zero-knowledge statement](eip-secret-recovery.md#zero-knowledge-statement).

8. <a id="r8"></a>**Signature and verifier responses — normative bug.** Admission, lines 98–102, 117, 323–324. “Properly ABI-encoded” does not settle trailing return data, copying, revert handling, compact signatures or historical ERC-1271. Specify one signer kind per leaf, canonical key signatures, current ERC-1271 only, exact 32-byte return validation with bounded copying, and equivalent Boolean checks for the verifier.

   **Resolved in 35fc696 (+ this revision)** — [Guardian consent and request identifier](eip-secret-recovery.md#guardian-consent-and-request-identifier) · [Zero-knowledge statement](eip-secret-recovery.md#zero-knowledge-statement) · [Security Considerations](eip-secret-recovery.md#security-considerations).

9. <a id="r9"></a>**Typed encodings and replay vectors — normative bug.** Bytes, typed data and test cases, lines 38, 83–89, 104–113, 304–322. The seven-field Recovery type matches the Solidity struct, but the Python encoder pads some malformed addresses and salts and hashes integers outside the declared uint64/uint48 ranges. Enforce widths before ABI padding, test range boundaries and field substitutions, and verify all ten public-input limbs. Keep the valid reference encodings stable.

   **Resolved in 35fc696 (+ this revision)** — [Guardian consent and request identifier](eip-secret-recovery.md#guardian-consent-and-request-identifier) · [Test Cases](eip-secret-recovery.md#test-cases) · [Reference Implementation](eip-secret-recovery.md#reference-implementation).

10. <a id="r10"></a>**Portable kit decoding — ambiguity.** Portable recovery kit, lines 65–77, 333–340. Unpaired escaped surrogates in contact hints can pass import but fail export. Specify Unicode scalar strings, exact scope/commitment widths, authenticated length and padding validation, and separate checks for an active kit and a prospective successor kit. Exercise these rules in the reference scripts.

    **Resolved in 35fc696 (+ this revision)** — [Portable recovery kit](eip-secret-recovery.md#portable-recovery-kit) · [Reference Implementation](eip-secret-recovery.md#reference-implementation).

11. <a id="r11"></a>**Reference ABI and evidence — editorial.** Interfaces, test cases, references and license, lines 119–245, 302–340, 362, 443. The pragma and reported compiler predate Stage 1, and several paths assume the wrong directory. Synchronize the Solidity block with the standalone ABI, compile it independently on 0.9.0, repair links and commands, and separate executable fixture checks from future contract/circuit conformance cases. Record the revision and its rationale in a changelog.

    **Resolved in 35fc696 (+ this revision)** — [Module and account interfaces](eip-secret-recovery.md#module-and-account-interfaces) · [Reference Implementation](eip-secret-recovery.md#reference-implementation) · [Changelog](eip-secret-recovery.md#changelog).
