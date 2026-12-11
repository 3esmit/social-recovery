import { zeroHash, type Address, type Hex } from 'viem'
import { normalize } from 'viem/ens'
import { approveHash, leafHash } from './encoding'
import { displayText, exactFields, hexBytes, nonzeroAddress, positiveChainId } from './validation'

export { displayText, sanitizeDisplayText } from './validation'

export const MAX_FRAGMENT_LENGTH = 8192

type Context = {
  v: 1
  chainId: number
  recoveryContract: Address
  account: Address
}

export type ApprovalRequest = Context & {
  calldest: Address
  calldata: Hex
  partialReveal: Hex
  label?: string
  message?: string
  suggestedSigner?: string
}

export type ApprovalResponse = Context & {
  approveHash: Hex
  signer: Address
  ensNode: Hex
} & (
  | { method: 'signature'; signature: Hex }
  | { method: 'onchain'; txHash: Hex }
)

const contextFields = ['v', 'chainId', 'account', 'recoveryContract']
const requestFields = [...contextFields, 'calldest', 'calldata', 'partialReveal', 'label', 'message', 'suggestedSigner']
const responseFields = [...contextFields, 'approveHash', 'signer', 'ensNode', 'method', 'signature', 'txHash']

function context(fields: Record<string, unknown>, expectedChainId?: number): Context {
  if (fields.v !== 1) throw new Error('Unsupported approval payload version.')
  const chainId = positiveChainId(fields.chainId)
  if (expectedChainId !== undefined && chainId !== positiveChainId(expectedChainId)) {
    throw new Error(`Chain mismatch: payload uses chain ${chainId}, expected chain ${expectedChainId}.`)
  }
  return {
    v: 1,
    chainId,
    recoveryContract: nonzeroAddress(fields.recoveryContract, 'recoveryContract'),
    account: nonzeroAddress(fields.account, 'account'),
  }
}

function signerHint(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 255) throw new Error('Invalid suggested signer.')
  if (/^0x/i.test(value)) return nonzeroAddress(value, 'suggestedSigner')
  if (displayText(value, 'suggestedSigner', 255) !== value) throw new Error('Invalid signer name.')
  const name = normalize(value)
  if (!name || name.split('.').some((label) => !label)) throw new Error('Invalid signer name.')
  return name
}

function payloadBytes(value: unknown, field: string): Hex {
  if (typeof value === 'string' && value.length > MAX_FRAGMENT_LENGTH) throw new Error('Approval payload too large.')
  return hexBytes(value, field)
}

export function parseApprovalRequest(value: unknown, expectedChainId?: number): ApprovalRequest {
  const fields = exactFields(value, requestFields)
  const base = context(fields, expectedChainId)
  const calldest = nonzeroAddress(fields.calldest, 'calldest')
  // ERC-2429 looks up the active recovery policy at the call destination itself.
  if (base.account !== calldest) throw new Error('The call destination must match the recovery account.')
  return {
    ...base,
    calldest,
    calldata: payloadBytes(fields.calldata, 'calldata'),
    partialReveal: hexBytes(fields.partialReveal, 'partialReveal', 32),
    ...('label' in fields && { label: displayText(fields.label, 'label', 120) }),
    ...('message' in fields && { message: displayText(fields.message, 'message', 512) }),
    ...('suggestedSigner' in fields && { suggestedSigner: signerHint(fields.suggestedSigner) }),
  }
}

export function parseApprovalResponse(value: unknown, expectedChainId?: number): ApprovalResponse {
  const fields = exactFields(value, responseFields)
  const common = {
    ...context(fields, expectedChainId),
    approveHash: hexBytes(fields.approveHash, 'approveHash', 32),
    signer: nonzeroAddress(fields.signer, 'signer'),
    ensNode: hexBytes(fields.ensNode, 'ensNode', 32),
  }
  // ERC-1271 wallets define their own signature format, including its length.
  if (fields.method === 'signature' && !('txHash' in fields)) {
    return { ...common, method: 'signature', signature: payloadBytes(fields.signature, 'signature') }
  }
  if (fields.method === 'onchain' && !('signature' in fields)) {
    return { ...common, method: 'onchain', txHash: hexBytes(fields.txHash, 'txHash', 32) }
  }
  throw new Error('Expected one approval method with its matching signature or transaction hash.')
}

/** Check request binding before consulting the backend to verify the signature or onchain approval. */
export function matchApprovalResponse(request: ApprovalRequest, response: ApprovalResponse): void {
  const req = parseApprovalRequest(request)
  const res = parseApprovalResponse(response, req.chainId)
  if (req.account !== res.account || req.recoveryContract !== res.recoveryContract) {
    throw new Error('Approval response belongs to a different account or recovery contract.')
  }
  const guardian = res.ensNode === zeroHash ? res.signer : res.ensNode
  if (approveHash(leafHash(guardian), req.partialReveal, req.calldest, req.calldata) !== res.approveHash) {
    throw new Error('Approval hash does not match this guardian and request.')
  }
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

type Route = 'request' | 'response'

/** Read a pasted link as data. Its origin, path and query are never used for navigation. */
export function pastedFragment(input: string, route: Route): string {
  if (input.length > MAX_FRAGMENT_LENGTH + 2048) throw new Error('The pasted link is too long.')
  const text = input.trim()
  if (/^https?:\/\//i.test(text)) return new URL(text).hash
  if (text.startsWith('#')) return text
  if (text.startsWith(route + '=')) return '#' + text
  if (text.startsWith('{')) {
    const bytes = new TextEncoder().encode(text)
    if (bytes.length > MAX_FRAGMENT_LENGTH) throw new Error('The pasted data is too long.')
    return '#' + route + '=' + base64url(bytes)
  }
  return '#' + route + '=' + text
}

function fragment(route: Route, value: ApprovalRequest | ApprovalResponse): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const prefix = `#${route}=`
  if (prefix.length + Math.ceil(bytes.length * 4 / 3) > MAX_FRAGMENT_LENGTH) throw new Error('Approval payload too large.')
  return prefix + base64url(bytes)
}

function readFragment(route: Route, hash: string): unknown {
  if (typeof hash !== 'string' || hash.length > MAX_FRAGMENT_LENGTH) throw new Error('Invalid or oversized approval fragment.')
  const prefix = `#${route}=`
  if (!hash.startsWith(prefix)) throw new Error(`Expected a ${route} URL fragment.`)
  const encoded = hash.slice(prefix.length)
  if (!encoded.length || /[^A-Za-z0-9_-]/.test(encoded)) throw new Error('Invalid base64url approval payload.')
  try {
    const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
    if (base64url(bytes) !== encoded) throw new Error()
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const value: unknown = JSON.parse(json)
    // Both wire schemas are flat. Reject duplicate members before passing their values to the schema.
    const seen = new Set<string>()
    for (const token of json.matchAll(/("(?:\\.|[^"\\])*")\s*(:)?/g)) {
      if (!token[2]) continue
      const key: string = JSON.parse(token[1])
      if (seen.has(key)) throw new Error()
      seen.add(key)
    }
    return value
  } catch {
    throw new Error('Invalid approval fragment encoding or JSON.')
  }
}

/** Append only to the application URL's hash. No payload field is a navigation target. */
export function encodeRequestFragment(request: ApprovalRequest): string {
  return fragment('request', parseApprovalRequest(request))
}

export function encodeResponseFragment(response: ApprovalResponse): string {
  return fragment('response', parseApprovalResponse(response))
}

export function decodeRequestFragment(hash: string, expectedChainId: number): ApprovalRequest {
  return parseApprovalRequest(readFragment('request', hash), expectedChainId)
}

export function decodeResponseFragment(hash: string, expectedChainId: number): ApprovalResponse {
  return parseApprovalResponse(readFragment('response', hash), expectedChainId)
}
