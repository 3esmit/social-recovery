import type { Address, Hash, Hex } from 'viem';

/** A receipt or wallet replacement established that the requested transaction did not take effect. */
export class TransactionNotAppliedError extends Error {}

export interface RecoveryDeployment {
  readonly chainId: number;
  readonly recoveryContract: Address;
}

/** Carry the chain and singleton from the validated kit/request through to every write. */
export interface RecoveryContext extends RecoveryDeployment {
  readonly account: Address;
}

export interface RecoverySet {
  publicHash: Hex;
  setupDelay: bigint;
  timestamp: bigint;
}

export interface RecoveryState {
  active: RecoverySet | null;
  pending: RecoverySet | null;
  nonce: bigint;
  pendingActivatesAt: bigint | null;
  blockTimestamp: bigint;
}

/** Required public fields of a guardian invitation. */
export interface ApprovalCall extends RecoveryContext {
  readonly calldest: Address;
  readonly calldata: Hex;
  readonly partialReveal: Hex;
}

export interface ApprovalIdentity {
  readonly signer: Address;
  readonly ensNode: Hex;
}

export interface SigningPayload extends ApprovalIdentity {
  leafHash: Hex;
  approveHash: Hex;
  /** Exact digest for raw EIP-191 v0 signing. personal_sign introduces an incompatible prefix. */
  signingHash: Hex;
}

export interface SignedApproval extends RecoveryContext, ApprovalIdentity {
  readonly approveHash: Hex;
  readonly signature: Hex;
}

export interface RecoveryExecution {
  executeHash: Hex;
  merkleRoot: Hex;
  calldata: Hex;
  guardians: readonly { leafHash: Hex; weight: bigint }[];
  proofs: readonly Hex[];
  indexes: readonly bigint[];
}

/** Account management requires an owner-authenticated host wallet adapter. Writes return transaction hashes. */
export interface RecoveryBackend {
  readonly deployment: RecoveryDeployment;
  readonly capabilities: {
    readonly supportsOffchainSignature: boolean;
    readonly supportsEns: boolean;
  };
  readState(account: Address): Promise<RecoveryState>;
  readOwner(account: Address): Promise<Address>;
  /** Return the mined hash, including a fee-only replacement. Reject reverts and cancellations. */
  waitForSuccess(hash: Hash): Promise<Hash>;
  setup(context: RecoveryContext, publicHash: Hex, setupDelay: bigint): Promise<Hash>;
  activate(context: RecoveryContext): Promise<Hash>;
  cancelSetup(context: RecoveryContext): Promise<Hash>;
  resolveEns(name: string): Promise<{ node: Hex; address: Address | null }>;
  resolveEnsNode(node: Hex): Promise<Address | null>;
  signingPayload(request: ApprovalCall, guardian: ApprovalIdentity): Promise<SigningPayload>;
  isApproved(request: ApprovalCall, guardian: ApprovalIdentity): Promise<boolean>;
  /** A recorded ENS approval remains valid if the resolver changes after approval. */
  isApprovedForLeaf(request: ApprovalCall, guardianLeafHash: Hex): Promise<boolean>;
  approve(request: ApprovalCall, guardian: ApprovalIdentity): Promise<Hash>;
  approvePreSigned(request: ApprovalCall, response: SignedApproval): Promise<Hash>;
  /** Simulate admission of the exact response using the deployment's signature and ENS rules. */
  verifyPreSigned(request: ApprovalCall, response: SignedApproval): Promise<void>;
  execute(context: RecoveryContext, execution: RecoveryExecution): Promise<Hash>;
}
