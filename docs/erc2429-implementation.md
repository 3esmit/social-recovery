# ERC-2429 implementation notes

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

The requester gives guardians the partial reveal and withholds the execute hash until execution. The EIP's multiproof diagram binds each guardian identifier to its weight. Guardians approve the same **call** with a digest specific to each identifier. The flat `approveHash` follows the “Approve Hash” section. The Status implementation hashes the last three fields together before hashing them with the identifier. The EIP-191 version 0 digest follows the EIP's Solidity snippet where the surrounding prose gives conflicting fields. It uses the actual `block.chainid`. The Status helper returns zero. [Hash and tree builders](../test/utils/RecoveryHelper.sol)

## Configuration and approvals

- `setup(publicHash, setupDelay)` acts on the calling account. Zero is reserved for an empty set. The first setup activates immediately and emits `Activated(account)`. Subsequent setups create a pending replacement and emit `SetupRequested(account, activationTime)`. The **active** delay protects the change. Submitting another pending replacement restarts that delay. The historical contract restricts when a pending replacement can be overwritten.
- `used(account, publicHash)` records a commitment at setup, including proposals later cancelled or replaced. Scoping the historical global guard to the account prevents another account from reserving its commitment.
- Anyone can call `activate(account)` once `block.timestamp - pending.timestamp >= active.setupDelay`, including at equality. Only the account can call `cancelSetup()` while a replacement is pending. Cancellation clears it and emits `SetupRequested(account, 0)`. These rules correct the historical timing checks. A nonzero commitment identifies a pending set even at timestamp zero. If the absolute deadline exceeds `uint256`, the event reports its maximum value. The elapsed-time check still enforces the full delay.
- `approve(approveHash, ensNode)` records consent from the caller. A relayer instead calls `approvePreSigned(signer, approveHash, ensNode, signature)` using the signer-first order from the EIP interface. A zero node selects the wallet address. For ENS, approval requires a nonzero resolver whose `addr(ensNode)` equals the signer at approval time. The committed identifier remains the namehash. Both methods set `approved[leafHash][approveHash]` and emit `Approved(approveHash, leafHash)`.
- A signer must be nonzero. For addresses with code, the contract tries the current ERC-1271 `isValidSignature(bytes32,bytes)` with `signingHash` (magic `0x1626ba7e`), then the historical `isValidSignature(bytes,bytes)` with the same 32 raw digest bytes (magic `0x20c13b0b`). Each static call must return at least one ABI word with the matching right-padded magic value. A revert, short return, or incorrect word fails that check. ECDSA remains available for all signers, including EIP-7702 delegated accounts. It requires 65-byte `r || s || v`, a low `s` under EIP-2, `v` of 27 or 28, and recovery of the expected nonzero address. [Signature checks](../src/libraries/ECDSA.sol)

## Ordered multiproofs

`execute(executeHash, merkleRoot, calldest, callData, leafHashes, proofs, indexes)` uses the EIP's `uint256[] indexes`. The historical implementation uses sorted pairs and a Boolean flag queue. Here, `leafHashes` is a flat `bytes32[]` of alternating `leafHash, weight` pairs. Hash each pair into one tree leaf before assigning indexes.

1. Put the `L` disclosed tree leaves first, then the `P` proof nodes, in the supplied order. Require `L >= 1` and `L + P <= 256`. This bounds each submitted proof independently of the total number of guardians in the address book.
2. Read exactly `L + P - 1` pairs from `indexes`. Each pair selects two distinct, already available, unused values. Consume both and append `H(left || right)` at the next free index. Left and right order matters.
3. Compare the final value with `merkleRoot`. The pair count and single-use rule require every initial value and intermediate node to contribute to that root. They prevent a detached leaf from contributing weight. For one leaf and no proof nodes, the index list is empty and the leaf itself must equal the root.

In the EIP example, the four tree leaves in order are `A, B, C, D`. Guardians `A` and `C` approve. Start with `[A, C, B, D]`, where `B` and `D` are proof nodes. The index pairs `[0,2, 1,3, 4,5]` append `H(A || B)` at 4, `H(C || D)` at 5, then their parent at 6. The published diagram numbers the **proofs first**, so it prints `[2,0, 3,1, 4,5]` for the same tree. The implementation follows the **leaves-first** numbering in the EIP prose. The fixture builder pairs adjacent leaves in input order and promotes an unpaired final node unchanged at each level. [Original example](reference/eip-2429-original.md#multi-merkle-proofs) · [Verifier](../src/libraries/MerkleMultiProof.sol)

## Execution and account integration

The singleton opens the active commitment for `calldest`, checks and deletes **every** supplied guardian approval, checks the threshold, and verifies the proof. The threshold is `100e18`. The historical expression `100 * 10^18` evaluates as `(100 * 10) ^ 18`, or 1018. The execution loop counts down the remaining weight to zero so a large mathematical sum cannot overflow. It continues checking approvals after reaching the threshold. A repeated guardian identifier consequently fails its second approval check. Guardians can be supplied in any order consistent with the proof indexes. [Solidity operator precedence](https://docs.soliditylang.org/en/v0.5.17/miscellaneous.html#order-of-precedence-of-operators)

Before calling the account, the singleton increments `nonce[calldest]` and clears its active and pending sets. A guard rejects nested execution. The account can still call `setup` during its callback, for example to rotate its owner and register its next commitment together. The Status implementation records a failed call in the `Execution` event. Here, a failed call reverts the entire transaction, restoring approvals, nonce, and both sets. This prevents a gas-starved call from consuming the recovery. A successful call emits `Execution(calldest, true)`. Account implementations must restrict their recovery entry point to the configured singleton and revert when their recovery operation fails. [Singleton](../src/MultisigRecovery.sol) · [Example account](../test/mocks/MockAccount.sol)

The six external methods and four events retain the EIP interface. The singleton also exposes `THRESHOLD`, its immutable ENS registry, and the `active`, `pending`, `nonce`, `used`, and `approved` getters. Both configuration getters return `(publicHash, setupDelay, timestamp)`. Custom errors report failed protocol checks. [Interface](../src/interfaces/IERC2429.sol)

Stage 1a uses Solidity `0.9.0+commit.e1c1dafd`, with the optimizer enabled. The test dependency is a vendored copy of forge-std at commit `0f3a88a`, installed with `forge install --no-git`. The smoke test imports its unmodified `Vm.sol`. [Foundry configuration](../foundry.toml) · [Pinned forge-std source](https://github.com/foundry-rs/forge-std/tree/0f3a88a9538104c733032f353a1b29d91efc727d)

The EIP leaves singleton deployment bytecode unspecified. Stage 1a supplies a locally deployable contract whose constructor takes the target chain's ENS registry. Password entry, recovery URLs, and delivery of requests belong to the client.
