import type { Address, Hash, Hex } from 'viem'
import type { Approval, Context, Policy, Recovery } from '../core/smr/model'

export class TransactionNotAppliedError extends Error {}
export type RecoveryContext = Context

/** Deployment addresses and verifier identities taken from the authenticated deployment manifest. */
export interface RecoveryDeployment extends Context {
  ens: Address
  adapter: Address
  generatedVerifier: Address
  moduleCodeHash: Hex
  hostCodeHash: Hex
  adapterCodeHash: Hex
  generatedVerifierCodeHash: Hex
  verificationKeyId: Hex
  manifestDigest: Hex
}

export interface PendingPolicy {
  targetEpoch: bigint
  candidate: Policy
  activateAfter: number
}

export interface RecoveryState {
  installed: boolean
  owner: Address
  active: Policy | null
  epoch: bigint
  nonce: bigint
  pendingPolicy: PendingPolicy | null
  queued: { digest: Hex; executeAfter: number; executeUntil: number } | null
  delay: number
  verifier: Address
  blockTimestamp: number
}

/** Every action takes the context of the kit or invitation which authorized it. */
export interface RecoveryBackend {
  readonly deployment: RecoveryDeployment
  readonly canAdvanceLocalTime: boolean
  readState(account: Address): Promise<RecoveryState>
  readOwner(account: Address): Promise<Address>
  lookupQueuedRequest(context: Context, digest: Hex): Promise<Recovery | null>
  /** Authenticate deployed code and verifier bindings against the digest in the separate enrollment receipt. */
  verifyDeployment(context: Context, trustedManifestDigest: Hex): Promise<void>
  waitForSuccess(hash: Hash): Promise<Hash>
  install(context: Context, policy: Policy): Promise<Hash>
  replacePolicy(context: Context, policy: Policy): Promise<Hash>
  uninstall(context: Context): Promise<Hash>
  activatePolicy(context: Context, proposal: PendingPolicy): Promise<Hash>
  cancelPolicyChange(context: Context, proposal: PendingPolicy): Promise<Hash>
  invalidateApprovals(context: Context): Promise<Hash>
  veto(context: Context, digest: Hex): Promise<Hash>
  expire(context: Context, digest: Hex): Promise<Hash>
  resolveEns(name: string): Promise<{ node: Hex; address: Address | null }>
  /** The selected wallet signs the public EIP-712 request with its native signing flow. */
  signApproval(context: Context, request: Recovery): Promise<Hex>
  verifyApproval(context: Context, request: Recovery, approval: Approval): Promise<void>
  confirmNewOwner(context: Context, request: Recovery): Promise<void>
  schedule(context: Context, request: Recovery, approvals: readonly Approval[], tag: Hex, proof: Hex): Promise<Hash>
  finalize(context: Context, request: Recovery): Promise<Hash>
  advanceLocalTime(context: Context, seconds: number): Promise<void>
}
