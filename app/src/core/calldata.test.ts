import { encodeFunctionData, getAddress, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { decodeRecoveryCalldata, recoveryCallsAbi } from './calldata'

const owner = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
const commitment = `0x${'ee'.repeat(32)}` as const
const recover = encodeFunctionData({ abi: recoveryCallsAbi, functionName: 'recover', args: [owner] })

describe('recovery calldata', () => {
  it('shows the new owner for a canonical recover call', () => {
    expect(decodeRecoveryCalldata(recover)).toMatchObject({
      kind: 'recover',
      newOwner: owner,
      summary: expect.stringContaining(owner),
    })
  })

  it('describes the new commitment and preserves the exact future setup delay', () => {
    const delay = 2n ** 100n
    const calldata = encodeFunctionData({
      abi: recoveryCallsAbi,
      functionName: 'recoverAndSetup',
      args: [owner, commitment, delay],
    })
    const result = decodeRecoveryCalldata(calldata)
    expect(result).toMatchObject({
      kind: 'recoverAndSetup',
      newOwner: owner,
      publicHash: commitment,
      setupDelay: delay,
      summary: expect.stringContaining(`${delay} seconds`),
    })
  })

  it.each([
    '0x',
    '0xdeadbeef',
    recover.slice(0, -2) as Hex,
    `${recover}00`,
    `0x${recover.slice(2, 10)}ff${recover.slice(12)}`,
  ] as const)('keeps unknown or noncanonical bytes only in the raw-data disclosure', (calldata) => {
    const result = decodeRecoveryCalldata(calldata)
    expect(result).toEqual({
      kind: 'unknown',
      warning: expect.stringContaining('Warning'),
      details: { rawHex: calldata },
    })
    if (result.kind === 'unknown') expect(result.warning).not.toContain(calldata)
  })

  it.each(['0x123', '0x<script>'] as const)('does not expose invalid input as raw hex', (calldata) => {
    expect(decodeRecoveryCalldata(calldata)).toMatchObject({ kind: 'unknown', details: null })
  })
})
