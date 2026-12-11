// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getAddress, hexToBytes, toHex, type Hex } from 'viem'
import vector from '../../../../test/vectors/smr-ui.json'
import type { RecoveryBackend, RecoveryState } from '../../backends/types'
import { createSuccessorKit, parseKit, restoreKit, serializeKit, serializeLocator, type KitLocator } from '../../core/smr/kit'
import { recoveryDigest, type Approval } from '../../core/smr/model'
import { decodeFinalizeFragment, encodeResponseFragment } from '../../core/smr/payloads'
import { proveRecovery } from '../../core/smr/prover'
import { hexBytes } from '../../core/validation'
import { useRecovery } from './useRecovery'

vi.mock('../../core/smr/prover', async load => ({
  ...await load<typeof import('../../core/smr/prover')>(), proveRecovery: vi.fn(),
}))
vi.mock('../../core/smr/kit', async load => ({
  ...await load<typeof import('../../core/smr/kit')>(), restoreKit: vi.fn(), createSuccessorKit: vi.fn(),
}))

const hex = (input: string) => hexBytes(input, 'test vector')
const newOwner = getAddress(vector.request.newOwner)
const context = { chainId: vector.chainId, module: getAddress(vector.module), account: getAddress(vector.account) }
const manifestDigest = toHex(19, { size: 32 })
const epoch = BigInt(vector.epoch)
const policy = { commitment: hex(vector.commitment), salt: hex(vector.salt) }
const locator: KitLocator = { v: 2, ...context, ...policy, epoch, manifestDigest, kitDigest: hex(vector.kit.envelopeSha256) }
const receipt = serializeLocator(locator)
const envelope = hexToBytes(hex(vector.kit.envelope))
const kitText = serializeKit({locator, envelope})
const guardians = vector.guardians.map(g => ({
  slot: g.slot, address: getAddress(g.address), kind: g.kind === 0 ? 0 as const : 1 as const,
  weight: g.weight, blind: hex(g.blind),
}))
const nextPolicy = { commitment: hex(vector.request.nextCommitment), salt: hex(vector.request.nextSalt) }
const approvals: Approval[] = vector.approvals.map(a => ({
  kind: a.kind === 0 ? 0 : 1, signer: getAddress(a.signer), signature: hex(a.signature),
}))
const digest = hex(vector.eip712.digest)
const proof = hex(vector.proof)
const tx = toHex(111, { size: 32 })
const timestamp = vector.request.validUntil - 7 * 86400

beforeEach(() => {
  // The kit and circuit suites exercise the KDF and proof engine separately. These
  // stand-ins preserve the shared fixture's exact public request and private openings.
  vi.mocked(restoreKit).mockReset().mockResolvedValue({
    context: { ...context, epoch, manifestDigest }, guardians, key: hex(vector.key), root: hex(vector.root),
    threshold: vector.threshold, scope: hex(vector.scope),
  })
  vi.mocked(createSuccessorKit).mockReset().mockResolvedValue({
    locator: { ...locator, ...nextPolicy, epoch: epoch + 1n }, policy: nextPolicy, envelope,
  })
  vi.mocked(proveRecovery).mockReset().mockResolvedValue(proof)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); history.replaceState(null, '', '/') })

async function action(work: () => Promise<boolean>, expected = true) {
  await act(async () => { expect(await work()).toBe(expected) })
}

function setup() {
  const state: RecoveryState = {
    installed: true, owner: getAddress('0x5555555555555555555555555555555555555555'),
    active: policy, epoch, nonce: BigInt(vector.request.nonce), pendingPolicy: null, queued: null,
    delay: 100, verifier: context.module, blockTimestamp: timestamp,
  }
  const backend = {
    deployment: { ...context, adapter: context.module, ens: context.module, generatedVerifier: context.module, manifestDigest,
      verificationKeyId: manifestDigest, adapterCodeHash: manifestDigest, generatedVerifierCodeHash: manifestDigest,
      moduleCodeHash: manifestDigest, hostCodeHash: manifestDigest },
    canAdvanceLocalTime: true, readState: vi.fn(async () => ({...state})),
    verifyDeployment: vi.fn<RecoveryBackend['verifyDeployment']>().mockResolvedValue(undefined),
    verifyApproval: vi.fn<RecoveryBackend['verifyApproval']>().mockResolvedValue(undefined),
    confirmNewOwner: vi.fn<RecoveryBackend['confirmNewOwner']>().mockResolvedValue(undefined),
    schedule: vi.fn<RecoveryBackend['schedule']>(async (context, request) => {
      state.nonce++
      const executeAfter = state.blockTimestamp + state.delay
      state.queued = { digest: recoveryDigest(context.chainId, context.module, request), executeAfter, executeUntil: executeAfter + 604800 }
      return tx
    }),
    advanceLocalTime: vi.fn<RecoveryBackend['advanceLocalTime']>(async (_, seconds) => { state.blockTimestamp += seconds }),
    finalize: vi.fn<RecoveryBackend['finalize']>(async (_, request) => {
      state.epoch++; state.nonce = 0n; state.owner = request.newOwner
      state.active = { salt: request.nextSalt, commitment: request.nextCommitment }; state.queued = null
      return tx
    }),
    expire: vi.fn<RecoveryBackend['expire']>(async () => { state.queued = null; return tx }),
    waitForSuccess: vi.fn<RecoveryBackend['waitForSuccess']>(async hash => hash),
    activatePolicy: vi.fn(), cancelPolicyChange: vi.fn(), install: vi.fn(), invalidateApprovals: vi.fn(),
    lookupQueuedRequest: vi.fn(), readOwner: vi.fn(), replacePolicy: vi.fn(), resolveEns: vi.fn(), signApproval: vi.fn(),
    uninstall: vi.fn(), veto: vi.fn(),
  } satisfies RecoveryBackend
  const { result } = renderHook(() => useRecovery(backend))
  const flow = () => result.current
  const unlock = () => action(() => flow().unlock(kitText, receipt, vector.password))
  const prepare = () => action(() => flow().prepare(newOwner, 'a fresh recovery password', 'Pat', 'Please call me.'))
  const gather = async () => {
    await unlock()
    await prepare()
    await action(() => flow().invite())
  }
  const reply = (approval: Approval, id: Hex = digest) => encodeResponseFragment({ ...context, v: 2, digest: id, ...approval })
  const collect = async () => {
    await gather()
    for (const approval of [...approvals].reverse()) await action(() => flow().collect(reply(approval)))
  }
  return {state, backend, flow, unlock, prepare, gather, reply, collect}
}

it('checks independent receipt, manifest and active epoch before private key derivation', async () => {
  const { backend, state, flow } = setup()
  const other = serializeLocator({ ...locator, kitDigest: tx })
  await action(() => flow().unlock(kitText, other, vector.password), false)
  expect(backend.verifyDeployment).not.toHaveBeenCalled()
  state.epoch++
  await action(() => flow().unlock(envelope, receipt, vector.password), false)
  expect(backend.verifyDeployment).toHaveBeenCalledWith(context, manifestDigest)
  expect(restoreKit).not.toHaveBeenCalled()
  state.epoch--
  backend.verifyDeployment.mockRejectedValueOnce(new Error('Wrong runtime'))
  await action(() => flow().unlock(envelope, receipt, vector.password), false)
  expect(flow().open).toBeNull()
  expect(restoreKit).not.toHaveBeenCalled()
  await action(() => flow().unlock(envelope, receipt, vector.password))
  expect(flow().open?.restored.root).toBe(vector.root)
})

it('requires proof of new-owner control and a verified successor before invitation creation', async () => {
  const { flow, backend, unlock, state } = setup()
  await unlock()
  await action(() => flow().prepare(state.owner, 'new password', '', ''), false)
  expect(createSuccessorKit).not.toHaveBeenCalled()
  backend.confirmNewOwner.mockRejectedValueOnce(new Error('Wallet declined'))
  await action(() => flow().prepare(newOwner, 'new password', '', ''), false)
  expect(flow().prepared).toBeNull()
  expect(flow().book).toBeNull()
  await action(() => flow().invite(), false)
  await action(() => flow().prepare(newOwner, 'new password', '', ''))
  expect(createSuccessorKit).toHaveBeenCalledWith('new password', { ...context, epoch: epoch + 1n, manifestDigest }, flow().open!.restored)
  const successor = parseKit(flow().prepared!.kitText)
  expect(successor.locator.commitment).toBe(nextPolicy.commitment)
  expect(flow().book).toBeNull()
  state.nonce++
  await action(() => flow().invite(), false)
  expect(flow().book).toBeNull()
})

it('rejects replies for another digest, kind or guardian, and invalid wallet signatures', async () => {
  const { flow, backend, gather, reply } = setup()
  await gather()
  expect(flow().book?.invitations.map(i => [i.signer, i.kind])).toEqual(guardians.map(g => [g.address, g.kind]))
  await action(() => flow().collect(reply(approvals[0], tx)), false)
  await action(() => flow().collect(reply({...approvals[0], signer: newOwner})), false)
  await action(() => flow().collect(reply({...approvals[0], kind: 1})), false)
  expect(backend.verifyApproval).not.toHaveBeenCalled()
  backend.verifyApproval.mockRejectedValueOnce(new Error('Invalid contract signature'))
  await action(() => flow().collect(reply(approvals[1])), false)
  expect(flow().replies).toEqual({})
})

it('rechecks deployment, consent and weight before proving, then checks state again before sending', async () => {
  const { flow, backend, collect, state } = setup()
  await collect()
  const [index] = Object.keys(flow().replies)
  act(() => flow().select(Number(index), false))
  await action(() => flow().schedule(), false)
  expect(proveRecovery).not.toHaveBeenCalled()
  act(() => flow().select(Number(index), true))
  backend.verifyDeployment.mockRejectedValueOnce(new Error('Verifier changed'))
  await action(() => flow().schedule(), false)
  backend.verifyApproval.mockRejectedValueOnce(new Error('Wallet no longer approves'))
  await action(() => flow().schedule(), false)
  expect(proveRecovery).not.toHaveBeenCalled()
  vi.mocked(proveRecovery).mockImplementationOnce(async () => { state.nonce++; return proof })
  await action(() => flow().schedule(), false)
  expect(backend.schedule).not.toHaveBeenCalled()
  expect(flow().book).toBeTruthy()
})

it('sorts signed replies, proves the shared limbs, drops private data and finalizes after the delay', async () => {
  const { backend, flow, collect, state } = setup()
  await collect()
  await action(() => flow().schedule())
  expect(proveRecovery).toHaveBeenCalledWith(expect.objectContaining({ limbs: vector.publicInputsDecimal }), manifestDigest,
    expect.any(Function), expect.any(AbortSignal), context.chainId)
  const witness = vi.mocked(proveRecovery).mock.calls[0][0]
  expect(witness.key.every(byte => byte === 0)).toBe(true)
  expect(witness.count).toBe(0)
  expect(witness.rows.every(row => row.blind.every(byte => byte === 0))).toBe(true)
  const scheduled = flow().scheduled!
  expect(backend.schedule).toHaveBeenCalledWith(context, scheduled.request, approvals, vector.tag, proof)
  expect(scheduled.digest).toBe(digest)
  expect(flow().open).toBeNull()
  expect(flow().book).toBeNull()
  expect(flow().replies).toEqual({})
  expect(decodeFinalizeFragment(location.hash)).toEqual({v: 2, chainId: context.chainId, module: context.module, request: scheduled.request})
  await action(() => flow().complete(), false)
  expect(backend.finalize).not.toHaveBeenCalled()
  await action(() => flow().advance())
  expect(backend.advanceLocalTime).toHaveBeenCalledWith(context, state.delay)
  backend.finalize.mockRejectedValueOnce(new Error('Host reverted'))
  await action(() => flow().complete(), false)
  expect(state.queued?.digest).toBe(digest)
  await action(() => flow().complete())
  expect(flow().state).toMatchObject({ owner: newOwner, epoch: epoch + 1n, nonce: 0n, active: nextPolicy, queued: null })
})

it('retries an ambiguous scheduling receipt without re-proving or resending', async () => {
  const { backend, flow, collect } = setup()
  await collect()
  backend.waitForSuccess.mockRejectedValueOnce(new Error('RPC unavailable'))
  await action(() => flow().schedule(), false)
  expect(flow().confirming).toBe(true)
  await action(() => flow().schedule())
  expect(backend.schedule).toHaveBeenCalledOnce()
  expect(proveRecovery).toHaveBeenCalledOnce()
  expect(backend.waitForSuccess).toHaveBeenCalledTimes(2)
})

it('allows permissionless expiry only after the last execution second', async () => {
  const { backend, flow, collect, state } = setup()
  await collect()
  await action(() => flow().schedule())
  state.blockTimestamp = state.queued!.executeUntil
  await action(() => flow().complete(true), false)
  expect(backend.expire).not.toHaveBeenCalled()
  state.blockTimestamp++
  await action(() => flow().complete(), false)
  await action(() => flow().complete(true))
  expect(backend.expire).toHaveBeenCalledWith(context, digest)
  expect(flow().state).toMatchObject({ epoch, owner: state.owner, active: policy, queued: null })
})

it('lets only the current owner cancel the exact scheduled recovery', async () => {
  const { backend, flow, collect, state } = setup()
  await collect()
  await action(() => flow().schedule())
  await action(() => flow().cancel(newOwner), false)
  expect(backend.veto).not.toHaveBeenCalled()
  const scheduled = state.queued!
  state.queued = { ...scheduled, digest: tx }
  await action(() => flow().cancel(state.owner), false)
  expect(backend.veto).not.toHaveBeenCalled()

  state.queued = scheduled
  backend.veto.mockImplementationOnce(async () => { state.queued = null; return tx })
  await action(() => flow().cancel(state.owner))
  expect(backend.veto).toHaveBeenCalledExactlyOnceWith(context, digest)
  expect(backend.waitForSuccess).toHaveBeenLastCalledWith(tx)
  expect(flow().state).toMatchObject({ owner: state.owner, active: policy, epoch, queued: null })
})

it('cancels the in-browser proof without submitting or discarding collected signatures', async () => {
  const { backend, flow, collect } = setup()
  await collect()
  vi.mocked(proveRecovery).mockImplementationOnce((_, __, ___, signal) => new Promise((resolve, reject) => {
    if (!signal) return resolve(proof)
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  let scheduled: Promise<boolean>
  act(() => { scheduled = flow().schedule() })
  await waitFor(() => expect(flow().proving).toBe(true))
  await act(async () => {
    flow().cancelProof()
    expect(await scheduled).toBe(false)
  })
  expect(flow().proving).toBe(false)
  expect(backend.schedule).not.toHaveBeenCalled()
  expect(Object.values(flow().replies)).toHaveLength(approvals.length)
  await action(() => flow().schedule())
  expect(backend.schedule).toHaveBeenCalledOnce()
})
