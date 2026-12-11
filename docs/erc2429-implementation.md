# Legacy ERC-2429 implementation notes

These notes describe the contract and demo used in Stages 1–3. Stage 4 follows the [Secret Multisig Account Recovery specification](eip/eip-secret-recovery.md).

Stage 1 implements the closed **Secret Multisig Recovery** proposal. An account registers a one-use commitment with the singleton. Later, anyone can submit the opening and enough guardian approvals to execute a specific call on that account. The account defines what that call does. [Archived proposal](reference/eip-2429-original.md) · [Historical Status contract](https://github.com/status-im/account-contracts/blob/5fe8d7679e54349699469d055e3d96e4b220e50e/contracts/account/MultisigRecovery.sol) · [Ethereum Magicians discussion](https://ethereum-magicians.org/t/social-recovery-using-address-book-merkle-proofs/3790)

## Commitments and signatures

Let `H` mean Keccak-256 and `||` mean Solidity packed concatenation. Digests, ENS namehashes, and unsigned integers occupy 32 bytes each. Addresses occupy 20 bytes except where explicitly left-padded below. `callData` is the exact byte string to execute, including the function selector.

```text
privateHash   = H(userSecretData)
executeHash   = H(privateHash || recoveryContract || nonce[account])
partialReveal = H(executeHash)
publicHash    = H(partialReveal || H(merkleRoot))

leafHash      = H(0x00 || leftPad32(guardianAddress))     for a wallet address
              = H(0x01 || ensNode)                       for an ENS name
treeLeaf      = H(leafHash || weight)
approveHash   = H(leafHash || partialReveal || account || callData)
signingHash   = H(0x19 || 0x00 || recoveryContract || chainId || approveHash || ensNode)
```

The requester gives guardians the partial reveal and withholds the execute hash until execution. Guardians approve the same **call** with a digest specific to each identifier. A relayer submits the guardian's signature over the EIP-191 version 0 digest. [Hash and tree builders](https://github.com/3esmit/social-recovery/blob/de560df03b7b5ebd759834aa613fa8a18103d317/test/utils/RecoveryHelper.sol)

## Configuration and approvals

- `setup(publicHash, setupDelay)` acts on the calling account. Zero is reserved for an empty set. The first setup activates immediately and emits `Activated(account)`. Subsequent setups create a pending replacement and emit `SetupRequested(account, activationTime)`. The **active** delay protects the change. Submitting another pending replacement restarts that delay. The historical contract restricts when a pending replacement can be overwritten.
- `used(account, publicHash)` records a commitment at setup, including proposals later cancelled or replaced. Scoping the historical global guard to the account prevents another account from reserving its commitment.
- Anyone can call `activate(account)` once `block.timestamp - pending.timestamp >= active.setupDelay`, including at equality. Only the account can call `cancelSetup()` while a replacement is pending. Cancellation clears it and emits `SetupRequested(account, 0)`. These rules correct the historical timing checks. A nonzero commitment identifies a pending set even at timestamp zero. If the absolute deadline exceeds `uint256`, the event reports its maximum value. The elapsed-time check still enforces the full delay.
- `approve(approveHash, ensNode)` records consent from the caller. A relayer instead calls `approvePreSigned(signer, approveHash, ensNode, signature)` using the signer-first order from the EIP interface. A zero node selects the wallet address. For ENS, approval requires a nonzero resolver whose `addr(ensNode)` equals the signer at approval time. The committed identifier remains the namehash. Both methods set `approved[leafHash][approveHash]` and emit `Approved(approveHash, leafHash)`.
- A signer must be nonzero. For addresses with code, the contract tries the current ERC-1271 `isValidSignature(bytes32,bytes)` with `signingHash` (magic `0x1626ba7e`), then the historical `isValidSignature(bytes,bytes)` with the same 32 raw digest bytes (magic `0x20c13b0b`). Each static call must return at least one ABI word with the matching right-padded magic value. A revert, short return, or incorrect word fails that check. ECDSA remains available for all signers, including EIP-7702 delegated accounts. It requires 65-byte `r || s || v`, a low `s` under EIP-2, `v` of 27 or 28, and recovery of the expected nonzero address. [Signature checks](https://github.com/3esmit/social-recovery/blob/de560df03b7b5ebd759834aa613fa8a18103d317/src/libraries/ECDSA.sol)

## Ordered multiproofs

`execute(executeHash, merkleRoot, calldest, callData, leafHashes, proofs, indexes)` uses the EIP's `uint256[] indexes`. The historical implementation uses sorted pairs and a Boolean flag queue. Here, `leafHashes` is a flat `bytes32[]` of alternating `leafHash, weight` pairs. Hash each pair into one tree leaf before assigning indexes.

1. Put the `L` disclosed tree leaves first, then the `P` proof nodes, in the supplied order. Require `L >= 1` and `L + P <= 256`. This bounds each submitted proof independently of the total number of guardians in the address book.
2. Read exactly `L + P - 1` pairs from `indexes`. Each pair selects two distinct, already available, unused values. Consume both and append `H(left || right)` at the next free index. Left and right order matters.
3. Compare the final value with `merkleRoot`. The pair count and single-use rule require every initial value and intermediate node to contribute to that root. They prevent a detached leaf from contributing weight. For one leaf and no proof nodes, the index list is empty and the leaf itself must equal the root.

In the EIP example, the four tree leaves in order are `A, B, C, D`. Guardians `A` and `C` approve. Start with `[A, C, B, D]`, where `B` and `D` are proof nodes. The index pairs `[0,2, 1,3, 4,5]` append `H(A || B)` at 4, `H(C || D)` at 5, then their parent at 6. The published diagram numbers the **proofs first**, so it prints `[2,0, 3,1, 4,5]` for the same tree. The implementation follows the **leaves-first** numbering in the EIP prose. The fixture builder pairs adjacent leaves in input order and promotes an unpaired final node unchanged at each level. [Original example](reference/eip-2429-original.md#multi-merkle-proofs) · [Verifier](https://github.com/3esmit/social-recovery/blob/de560df03b7b5ebd759834aa613fa8a18103d317/src/libraries/MerkleMultiProof.sol)

## Execution and account integration

The singleton opens the active commitment for `calldest`, checks and deletes **every** supplied guardian approval, checks the threshold, and verifies the proof. The execution loop counts down the remaining weight to zero so a large mathematical sum cannot overflow. It continues checking approvals after reaching the threshold. A repeated guardian identifier consequently fails its second approval check. Guardians can be supplied in any order consistent with the proof indexes.

Before calling the account, the singleton increments `nonce[calldest]` and clears its active and pending sets. A guard rejects nested execution. The account can still call `setup` during its callback, for example to rotate its owner and register its next commitment together. The Status implementation records a failed call in the `Execution` event. Here, a failed call reverts the entire transaction, restoring approvals, nonce, and both sets. This prevents a gas-starved call from consuming the recovery. A successful call emits `Execution(calldest, true)`. Account implementations must restrict their recovery entry point to the configured singleton and revert when their recovery operation fails. [Singleton](https://github.com/3esmit/social-recovery/blob/de560df03b7b5ebd759834aa613fa8a18103d317/src/MultisigRecovery.sol) · [Example account](https://github.com/3esmit/social-recovery/blob/de560df03b7b5ebd759834aa613fa8a18103d317/test/mocks/MockAccount.sol)

The six external methods and four events retain the EIP interface. The singleton also exposes `THRESHOLD`, its immutable ENS registry, and the `active`, `pending`, `nonce`, `used`, and `approved` getters. Both configuration getters return `(publicHash, setupDelay, timestamp)`. Custom errors report failed protocol checks. [Interface](https://github.com/3esmit/social-recovery/blob/de560df03b7b5ebd759834aa613fa8a18103d317/src/interfaces/IERC2429.sol)

Stage 1 uses Solidity `0.9.0+commit.e1c1dafd` with the optimizer enabled and the EVM target pinned to Prague. Deploy on a chain that supports this bytecode, including EIP-1153 transient storage. The forge-std test library is a git submodule pinned at `0f3a88a`. Initialize it with `git submodule update --init` before running the suite. [Foundry configuration](https://github.com/3esmit/social-recovery/blob/de560df03b7b5ebd759834aa613fa8a18103d317/foundry.toml) · [Pinned forge-std source](https://github.com/foundry-rs/forge-std/tree/0f3a88a9538104c733032f353a1b29d91efc727d)

The EIP leaves singleton deployment bytecode unspecified. Stage 1a supplies a locally deployable contract whose constructor takes the target chain's ENS registry. Password entry, recovery URLs, and delivery of requests belong to the client.

## Deviations from ERC-2429

| Area | Stage 1 decision and source |
| --- | --- |
| Approval encoding | The EIP's “Approve Hash” formula hashes all four fields together. The Status contract hashes the last three first. For pre-signed messages, the EIP's Solidity snippet determines the fields, and its interface puts the signer first. Stage 1 uses the actual chain ID. The Status helper returns zero. |
| Guardian weights and proofs | The EIP diagram commits to the identifier **and** weight. The fixed threshold is `100e18`. Solidity evaluates the Status expression `100 * 10^18` as `(100 * 10) ^ 18`, or 1018. Stage 1 uses the EIP's ordered, leaves-first indexes, checks every disclosed guardian, and caps the proof at 256 combined inputs. [Worked example](#ordered-multiproofs) · [Operator precedence](https://docs.soliditylang.org/en/v0.5.17/miscellaneous.html#order-of-precedence-of-operators) |
| Setup and replay | Commitment reuse is scoped per account. Replacement restarts the active delay, activation includes the exact boundary, and cancellation is available while pending. Elapsed-time arithmetic handles very large delays. [Configuration rules](#configuration-and-approvals) |
| Wallet and ENS approvals | Stage 1 accepts both ERC-1271 ABIs and canonical low-s ECDSA, including key signatures from code-bearing accounts. A nonzero ENS node requires the signer's address from the resolver at approval time. |
| Execution | Failure of the account call reverts all changes. The singleton guards nested execution and permits the account to install a successor policy during the callback. Custom errors describe rejected requests. [Account integration](#execution-and-account-integration) |

## Security considerations

**Guardian leaves and internal nodes.** Both `H(leafHash || weight)` and `H(left || right)` hash 64 bytes. A Merkle root alone cannot distinguish those interpretations. Authorization also requires a stored approval under the proposed `leafHash`. The singleton derives that key itself from a **33-byte** tagged wallet address or ENS node. In a correctly constructed address book, the left child of any internal node is itself the digest of a **64-byte** pair. Presenting that child as an approved identifier would require equal Keccak-256 digests for those two distinct preimages. Under collision resistance, the approval lookup fails with `MissingApproval`. The account commits only to an opaque hash, so the enrollment client must construct the tree correctly. Stage 1 keeps the original encoding for interoperability. The successor should use distinct leaf and parent domain tags so that membership verification alone distinguishes them.

**Visibility before and after execution.** `Approved` publishes each approving guardian's identifier and `approveHash` when the approval lands. Direct calls expose the caller through the call trace. Relayed calls include the signer and signature. Both carry the approval hash and any ENS node in calldata. At execution, calldata exposes the destination and call, `executeHash`, Merkle root, disclosed identifiers and weights, sibling hashes, and index pairs. An observer can tie these entries to earlier approvals. Abstaining guardians appear only through the proof nodes covering their subtrees. A sibling can represent just one guardian, whose unsalted hash observers can check against guesses about the address or name and weight. Keep the roster private and treat public proof hashes as commitments with this inference limit.

**Approval lifetime.** An approval has no expiry and the guardian cannot revoke it. An unused approval remains in storage. It becomes unusable under an active policy with a fresh partial reveal because the approval digest changes. The client must derive the next opening with the advanced account nonce after execution. Replacing a policy through setup alone leaves the nonce unchanged. When invalidating outstanding approvals that way, use a fresh secret and activate the replacement. Merely changing the root can preserve an old approval for the same guardian, reveal, account, and call. Until the replacement activates, the old policy can still execute.

**Changing ENS records.** The singleton checks the resolver once, when it records consent. A later resolver change, transfer, or expiry leaves that approval effective for the same request. Future approvals follow the new resolution. This preserves the EIP's name-based identity. Choose a wallet-address leaf when consent must stay tied to one address, and rotate the active policy with a fresh reveal if a name becomes untrusted.

**Gas for contract signatures.** Each ERC-1271 `STATICCALL` requests the available gas, subject to EIP-150's all-but-one-64th limit. A wallet can exhaust its allowance. The submission's gas payer bears the cost, and a quorum that depends on an unavailable wallet may have to wait. A relayer can simulate the call, budget gas, or collect other eligible approvals. A gas-starved wallet check returns failure. Once both wallet checks fail, the ECDSA fallback still requires a canonical signature recovering the enrolled signer. A valid delegated key signature is an independent authorization. Otherwise the singleton reverts with `InvalidSignature` if it has gas left, or the submission itself runs out of gas. Neither failure records approval. [EIP-150](https://eips.ethereum.org/EIPS/eip-150) · [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271)

**Account callbacks and replay.** A callback executes account-controlled code. Before the call, the singleton consumes the approvals, advances the account's nonce once, and clears both policy slots. Its transient guard blocks nested `execute` across the singleton, while `setup` remains available for explicit re-enrollment. Clearing the guard on successful return allows an independent recovery later in the same transaction. A revert rolls back the guard and the recovery state together. After ordinary success both slots are empty. A callback that calls `setup` can install the next policy. [EIP-1153](https://eips.ethereum.org/EIPS/eip-1153)

**Stolen owner key.** Only the account can configure its slot. A copied setup from another account cannot reserve its commitment. Someone controlling the owner key can replace a pending setup repeatedly, which also postpones any legitimate pending change they overwrite. Each replacement restarts the same active delay. Until a replacement actually activates, the legitimate active policy remains usable and a successful recovery clears the pending change. Monitor setup events and use that window. An account with no active policy has no such window. A stolen key can enroll the attacker's policy immediately, so configure and verify recovery while the owner key is secure.

### Slither findings

Slither 0.11.6 ran 102 detectors on the production singleton and its imports with Solidity 0.9.0 targeting Prague. It reported 11 findings, none high severity. Review found no actionable defect in those reports.

| Severity | Reports | Triage |
| --- | ---: | --- |
| Medium | 3 | Two `incorrect-equality` reports concern the zero sentinel and exact commitment matching. Both comparisons are required. `reentrancy-no-eth` flags the explicit guard clear after the account callback. The guard is set across the call and the recovery state has already advanced. |
| Low | 6 | `missing-zero-check` flags the destination. Execution already requires an active commitment installed by that destination. `reentrancy-events` reflects the intended event order when a callback emits a setup event before `Execution`. Of four `timestamp` reports, two flag the specified elapsed-time and deadline checks and two flag comparisons on commitment fields. |
| Informational | 2 | Assembly bounds ERC-1271 return-data copying to one word. The low-level account call permits the approved account-specific calldata and checks the call's success. |

To reproduce with `solc` 0.9.0 on `PATH`, run from the repository root.

```sh
slither src/MultisigRecovery.sol --compile-force-framework solc --solc-args='--evm-version prague --optimize --optimize-runs 200'
```
