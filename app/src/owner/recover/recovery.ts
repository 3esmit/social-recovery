import { getAddress, isAddress, isAddressEqual, zeroAddress, zeroHash, type Hex } from 'viem'
import type { RecoveryBackend } from '../../backends/types'
import { encodeRecoverCalldata } from '../../core/calldata'
import { leafHash, publicHash, treeLeaf } from '../../core/encoding'
import type { KitGuardian, RecoveryKit } from '../../core/kit'
import { multiProof, verifyMultiProof } from '../../core/merkle'
import {
  decodeRequestFragment, encodeRequestFragment, parseApprovalRequest, pastedFragment,
  type ApprovalRequest, type ApprovalResponse,
} from '../../core/payloads'
import { THRESHOLD } from '../../core/weights'

export class RecoveryNotice extends Error {}

export interface OpenKit {
  kit: RecoveryKit
  reveal: Hex
  commitment: Hex
}

export function revealFromInvitation(kit: RecoveryKit, input: string): Hex {
  let invitation: ApprovalRequest
  try {
    invitation = decodeRequestFragment(pastedFragment(input, 'request'), kit.chainId)
  } catch {
    throw new RecoveryNotice('This invitation could not be read for this network. Paste the full link you previously sent a friend for this protection.')
  }
  if (!isAddressEqual(invitation.account, kit.account) || !isAddressEqual(invitation.recoveryContract, kit.recoveryContract)) {
    throw new RecoveryNotice('This invitation belongs to another account or recovery service. Choose one sent for this kit.')
  }
  return invitation.partialReveal
}

export function unlockContext(kit: RecoveryKit, reveal: Hex): OpenKit {
  return { kit, reveal, commitment: publicHash(reveal, kit.merkleRoot) }
}

export async function checkActive(backend: RecoveryBackend, { kit, commitment }: OpenKit) {
  if (kit.chainId !== backend.deployment.chainId || !isAddressEqual(kit.recoveryContract, backend.deployment.recoveryContract)) {
    throw new RecoveryNotice('This kit belongs to another network or recovery service. Open the deployment where you set up protection.')
  }
  const state = await backend.readState(kit.account)
  if (state.nonce !== BigInt(kit.setupNonce) || state.active?.publicHash.toLowerCase() !== commitment) {
    throw new RecoveryNotice("This kit doesn't match the protection on this account. Import the latest active kit and try again.")
  }
}

export function requestFor(open: OpenKit, destination: string, label?: string, message?: string): ApprovalRequest {
  if (!isAddress(destination) || isAddressEqual(destination, zeroAddress) ||
      isAddressEqual(destination, open.kit.account) || isAddressEqual(destination, open.kit.recoveryContract)) {
    throw new RecoveryNotice('Enter the address of a wallet you control. Check it in that wallet before continuing.')
  }
  const { account, chainId, recoveryContract } = open.kit
  return parseApprovalRequest({
    v: 1, chainId, recoveryContract, account, calldest: account,
    partialReveal: open.reveal,
    calldata: encodeRecoverCalldata(getAddress(destination)),
    ...(label?.trim() && { label: label.trim() }), ...(message?.trim() && { message: message.trim() }),
  })
}

export function guardianId(guardian: KitGuardian): Hex {
  return leafHash(guardian.kind === 'address' ? guardian.address : guardian.ensNode)
}

export async function invite(backend: RecoveryBackend, req: ApprovalRequest, g: KitGuardian) {
  const suggestedSigner = g.kind === 'address' ? g.address : g.ensName ?? await backend.resolveEnsNode(g.ensNode)
  const link = new URL('/guardian', window.location.origin)
  link.hash = encodeRequestFragment(suggestedSigner ? { ...req, suggestedSigner } : req)
  return link.href
}

export function responseIndex(kit: RecoveryKit, response: ApprovalResponse) {
  return kit.guardians.findIndex(g => g.kind === 'address'
    ? response.ensNode === zeroHash && isAddressEqual(response.signer, g.address)
    : g.ensNode === response.ensNode)
}

export function proofFor(kit: RecoveryKit, selected: boolean[]) {
  const pairs = kit.guardians.map(g => ({ leafHash: guardianId(g), weight: BigInt(g.weight) }))
  const guardians = pairs.filter((_, i) => selected[i])
  if (guardians.reduce((sum, g) => sum + g.weight, 0n) < THRESHOLD) {
    throw new RecoveryNotice('The selected friends need at least 100 points. Select another approval or ask more friends.')
  }
  const leaves = pairs.map(g => treeLeaf(g.leafHash, g.weight))
  let proof: ReturnType<typeof multiProof>
  try {
    proof = multiProof(leaves, selected)
  } catch {
    throw new RecoveryNotice('These approvals exceed the proof size limit. Try selecting fewer friends or another group that reaches 100 points.')
  }
  if (!verifyMultiProof(kit.merkleRoot, leaves.filter((_, i) => selected[i]), proof.proofs, proof.indexes)) {
    throw new RecoveryNotice('The selected friends could not be verified. Check your kit and choose your approvals again.')
  }
  return { guardians, ...proof }
}

/** Bound concurrent calls even when an imported address book has thousands of entries. */
export async function mapBatches<T, U>(items: readonly T[], action: (item: T, i: number) => Promise<U>, current: () => boolean) {
  const result: U[] = []
  for (let offset = 0; offset < items.length; offset += 8) {
    if (!current()) throw new Error('Request closed')
    result.push(...await Promise.all(items.slice(offset, offset + 8).map((item, i) => action(item, offset + i))))
  }
  return result
}
