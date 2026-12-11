import { type Address, type Hex, zeroHash } from 'viem'
import { displayText, exactFields, hexBytes, nonzeroAddress, parseUniqueFields, positiveChainId } from '../validation'
import { recoveryDigest, type Approval, type Recovery } from './model'

/** Version 2 is the local transport format. The signed EIP-712 domain uses version "1". */
interface Domain {
  v: 2
  chainId: number
  module: Address
}

export interface FinalizePayload extends Domain {
  request: Recovery
}

export interface Invitation extends FinalizePayload {
  signer: Address
  kind: 0 | 1
  label?: string
  message?: string
}

export interface ApprovalResponse extends Domain, Approval {
  account: Address
  digest: Hex
}

export const MAX_FRAGMENT_LENGTH = 8192
const domainFields = ['v', 'chainId', 'module']
const requestFields = ['account', 'epoch', 'nonce', 'newOwner', 'nextCommitment', 'nextSalt', 'validUntil']
const finalFields = [...domainFields, 'request']
const inviteFields = [...finalFields, 'signer', 'kind', 'label', 'message']
const responseFields = [...domainFields, 'account', 'digest', 'kind', 'signer', 'signature']

function domain(data: Record<string, unknown>, expectedChainId?: number): Domain {
  if (data.v !== 2) throw new Error('Unsupported recovery link version. Ask for a new link.')
  const chainId = positiveChainId(data.chainId)
  if (expectedChainId !== undefined && chainId !== expectedChainId) {
    throw new Error(`This link is for chain ${chainId}. Open it on that network.`)
  }
  return { v: 2, chainId, module: nonzeroAddress(data.module, 'module') }
}

function kind(value: unknown): 0 | 1 {
  if (value !== 0 && value !== 1) throw new Error('Unknown wallet type. Ask for a new invitation.')
  return value
}

function u64(value: unknown, name: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) >= 1n << 64n) {
    throw new Error(`The recovery ${name} is invalid. Ask for a new link.`)
  }
  return BigInt(value)
}

function requestFromWire(value: unknown, module: Address): Recovery {
  const data = exactFields(value, requestFields)
  const account = nonzeroAddress(data.account, 'account')
  const newOwner = nonzeroAddress(data.newOwner, 'new owner')
  if (newOwner === account || newOwner === module) throw new Error('The new owner must be a different wallet.')
  const epoch = u64(data.epoch, 'epoch')
  if (epoch === 0n) throw new Error('Recovery requires an active policy.')
  const nonce = u64(data.nonce, 'nonce')
  const validUntil = data.validUntil
  if (typeof validUntil !== 'number' || !Number.isSafeInteger(validUntil) || validUntil < 0 || validUntil >= 2 ** 48) {
    throw new Error('The recovery deadline is invalid. Ask for a new invitation.')
  }
  const nextCommitment = hexBytes(data.nextCommitment, 'successor commitment', 32)
  const nextSalt = hexBytes(data.nextSalt, 'successor salt', 16)
  if (nextCommitment === zeroHash || /^0x0+$/.test(nextSalt)) throw new Error('The successor policy is missing.')
  return { account, epoch, nonce, newOwner, nextCommitment, nextSalt, validUntil }
}

function parseInvitation(value: unknown, expectedChainId?: number): Invitation {
  const data = exactFields(value, inviteFields)
  const ctx = domain(data, expectedChainId)
  return {
    ...ctx, request: requestFromWire(data.request, ctx.module),
    signer: nonzeroAddress(data.signer, 'guardian'), kind: kind(data.kind),
    ...('label' in data && { label: displayText(data.label, 'label', 120) }),
    ...('message' in data && { message: displayText(data.message, 'message', 512) }),
  }
}

function parseResponse(value: unknown, expectedChainId?: number): ApprovalResponse {
  const data = exactFields(value, responseFields)
  const ctx = domain(data, expectedChainId)
  const walletKind = kind(data.kind)
  return {
    ...ctx, kind: walletKind, account: nonzeroAddress(data.account, 'account'),
    signer: nonzeroAddress(data.signer, 'guardian'), digest: hexBytes(data.digest, 'request digest', 32),
    signature: hexBytes(data.signature, 'guardian signature', walletKind === 0 ? 65 : undefined),
  }
}

function parseFinalize(value: unknown, expectedChainId?: number): FinalizePayload {
  const data = exactFields(value, finalFields)
  const ctx = domain(data, expectedChainId)
  return { ...ctx, request: requestFromWire(data.request, ctx.module) }
}

type Route = 'request' | 'response' | 'finalize'

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fragment(route: Route, value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const prefix = '#' + route + '='
  if (prefix.length + Math.ceil(bytes.length * 4 / 3) > MAX_FRAGMENT_LENGTH) {
    throw new Error('The recovery link is too long. Shorten the message or use a smaller wallet signature.')
  }
  return prefix + base64url(bytes)
}

/** Epoch and nonce can exceed JavaScript's exact number range. Always serialize them as decimal strings. */
function wire<T extends FinalizePayload>(value: T) {
  const { epoch, nonce } = value.request
  if (typeof epoch !== 'bigint' || typeof nonce !== 'bigint') throw new Error('The recovery counters must be integers.')
  return { ...value, request: { ...value.request, epoch: epoch.toString(), nonce: nonce.toString() } }
}

/** A pasted URL is data. Ignore its origin and path and never fetch it. */
function read(input: string, route: Route): unknown {
  if (typeof input !== 'string' || input.length > MAX_FRAGMENT_LENGTH + 2048) throw new Error('The recovery link is too long.')
  let text = input.trim()
  if (/^https?:\/\//i.test(text)) {
    text = new URL(text).hash
    if (!text) throw new Error('The link needs a recovery payload in its fragment.')
  }
  if (text.startsWith('{')) {
    const json = new TextEncoder().encode(text)
    if (Math.ceil(json.length * 4 / 3) + route.length + 2 > MAX_FRAGMENT_LENGTH) throw new Error('The recovery data is too long.')
    return parseUniqueFields(text)
  }
  const prefix = route + '='
  if (text.startsWith('#')) {
    if (!text.startsWith('#' + prefix)) throw new Error('This link belongs to a different recovery step.')
    text = text.slice(1)
  }
  if (text.startsWith(prefix)) text = text.slice(prefix.length)
  if (text.length + prefix.length + 1 > MAX_FRAGMENT_LENGTH || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new Error('The recovery link is too long or incomplete. Copy the full link and try again.')
  }
  const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
  if (base64url(bytes) !== text) throw new Error('Invalid recovery link encoding.')
  return parseUniqueFields(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
}

export function encodeRequestFragment(value: Invitation): string {
  return fragment('request', wire(parseInvitation(wire(value))))
}
export function decodeRequestFragment(input: string, expectedChainId?: number): Invitation {
  return parseInvitation(read(input, 'request'), expectedChainId)
}
export function encodeResponseFragment(value: ApprovalResponse): string {
  return fragment('response', parseResponse(value))
}
export function decodeResponseFragment(input: string, expectedChainId?: number): ApprovalResponse {
  return parseResponse(read(input, 'response'), expectedChainId)
}
export function encodeFinalizeFragment(value: FinalizePayload): string {
  return fragment('finalize', wire(parseFinalize(wire(value))))
}
export function decodeFinalizeFragment(input: string, expectedChainId?: number): FinalizePayload {
  return parseFinalize(read(input, 'finalize'), expectedChainId)
}

/** Check routing and the pinned identity before verifying this signature with the backend. */
export function matchApprovalResponse(invitation: Invitation, response: ApprovalResponse): void {
  const invite = parseInvitation(wire(invitation))
  const reply = parseResponse(response, invite.chainId)
  if (reply.module !== invite.module || reply.account !== invite.request.account ||
      reply.kind !== invite.kind || reply.signer !== invite.signer ||
      reply.digest !== recoveryDigest(invite.chainId, invite.module, invite.request)) {
    throw new Error('This reply does not match the invitation. Check the friend, network and recovery request.')
  }
}
