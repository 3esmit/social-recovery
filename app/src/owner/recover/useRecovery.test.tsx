// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAddress, toHex, zeroAddress, zeroHash, type Hex } from 'viem'
import vector from '../../../../test/vectors/erc2429-ui.json'
import type { ApprovalCall, RecoveryBackend, RecoveryState, SignedApproval } from '../../backends/types'
import { encodeRecoverCalldata } from '../../core/calldata'
import { approveHash, executeHash, leafHash } from '../../core/encoding'
import { derivePrivateHash } from '../../core/kdf'
import { decryptKit, type RecoveryKit } from '../../core/kit'
import { decodeRequestFragment, encodeRequestFragment, encodeResponseFragment, type ApprovalRequest } from '../../core/payloads'
import { hexBytes } from '../../core/validation'
import { useRecovery } from './useRecovery'

// The shared fixture starts at user_secret_data. Stand in only for opening the encrypted
// file and deriving that known secret; keep the actual hash chain, links and proof builder.
vi.mock('../../core/kit', async (load) => ({
  ...await load<typeof import('../../core/kit')>(), decryptKit: vi.fn(),
}))
vi.mock('../../core/kdf', async (load) => ({
  ...await load<typeof import('../../core/kdf')>(), derivePrivateHash: vi.fn(),
}))

vi.mock('../../core/encoding', async (load) => {
  const encoding = await load<typeof import('../../core/encoding')>()
  return { ...encoding, executeHash: vi.fn(encoding.executeHash) }
})

const word = (value: string) => hexBytes(value, 'fixture hash', 32)
const context = {
  chainId: vector.chainId,
  recoveryContract: getAddress(vector.recoveryContract),
  account: getAddress(vector.account),
}
const kit: RecoveryKit = {
  ...context, v: 1, setupNonce: vector.setupNonce, partialReveal: word(vector.partialReveal), merkleRoot: word(vector.merkleRoot),
  createdAt: '2026-12-11T00:00:00.000Z',
  kdf: { algorithm: 'argon2id', version: 19, memoryKiB: 19456, iterations: 2, parallelism: 1,
    salt: '0x000102030405060708090a0b0c0d0e0f', outputBytes: 32 },
  guardians: vector.guardians.map((g, i) => g.ensName
    ? { kind: 'ens', ensNode: word(g.ensNode), ensName: g.ensName, label: 'Carol', weight: g.weight }
    : { kind: 'address', address: getAddress(g.address), label: ['Alice', 'Bob'][i], weight: g.weight }),
}

const recipient = getAddress(vector.newOwner)
const carol = vector.guardians[vector.signature.guardianIndex]
const response = {
  ...context, v: 1, method: 'signature', signer: getAddress(carol.address), ensNode: word(carol.ensNode),
  approveHash: word(carol.approveHash), signature: hexBytes(vector.signature.bytes, 'fixture signature'),
} as const

const previousInvitation: ApprovalRequest = {
  ...context, v: 1, calldest: context.account, partialReveal: word(vector.partialReveal),
  calldata: encodeRecoverCalldata(getAddress(carol.address)), suggestedSigner: 'carol.eth',
}

beforeEach(() => {
  vi.mocked(decryptKit).mockClear().mockResolvedValue(kit)
  vi.mocked(executeHash).mockClear()
  vi.mocked(derivePrivateHash).mockResolvedValue(word(vector.privateHash))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const approveTx = toHex(49, { size: 32 })
const executeTx = toHex(50, { size: 32 })

function fixture() {
  const state: RecoveryState = {
    active: { publicHash: word(vector.publicHash), timestamp: 1n, setupDelay: 0n },
    pending: null, pendingActivatesAt: null, nonce: 0n, blockTimestamp: 1n,
  }
  const recorded = new Set<Hex>([word(vector.guardians[0].approveHash)])
  let owner = getAddress(vector.guardians[1].address)
  const at = async (req: ApprovalCall, id: Hex) =>
    recorded.has(approveHash(id, req.partialReveal, req.calldest, req.calldata))

  const backend = {
    deployment: context, capabilities: { supportsEns: true, supportsOffchainSignature: true },
    readState: vi.fn(async () => state),
    readOwner: vi.fn(async () => owner),
    isApprovedForLeaf: vi.fn(at),
    resolveEnsNode: vi.fn(async () => getAddress(carol.address)),
    resolveEns: vi.fn(async () => ({ node: word(carol.ensNode), address: getAddress(carol.address) })),
    verifyPreSigned: vi.fn(async (_req: ApprovalCall, signed: SignedApproval) => {
      if (signed.signature !== response.signature) throw new Error('Invalid signature.')
    }),
    approvePreSigned: vi.fn(async () => approveTx),
    execute: vi.fn<RecoveryBackend['execute']>().mockResolvedValue(executeTx),
    waitForSuccess: vi.fn(async (tx: Hex) => {
      if (tx === approveTx) recorded.add(response.approveHash)
      if (tx === executeTx) {
        owner = recipient
        recorded.clear() // The singleton consumes all supplied approvals on execution.
        state.active = null
        state.nonce = 1n
      }
      return tx
    }),
    isApproved: vi.fn<RecoveryBackend['isApproved']>(async (req, guardian) =>
      at(req, leafHash(guardian.ensNode === zeroHash ? guardian.signer : guardian.ensNode))),
    setup: vi.fn(), activate: vi.fn(), cancelSetup: vi.fn(), signingPayload: vi.fn(), approve: vi.fn(),
  }
  const { result } = renderHook(() => useRecovery(backend))
  async function start() {
    await act(async () => { expect(await result.current.unlock('encrypted fixture', 'a private password')).toBe(true) })
    await act(async () => { expect(await result.current.start(recipient)).toBe(true) })
    await waitFor(() => expect(result.current.rows[0]?.status).toBe('onchain'))
  }
  async function openOlderKit() {
    const olderKit = { ...kit }
    delete olderKit.partialReveal
    vi.mocked(decryptKit).mockResolvedValueOnce(olderKit)
    await act(async () => { expect(await result.current.unlock('older encrypted kit', 'a private password')).toBe(true) })
    expect(result.current.needsInvitation).toBe(true)
    expect(result.current.unlocked).toBeNull()
    expect(result.current.request).toBeNull()
    expect(executeHash).not.toHaveBeenCalled()
  }
  return { backend, state, recorded, result, start, openOlderKit }
}

describe('owner recovery', () => {
  it.each(['root', 'nonce'] as const)('rejects an unlocked kit for a stale active %s', async (mismatch) => {
    const { backend, state, result } = fixture()
    if (mismatch === 'nonce') state.nonce = 1n
    else state.active = { publicHash: toHex(5, { size: 32 }), timestamp: 0n, setupDelay: 0n }
    await act(async () => { expect(await result.current.unlock('old kit', 'a private password')).toBe(false) })
    expect(result.current.unlocked).toBeNull()
    expect(result.current.request).toBeNull()
    expect(result.current.error).toMatch(/kit.*match|match.*kit/i)
    expect(executeHash).not.toHaveBeenCalled()
    expect(backend.execute).not.toHaveBeenCalled()
  })

  it.each([
    ['missing', ''],
    ['malformed', '#request=invalid!'],
    ['another chain', encodeRequestFragment({ ...previousInvitation, chainId: context.chainId + 1 })],
    ['another account', encodeRequestFragment({ ...previousInvitation, account: recipient, calldest: recipient })],
    ['another deployment', encodeRequestFragment({ ...previousInvitation, recoveryContract: recipient })],
    ['a different partial reveal', encodeRequestFragment({ ...previousInvitation, partialReveal: zeroHash })],
    ['a stale nonce', encodeRequestFragment(previousInvitation)],
  ])('rejects an older kit invitation (%s)', async (scenario, input) => {
    const { state, result, openOlderKit } = fixture()
    await openOlderKit()
    if (scenario === 'a stale nonce') state.nonce += 1n
    await act(async () => { expect(await result.current.restoreInvitation(input)).toBe(false) })
    expect(result.current.error).toBeTruthy()
    expect(result.current.needsInvitation).toBe(true)
    expect(result.current.unlocked).toBeNull()
    expect(result.current.request).toBeNull()
    expect(executeHash).not.toHaveBeenCalled()
  })

  it('requires unlocking an older kit again after closing it while waiting for an invitation', async () => {
    const { result, openOlderKit } = fixture()
    await openOlderKit()
    act(() => result.current.reset())
    await act(async () => { expect(await result.current.restoreInvitation(encodeRequestFragment(previousInvitation))).toBe(false) })
    expect(result.current.needsInvitation).toBe(false)
    expect(result.current.unlocked).toBeNull()
    expect(executeHash).not.toHaveBeenCalled()
  })

  it('uses a previous invitation to open an older kit and collects fresh approvals for the chosen wallet', async () => {
    const { result, openOlderKit } = fixture()
    await openOlderKit()
    const link = 'https://example.test/guardian' + encodeRequestFragment(previousInvitation)
    await act(async () => { expect(await result.current.restoreInvitation(link)).toBe(true) })
    expect(result.current.needsInvitation).toBe(false)
    expect(decryptKit).toHaveBeenCalledOnce()
    await act(async () => { expect(await result.current.start(recipient)).toBe(true) })
    expect(result.current.request?.calldata).toBe(vector.calldata)
    expect(result.current.request?.partialReveal).toBe(vector.partialReveal)
    await act(async () => { expect(await result.current.collect(encodeResponseFragment(response))).toBe(true) })
    expect(result.current.rows[2].status).toBe('signature')
    expect(executeHash).not.toHaveBeenCalled()
  })

  it('rejects an unusable destination before creating any invitation', async () => {
    const { result } = fixture()
    await act(async () => { expect(await result.current.unlock('encrypted fixture', 'a private password')).toBe(true) })
    for (const invalid of [zeroAddress, context.account, context.recoveryContract, vector.guardians[1].address]) {
      await act(async () => { expect(await result.current.start(invalid)).toBe(false) })
      expect(result.current.request).toBeNull()
      expect(result.current.rows).toEqual([])
    }
  })

  it('sends each friend a separate, roster-free request and discards old responses after a destination change', async () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem')
    const push = vi.spyOn(history, 'pushState')
    const replace = vi.spyOn(history, 'replaceState')
    const { result, start, backend } = fixture()
    await start()
    expect(storage).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(location.href).not.toContain('a private password')
    const invitations = result.current.rows.map(({ invitation }) =>
      decodeRequestFragment(new URL(invitation, window.location.origin).hash, context.chainId))
    expect(invitations.map(r => r.suggestedSigner)).toEqual([
      getAddress(vector.guardians[0].address), getAddress(vector.guardians[1].address), 'carol.eth',
    ])
    for (const req of invitations) {
      expect(req.partialReveal).toBe(vector.partialReveal)
      expect(req.calldata).toBe(vector.calldata)
      for (const key of ['guardians', 'weights', 'merkleRoot', 'executeHash', 'password']) expect(req).not.toHaveProperty(key)
    }
    const link = encodeResponseFragment(response)
    await act(async () => { expect(await result.current.collect(link)).toBe(true) })
    act(() => result.current.editDestination())
    await act(async () => { expect(await result.current.start(getAddress(vector.guardians[0].address))).toBe(true) })
    await act(async () => { expect(await result.current.collect(link)).toBe(false) })
    expect(result.current.rows.every(row => row.status === 'waiting')).toBe(true)
    expect(backend.approvePreSigned).not.toHaveBeenCalled()
  })

  it('checks the backend before counting a supplied signature', async () => {
    const { result, start, backend } = fixture()
    await start()
    await act(async () => {
      expect(await result.current.collect(encodeResponseFragment({ ...response, signature: '0x0000' }))).toBe(false)
    })
    expect(backend.verifyPreSigned).toHaveBeenCalledOnce()
    expect(result.current.rows[2].status).toBe('waiting')
    expect(backend.execute).not.toHaveBeenCalled()
  })

  it('does not count an onchain response until that friend actually approved the request', async () => {
    const { result, start } = fixture()
    await start()
    const link = encodeResponseFragment({
      ...context, v: 1, method: 'onchain', txHash: approveTx,
      signer: response.signer, ensNode: response.ensNode, approveHash: response.approveHash,
    })
    await act(async () => { expect(await result.current.collect(link)).toBe(false) })
    expect(result.current.rows[2].status).toBe('waiting')
  })

  it('checks the active commitment again before relaying or executing', async () => {
    const { backend, state, result, start } = fixture()
    await start()
    await act(async () => { expect(await result.current.collect(encodeResponseFragment(response))).toBe(true) })
    state.active = null
    await act(async () => { expect(await result.current.execute()).toBe(false) })
    expect(backend.execute).not.toHaveBeenCalled()
    expect(backend.approvePreSigned).not.toHaveBeenCalled()
  })

  it('waits for signature receipts before deriving the opening and rejects a mismatched secret before execute', async () => {
    vi.mocked(derivePrivateHash).mockResolvedValueOnce(toHex(7, { size: 32 }))
    const { backend, state, result, start } = fixture()
    await start()
    expect(result.current.request?.partialReveal).toBe(vector.partialReveal)
    await act(async () => { expect(await result.current.collect(encodeResponseFragment(response))).toBe(true) })
    expect(result.current.rows.filter(row => row.selected).map(row => row.status)).toEqual(['onchain', 'signature'])
    expect(executeHash).not.toHaveBeenCalled()

    backend.readState.mockImplementation(async () => {
      expect(executeHash).not.toHaveBeenCalled()
      return state
    })
    backend.approvePreSigned.mockImplementationOnce(async () => {
      expect(executeHash).not.toHaveBeenCalled()
      return approveTx
    })
    const confirm = backend.waitForSuccess.getMockImplementation()!
    backend.waitForSuccess.mockImplementationOnce(async tx => {
      expect(executeHash).not.toHaveBeenCalled()
      return confirm(tx)
    })
    await act(async () => { expect(await result.current.execute()).toBe(false) })
    expect(result.current.error).toMatch(/kit/i)
    expect(backend.approvePreSigned).toHaveBeenCalledOnce()
    expect(backend.waitForSuccess).toHaveBeenCalledWith(approveTx)
    expect(executeHash).toHaveBeenCalledOnce()
    expect(backend.execute).not.toHaveBeenCalled()
  })

  it('resumes the existing final transaction after a temporary receipt lookup failure', async () => {
    const { backend, recorded, result, start } = fixture()
    recorded.add(response.approveHash)
    await start()
    await waitFor(() => expect(result.current.rows[2].status).toBe('onchain'))
    const confirm = backend.waitForSuccess.getMockImplementation()!
    backend.waitForSuccess.mockImplementationOnce(async hash => {
      await confirm(hash) // The chain mined it before the RPC connection failed.
      throw new Error('Network unavailable.')
    })
    await act(async () => { expect(await result.current.execute()).toBe(false) })
    expect(backend.execute).toHaveBeenCalledOnce()
    await act(async () => { await result.current.refresh() })
    expect(result.current.rows.every(row => row.status === 'waiting')).toBe(true)
    expect(result.current.awaitingExecution).toBe(true)
    await act(async () => { expect(await result.current.execute()).toBe(true) })
    expect(backend.execute).toHaveBeenCalledOnce()
    expect(backend.waitForSuccess).toHaveBeenCalledTimes(2)
    expect(backend.approvePreSigned).not.toHaveBeenCalled()
  })

  it('retries after a mined signature relay and submits the exact ordered proof for the selected friends', async () => {
    const { result, start, backend } = fixture()
    await start()
    await act(async () => {
      expect(await result.current.collect(encodeResponseFragment(response))).toBe(true)
    })
    expect(result.current.rows[2].status).toBe('signature')
    expect(executeHash).not.toHaveBeenCalled()
    act(() => result.current.select(2, false))
    await act(async () => { expect(await result.current.execute()).toBe(false) })
    expect(backend.approvePreSigned).not.toHaveBeenCalled()
    act(() => result.current.select(2, true))
    backend.execute.mockRejectedValueOnce(new Error('Wallet rejected the execution.'))
    await act(async () => { expect(await result.current.execute()).toBe(false) })
    expect(backend.approvePreSigned).toHaveBeenCalledOnce()
    expect(backend.waitForSuccess).toHaveBeenCalledWith(approveTx)
    await act(async () => { expect(await result.current.execute()).toBe(true) })
    expect(backend.approvePreSigned).toHaveBeenCalledOnce()
    expect(backend.waitForSuccess).toHaveBeenCalledWith(executeTx)
    expect(backend.execute).toHaveBeenLastCalledWith(expect.objectContaining(context), {
      executeHash: vector.executeHash, merkleRoot: vector.merkleRoot, calldata: vector.calldata,
      guardians: [vector.guardians[0], carol].map(g => ({ leafHash: g.leafHash, weight: BigInt(g.weight) })),
      proofs: vector.multiproof.proofs, indexes: vector.multiproof.indexes.map(BigInt),
    })
    expect(result.current.finished).toBe(true)
  })
})
