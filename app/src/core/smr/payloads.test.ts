import { describe, expect, it } from 'vitest'
import { getAddress, zeroAddress, zeroHash, type Address, type Hex } from 'viem'
import { recoveryDigest } from './model'
import {
  decodeFinalizeFragment, decodeRequestFragment, decodeResponseFragment, encodeFinalizeFragment,
  encodeRequestFragment, encodeResponseFragment, matchApprovalResponse, MAX_FRAGMENT_LENGTH,
  type ApprovalResponse, type Invitation,
} from './payloads'

const account = getAddress('0x52908400098527886e0f7030069857d2e4169ee7')
const module = '0x1111111111111111111111111111111111111111'
const signer = '0x2222222222222222222222222222222222222222'
const newOwner = '0x3333333333333333333333333333333333333333'
const digestBytes = ('0x' + 'ab'.repeat(32)) as Hex
const invitation: Invitation = {
  v: 2, module, chainId: 31337, signer, kind: 0,
  request: {
    account, epoch: 9007199254740993n, nonce: (1n << 64n) - 2n,
    newOwner, nextCommitment: digestBytes, nextSalt: '0x0102030405060708090a0b0c0d0e0f10', validUntil: 1800000000,
  },
}
const response: ApprovalResponse = {
  v: 2, module, chainId: 31337, signer, kind: 0, account,
  digest: recoveryDigest(31337, module, invitation.request), signature: ('0x' + 'ab'.repeat(65)) as Hex,
}
const final = { v: 2 as const, chainId: invitation.chainId, module: invitation.module, request: invitation.request }
const wire = {
  ...invitation, request: { ...invitation.request, epoch: invitation.request.epoch.toString(), nonce: invitation.request.nonce.toString() },
}

describe('successor recovery links', () => {
  it('round-trips all EIP-712 fields, including counters beyond Number precision, across paste forms', () => {
    const link = encodeRequestFragment(invitation)
    const encoded = link.slice('#request='.length)
    expect(link).toMatch(/^#request=[A-Za-z0-9_-]+$/)
    for (const input of [link, 'request=' + encoded, encoded, 'https://untrusted.example/path' + link, JSON.stringify(wire)]) {
      expect(decodeRequestFragment(input, 31337)).toEqual(invitation)
    }
    expect(() => decodeRequestFragment(link, 1)).toThrow(/chain 31337/)
    expect(() => decodeRequestFragment('https://example.test/?request=' + encoded)).toThrow()
  })

  it('preserves plain text, strips control characters and normalizes the pinned address', () => {
    const markup = '<img src=x onerror=alert(1)>'
    const parsed = decodeRequestFragment(encodeRequestFragment({
      ...invitation, signer: account.toLowerCase() as Address, message: 'Check\u202emy\ncall', label: markup,
    }))
    expect(parsed.signer).toBe(account)
    expect(parsed.message).toBe('Checkmycall')
    expect(parsed.label).toBe(markup)
  })

  it('rejects ambiguous, malformed, oversized and legacy links before using them', () => {
    const json = JSON.stringify(wire)
    for (const bad of [
      json.replace('"v":2', '"v":2,"\\u0076":2'),
      json.replace('"epoch":"9007199254740993"', '"epoch":"1","epoch":"9007199254740993"'),
      JSON.stringify({ ...wire, __untrusted: true }),
      JSON.stringify({ ...wire, v: 1 }), JSON.stringify({ ...wire, signer: zeroAddress }),
      JSON.stringify({ ...wire, message: 'a'.repeat(513) }), JSON.stringify({ ...wire, kind: '1' }),
      JSON.stringify({ ...wire, request: { ...wire.request, epoch: '18446744073709551616' } }),
      ...[null, 1, '01', '-1', '+1', '1e3'].map(nonce => JSON.stringify({ ...wire, request: { ...wire.request, nonce } })),
      ...['', '0x01', zeroHash].map(nextCommitment => JSON.stringify({ ...wire, request: { ...wire.request, nextCommitment } })),
      ...[new Array(17).join('00'), '0xgg'].map(salt => JSON.stringify({ ...wire, request: { ...wire.request, nextSalt: salt } })),
      JSON.stringify({ ...wire, request: { ...wire.request, validUntil: 2 ** 48 } }),
      JSON.stringify({ ...wire, request: { ...wire.request, newOwner: module } }),
      '#response=abc', '#request=_w', '#request=AB', '#request=AA=', '#request=' + 'a'.repeat(MAX_FRAGMENT_LENGTH),
    ]) expect(() => decodeRequestFragment(bad)).toThrow()
  })

  it.each(['password', 'blinds', 'weights', 'threshold', 'root', 'key', 'guardians', 'url'])(
    'rejects %s both in the transport and in the signed data', key => {
      expect(() => decodeRequestFragment(JSON.stringify({ ...wire, [key]: 'unexpected' }))).toThrow()
      expect(() => decodeRequestFragment(JSON.stringify({ ...wire, request: { ...wire.request, [key]: 'unexpected' } }))).toThrow()
    },
  )

  it('matches replies only to the exact digest, domain, account, kind and pinned signer', () => {
    const parsed = decodeResponseFragment(encodeResponseFragment(response), 31337)
    expect(parsed).toEqual(response)
    expect(() => matchApprovalResponse(invitation, parsed)).not.toThrow()
    for (const change of [
      { account: newOwner }, { signer: newOwner }, { kind: 1 as const },
      { digest: digestBytes }, { module: signer }, { chainId: 1 },
    ] satisfies Partial<ApprovalResponse>[]) expect(() => matchApprovalResponse(invitation, { ...parsed, ...change })).toThrow()
    expect(() => matchApprovalResponse({ ...invitation, request: { ...invitation.request, nonce: 5n } }, parsed)).toThrow()
  })

  it('validates key and contract signature byte formats and rejects per-guardian transactions', () => {
    expect(() => decodeResponseFragment(JSON.stringify({ ...response, signature: '0x12' }))).toThrow()
    for (const signature of ['0x', '0xaaaa00ff'] as const) {
      const contract = { ...response, kind: 1 as const, signature }
      expect(decodeResponseFragment(encodeResponseFragment(contract))).toEqual(contract)
    }
    expect(() => decodeResponseFragment(JSON.stringify({ ...response, kind: 1, signature: 1 }))).toThrow()
    expect(() => decodeResponseFragment(JSON.stringify({ ...response, txHash: zeroHash }))).toThrow()
    expect(() => decodeResponseFragment(JSON.stringify({ ...response, signature: undefined, method: 'onchain' }))).toThrow()
    expect(() => encodeResponseFragment({ ...response, kind: 1, signature: ('0x' + '55'.repeat(4096)) as Hex })).toThrow()
  })

  it('exports only the public request for a relayer and separates its route from invitations', () => {
    const hash = encodeFinalizeFragment(final)
    expect(decodeFinalizeFragment('https://example.test/owner/status' + hash, 31337)).toEqual(final)
    expect(() => decodeFinalizeFragment(hash, 1)).toThrow()
    expect(() => decodeFinalizeFragment(encodeRequestFragment(invitation))).toThrow()
    expect(() => decodeRequestFragment(hash)).toThrow()
    expect(() => decodeFinalizeFragment(JSON.stringify(wire))).toThrow()
  })
})
