# Secret Multisig Account Recovery conformance

The canonical [Test Cases](eip-secret-recovery.md#test-cases) section contains 15 behavioral cases and nine published byte values. The tables follow their order in the specification. Forge exercises the executor, host and verifiers. Noir exercises the private witness constraints. Python supplies an independent oracle for client operations such as password derivation, enrollment validation and authenticated kit encryption.

## Behavioral cases

| EIP case | Named tests and assertions | Status |
| --- | --- | --- |
| 1. Bootstrap delay | `testBootstrapCannotScheduleUntilActivation` checks admission before activation. `testInstallWaitsUntilExactActivationSecond` checks the pending state, rejection one second early and activation by a relayer at the boundary. [Policy transitions][policy-c] · [Policy boundaries][policy] | Pass |
| 2. Withdraw, repropose or reinstall | `testMatchingTupleRequiredToCancelBootstrapAndAnotherCanBeProposed`, `testUninstallDiscardsProposalAndRetainsEpochAcrossBootstrap` and `testReinstallClearsBothQueuesAndRetiresOldConsent` cover the fresh delay, retained epoch, cleared authority and replay of pre-uninstall consent. [Policy boundaries][policy] · [Policy transitions][policy-c] | Pass |
| 3. Idle replacement at nonce zero | `testIdleReplacementAtNonceZeroRetiresGenuineConsent` checks the old request across proposal and activation. The replacement preserves the numeric nonce and changes the epoch. [Policy transitions][policy-c] | Pass |
| 4. Coexisting policy and recovery queues | `testScheduledRecoverySurvivesProposalReplacementAndWithdrawal`, `testVetoRequiresExactDigestAndPreservesProposalAndConsumedNonce` and `testRecoveryBlocksMatureProposalUntilPermissionlessExpiryAfterWindow` cover both operation orders, edits to the proposal, the original recovery window and explicit expiry. [Policy transitions][policy-c] · [Queue][queue] | Pass |
| 5. Invalidation, veto and expiry | `testReproposingSameCandidateRestartsDelayAndKeepsActiveNonce` checks idle invalidation. `testVetoRequiresExactDigestAndPreservesProposalAndConsumedNonce` rejects invalidation while queued. It and `testRecoveryBlocksMatureProposalUntilPermissionlessExpiryAfterWindow` check that veto and expiry preserve the consumed nonce and candidate. [Policy boundaries][policy] · [Queue][queue] | Pass |
| 6. Two relayers submit the main scenario | `testTwoRelayersRaceAtEpochSevenNonceTwoInEitherOrder` checks that one admission advances epoch 7 nonce 2 to nonce 3. Finalization rotates the owner, installs the signed successor at epoch 8 nonce 0 and clears both queues. [Real-proof lifecycle][real-life] | Pass |
| 7. Signed domain and request substitutions | `testChainBindsBothSignaturesAndProof`, `testModuleBindsBothSignaturesAndProof`, `testAccountBindsBothSignaturesAndProof`, `testEpochBindsBothSignaturesAndProof` and `testNonceBindsBothSignaturesAndProof` cover context changes. `testRequestFieldsBindBothSignaturesAndProof` covers the new owner, successor commitment, salt and deadline. [Consent binding][consent] | Pass |
| 8. Signer uniqueness, order, kind and limit | `duplicate_address_across_kinds`, `duplicate_slot_with_distinct_addresses`, `reverse_order_with_valid_openings`, `unknown_kind` and `seventeenth_signer` reject the corresponding witness changes. `testRejectsZeroSignerUnknownKindDuplicateAndUnorderedBatch` and `testRejectsEmptyAndOversizedBatch` check batch admission. The Python enrollment check `check_large_policy` rejects a threshold one point above the largest 16 weights. [Noir witness cases][noir] · [Admission][admission] · [Enrollment oracle][python] | Pass |
| 9. Every credited row opens and the submitted quorum meets the threshold | `missing_path_on_second_row`, `wrong_path_side`, `changed_sibling_on_second_row`, `claimed_weight_must_be_opened`, `detached_third_row_cannot_add_weight`, `fifteen_maximum_weights_short_by_one` and `changed_signer_digest` exercise the private statement. `testTamperedPublicLimbCannotVerifyOrSchedule` checks the real verifier and unchanged queue after rejection. [Noir witness cases][noir] · [Quorum limits][quorum] · [Real verifier][real] | Pass |
| 10. Canonical kind-0 signatures | `testRejectsHighSBadVAndCompactSignatures`, `testRejectsScalarsOutsideSecp256k1Range` and `testRejectsSignatureRecoveredToDifferentKey` cover the signature encoding, scalar bounds, failed recovery and mismatch with the submitted signer. [Admission][admission] · [Consent binding][consent] | Pass |
| 11. Kind-1 wallet validity at admission | `testFinalizationHonorsAdmittedContractWalletConsentAfterOwnerChange` changes the wallet authority after a successful admission. `testLegacyOnlyContractWalletCannotAuthorizeKindOne` and `testRejectsMalformedERC1271ResultsAndWalletRevert` cover the legacy ABI, reverts, magic, padding and short or long responses. [Consent binding][consent] · [Admission][admission] | Pass |
| 12. Verifier return format | `testRejectsFalseNoncanonicalShortLongAndRevertingVerifier` checks each failure leaves the nonce and queue untouched. `testGenuineProofVerifies` exercises the successful call to the generated verifier. [Admission][admission] · [Real verifier][real] | Pass |
| 13. Inclusive admission deadline | `testAcceptsConsentAtItsInclusiveDeadline`, `testAdmissionOneSecondPastDeadlineDoesNotConsumeNonce` and `testFinalizeAtOpeningAfterAdmissionDeadlineRotatesSignedPolicy` cover both adjacent seconds and successful finalization after the consent deadline. [Admission][admission] · [Policy transitions][policy-c] · [Finalization][final] | Pass |
| 14. Inclusive execution window and checked arithmetic | `testFinalizeAtOpeningAfterAdmissionDeadlineRotatesSignedPolicy`, `testFinalizeAtLastSecond`, `testFinalizeAfterWindowLeavesBothQueuesIntact` and `testRecoveryBlocksMatureProposalUntilPermissionlessExpiryAfterWindow` check endpoints and adjacent seconds. `testUnrepresentableExecutionWindowLeavesNonceAndQueueUnchanged`, `testNonceExhaustionRejectsInvalidationAndAdmission` and `testEpochExhaustionRejectsProposalAndAdmission` check overflow rejection. [Finalization][final] · [Queue][queue] · [Policy transitions][policy-c] | Pass |
| 15. Atomic host failure and retry | `testHostRevertBubblesAndRetryKeepsOriginalWindow`, `testHostOutOfGasPreservesWindowAndRetry`, `testWrongOwnerReadbackRollsBackOwnerPolicyAndBothQueues` and `testLostInstallationAfterHostCallRollsBackOwnerPolicyAndBothQueues` cover host failure, gas exhaustion and postconditions. The tests check owner, epoch, nonce, active policy, both queues and retry within the original window. The gas-exhaustion test also checks that the module emits neither recovery finalization nor policy adoption on failure. [Finalization][final] | Pass |

## Published byte values

The shared vector retains the EIP's chain-1 illustration, including its Unicode password and fixed example addresses. The published illustration supplies no signing key for its example EOA. The UI vector uses synthetic proof and signature bytes to exercise call encoding. The executable race uses signable local identities at slots 17 and 3, weights 3 and 5, threshold 8, epoch 7 and nonce 2. A genuine proof binds those local addresses and chain ID. [Shared UI vector](../../test/vectors/smr-ui.json) · [Python generator](../reference/smr_ui_vectors.py) · [Executable race fixture](../../test/fixtures/smr-recovery-race.json)

| EIP expected field | Forge test | Status |
| --- | --- | --- |
| `master` | `testSharedKeysTreeAndSuccessorCommitment` | Pass |
| `root` | `testSharedKeysTreeAndSuccessorCommitment` | Pass |
| `commitment` | `testSharedKeysTreeAndSuccessorCommitment` | Pass |
| `request.nextCommitment` | `testSharedKeysTreeAndSuccessorCommitment` | Pass |
| `eip712.digest` | `testSharedConsentSignerHashTagAndLimbs` | Pass |
| `signersHash` | `testSharedConsentSignerHashTagAndLimbs` | Pass |
| `tag` | `testSharedConsentSignerHashTagAndLimbs` | Pass |
| `replacementWithoutRecovery.oldApprovalDigest` | `testSharedReplacementDigestsAtNonceZero` | Pass |
| `replacementWithoutRecovery.epochOnlyDigestControl` | `testSharedReplacementDigestsAtNonceZero` | Pass |

Python derives the master key with Argon2id and authenticates the SMR1 ciphertext. Forge uses the recorded master to compute policy and backup keys. `testSharedKitEnvelopeAndRecoveryCalldata` checks the kit framing and both Solidity call encodings. The Noir test `published_reference_quorum` verifies the openings for the exact published policy. [Shared Forge tests][ui] · [Noir witness cases][noir]

## Quorum bounds and repeated recoveries

`testOneGuardianSchedulesAndFinalizesWithGenuineProof` and `testSixteenOrderedGuardiansScheduleAndFinalizeWithGenuineMixedProof` exercise the smallest and largest batches on the real verifier. `testRestoredSuccessorKitAuthorizesSecondRecoveryWithFreshProof` executes a second recovery under the policy activated by the first. The public fixtures already contain their proofs, so a Forge run needs only the Solidity artifacts. [Real-proof lifecycle][real-life] · [Fixture generator](../../scripts/regenerate-smr-proof-fixture.py)

`invariant_lifecycleMatchesModelForBothAccounts` compares the executor with an independent model across generated action sequences. `testModelTracksReplayWindowAndUninstallAcrossEpochs` also exercises these transitions in a deterministic sequence. [Lifecycle invariant](../../test/smr/LifecycleInvariant.t.sol)

## Run the matrix

Run from the repository root with the [proof tools and reference dependencies](../../circuits/recovery/README.md#build-and-test) installed.

```sh
forge test --match-path 'test/smr/*.t.sol'
.tools/bin/nargo --program-dir circuits/recovery test --deny-warnings
python3 -B docs/reference/vectors.py | diff -u docs/reference/vectors.json -
python3 -B docs/reference/smr_ui_vectors.py | diff -u test/vectors/smr-ui.json -
python3 -B scripts/regenerate-smr-proof-fixture.py --case all --check
forge snapshot --check
```

The fixture check compares the deterministic inputs and verifies each stored proof with the native verifier. To generate fresh randomized proofs for all five fixtures, run `python3 -B scripts/regenerate-smr-proof-fixture.py --case all`.

[policy-c]: ../../test/smr/PolicyConformance.t.sol
[policy]: ../../test/smr/Policy.t.sol
[queue]: ../../test/smr/Queue.t.sol
[final]: ../../test/smr/Finalize.t.sol
[real]: ../../test/smr/RealProof.t.sol
[real-life]: ../../test/smr/RealLifecycle.t.sol
[consent]: ../../test/smr/ConsentConformance.t.sol
[admission]: ../../test/smr/Admission.t.sol
[ui]: ../../test/smr/UiVectors.t.sol
[python]: ../reference/vectors.py
[noir]: ../../circuits/recovery/src/tests.nr
[quorum]: ../../circuits/recovery/src/quorum_tests.nr
