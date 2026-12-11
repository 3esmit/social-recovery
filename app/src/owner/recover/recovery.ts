import { isAddressEqual } from 'viem'
import type { RecoveryBackend, RecoveryState } from '../../backends/types'
import type { Context, Policy, Recovery } from '../../core/smr/model'
import type { KitLocator, RestoredKit } from '../../core/smr/kit'
import { encodeFinalizeFragment, encodeRequestFragment, type Invitation } from '../../core/smr/payloads'

export class RecoveryNotice extends Error {}

export interface OpenProtection {
  locator: KitLocator
  restored: RestoredKit
}

export interface RequestBook {
  context: Context
  request: Recovery
  invitations: Invitation[]
  links: string[]
}

export function samePolicy(active: Policy | null, expected: Policy) {
  return active?.commitment.toLowerCase() === expected.commitment.toLowerCase()
    && active.salt.toLowerCase() === expected.salt.toLowerCase()
}

export function checkActive(state: RecoveryState, locator: KitLocator) {
  if (!state.installed || state.epoch !== locator.epoch || !samePolicy(state.active, locator)) {
    throw new RecoveryNotice('This kit doesn’t match the active protection. Check the account and network, then open its current kit and receipt.')
  }
}

export function checkAvailable(state: RecoveryState, open: OpenProtection, request?: Recovery) {
  checkActive(state, open.locator)
  if (state.queued) throw new RecoveryNotice('A recovery is already waiting. Open protection status to finish it or check when it expires.')
  if (request && (state.nonce !== request.nonce || state.blockTimestamp > request.validUntil)) {
    throw new RecoveryNotice('These invitations are no longer current. Start again to create a fresh request and collect new replies.')
  }
}

export function makeBook(open: OpenProtection, request: Recovery, label: string, message: string): RequestBook {
  const {chainId, module, account} = open.locator
  const invitations = open.restored.guardians.map(({kind, address}): Invitation => ({
    v: 2, chainId, module, request, kind, signer: address,
    ...(label && {label}), ...(message && {message}),
  }))
  const links = invitations.map(invitation => window.location.origin + '/guardian' + encodeRequestFragment(invitation))
  return {context: {chainId, module, account}, request, invitations, links}
}

export function finishFragment(context: Context, request: Recovery) {
  return encodeFinalizeFragment({v: 2, chainId: context.chainId, module: context.module, request})
}

export function statusLink(context: Context, request: Recovery) {
  return window.location.origin + '/owner/status?account=' + context.account + finishFragment(context, request)
}

export function rotated(state: RecoveryState, request: Recovery) {
  return state.installed && !state.queued && state.epoch === request.epoch + 1n
    && isAddressEqual(state.owner, request.newOwner)
    && samePolicy(state.active, {commitment: request.nextCommitment, salt: request.nextSalt})
}

export function trustedContext(b: RecoveryBackend, locator: KitLocator) {
  const d = b.deployment
  if (locator.chainId !== d.chainId || !isAddressEqual(locator.module, d.module) || !isAddressEqual(locator.account, d.account)
      || locator.manifestDigest.toLowerCase() !== d.manifestDigest.toLowerCase()) {
    throw new RecoveryNotice('This backup belongs to a different account, network or recovery module. Check the deployment and use the receipt you saved at enrollment.')
  }
  return {chainId: d.chainId, module: d.module, account: locator.account}
}

export function countPoints(weights: number[], needed: number) {
  const ordered = [...weights].sort((a, b) => b - a).slice(0,16)
  let total = 0
  for (const [index, weight] of ordered.entries()) {
    total += weight
    if (total >= needed) return index + 1
  }
  return null
}
