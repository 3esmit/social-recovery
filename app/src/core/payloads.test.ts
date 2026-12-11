import { describe, expect, it } from 'vitest'
import { getAddress, namehash, zeroAddress, zeroHash, type Hex } from 'viem'
import { approveHash, leafHash } from './encoding'
import {
  decodeRequestFragment, decodeResponseFragment, encodeRequestFragment, encodeResponseFragment,
  matchApprovalResponse, MAX_FRAGMENT_LENGTH, parseApprovalRequest, parseApprovalResponse,
  type ApprovalRequest, type ApprovalResponse,
} from './payloads'

const account = '0x52908400098527886e0f7030069857d2e4169ee7' as const
const recoveryContract = '0x1111111111111111111111111111111111111111' as const
const signer = '0x3333333333333333333333333333333333333333' as const
const chainId = 31337
const request: ApprovalRequest = {
  v: 1, chainId, recoveryContract, account, calldest: account,
  calldata: '0x1234', partialReveal: zeroHash,
}
const signature: ApprovalResponse = {
  v: 1, chainId, recoveryContract, account, signer, ensNode: zeroHash, method: 'signature',
  approveHash: approveHash(leafHash(signer), request.partialReveal, request.calldest, request.calldata),
  signature: '0x1234',
}

function untrusted(json: string): string {
  return '#request=' + Buffer.from(json, 'utf8').toString('base64url')
}

describe('guardian approval fragments', () => {
  it('keeps bytes in the fragment, normalizes checksum and ENS, and strips control and bidi text', () => {
    const hash = encodeRequestFragment({
      ...request, suggestedSigner: 'CAROL.eth', label: 'a\u0000b\u2066c',
      message: 'Résumé 「続き」\n\u202E <hi>',
    })
    const url = new URL(hash, 'https://demo.invalid/')
    expect(url.search).toBe('')
    expect(url.pathname).toBe('/')
    expect(url.hash).toMatch(/^#request=[\w-]+$/)
    expect(decodeRequestFragment(url.hash, chainId)).toEqual({
      ...request, account: getAddress(account), calldest: getAddress(account),
      suggestedSigner: 'carol.eth', label: 'abc', message: 'Résumé 「続き」 <hi>',
    })
  })

  it('rejects whole URLs, query parameters, bad framing, duplicate fields, non-UTF-8 and oversize input', () => {
    const hash = encodeRequestFragment(request)
    for (const invalid of [
      'https://demo.invalid/' + hash, hash.replace('#', '?'), hash + '=', hash.replace('#request', '#response'),
      '#request=_w', '#request=AB', untrusted('{'), untrusted('null'), untrusted('[]'),
      untrusted(JSON.stringify(request).replace('"v":1', '"v":2,"\\u0076":1')),
      '#request=' + 'A'.repeat(MAX_FRAGMENT_LENGTH),
    ]) expect(() => decodeRequestFragment(invalid, chainId)).toThrow()
  })

  it.each(['guardians', 'weights', 'root', 'merkleRoot', 'executeHash', 'password', 'url'])(
    'rejects extra request field %s on import', (extra) => {
      expect(() => decodeRequestFragment(untrusted(JSON.stringify({ ...request, [extra]: 'secret' })), chainId)).toThrow()
    },
  )

  it('rejects malformed fields and a destination different from the displayed account', () => {
    for (const invalid of [
      { v: 2 }, { chainId: '31337' }, { chainId: 1.1 }, { chainId: -1 }, { chainId: Number.MAX_SAFE_INTEGER + 1 },
      { recoveryContract: '0x1' }, { account: zeroAddress }, { calldest: recoveryContract },
      { partialReveal: '0x1234' }, { calldata: 'abcd' }, { calldata: '0xffg0' }, { calldata: '0xf' },
      { label: 5 }, { label: 'a'.repeat(121) }, { message: 'x'.repeat(513) }, { suggestedSigner: 'https://bad.invalid/' },
      { suggestedSigner: '0x1234' }, { suggestedSigner: 'c\u202Earol.eth' },
    ]) expect(() => parseApprovalRequest({ ...request, ...invalid })).toThrow()
    expect(() => encodeRequestFragment({ ...request, calldata: ('0x' + 'ff'.repeat(3500)) as Hex })).toThrow(/too large/)
    expect(() => decodeRequestFragment(encodeRequestFragment(request), 1)).toThrow(/chain 31337, expected chain 1/)
  })

  it('requires exactly the evidence for the stated response method and checks chain', () => {
    const receipt = { ...request, method: 'onchain' }
    expect(() => parseApprovalResponse(receipt)).toThrow()
    const onchain = { ...signature, method: 'onchain' as const, txHash: zeroHash }
    const { signature: omitted, ...onchainOnly } = onchain
    expect(omitted).toBe(signature.signature)
    for (const value of [onchainOnly, signature]) {
      const hash = encodeResponseFragment(value)
      expect(decodeResponseFragment(hash, chainId)).toEqual({ ...value, account: getAddress(account) })
      expect(() => decodeResponseFragment(hash, 1)).toThrow(/Chain mismatch/)
    }
    for (const invalid of [
      onchain, { ...signature, txHash: zeroHash }, { ...signature, signature: null },
      { ...signature, approveHash: '0xef' }, { ...signature, signer: zeroAddress },
      { ...signature, ensNode: '0x' }, { ...signature, method: 'other' }, { ...onchainOnly, txHash: '0x3e' },
    ]) expect(() => parseApprovalResponse(invalid)).toThrow()
  })

  it('recomputes the guardian-bound hash before returning a matching response', () => {
    expect(() => matchApprovalResponse(request, signature)).not.toThrow()
    const ensNode = namehash('carol.eth')
    const approval = approveHash(leafHash(ensNode), request.partialReveal, account, request.calldata)
    expect(() => matchApprovalResponse(request, { ...signature, ensNode, approveHash: approval })).not.toThrow()
    for (const changes of [
      { signer: account }, { ensNode }, { account: signer }, { recoveryContract: signer }, { chainId: 1 },
    ]) expect(() => matchApprovalResponse(request, { ...signature, ...changes })).toThrow()
    expect(() => matchApprovalResponse({ ...request, calldata: '0xff' }, signature)).toThrow(/hash/)
  })
})
