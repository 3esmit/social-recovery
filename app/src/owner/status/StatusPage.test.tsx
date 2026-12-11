// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toHex, type Address } from 'viem'
import { TransactionNotAppliedError, type RecoveryState } from '../../backends/types'
import { recoveryDigest, type Recovery } from '../../core/smr/model'
import { encodeFinalizeFragment } from '../../core/smr/payloads'
import { StatusPage } from './StatusPage'

const session = vi.hoisted(() => vi.fn())
vi.mock('../../session', () => ({ useAppSession: session }))

const account: Address = '0x1111111111111111111111111111111111111111'
const owner: Address = '0x2222222222222222222222222222222222222222'
const module: Address = '0x3333333333333333333333333333333333333333'
const newOwner: Address = '0x4444444444444444444444444444444444444444'
const context = { chainId: 31337, module, account }
const policy = (n: number) => ({ commitment: toHex(n, { size: 32 }), salt: toHex(n, { size: 16 }) })
const active = policy(1)
const proposal = { targetEpoch: 8n, candidate: policy(2), activateAfter: 100 }
const successor = policy(3)
const request: Recovery = { account, epoch: 7n, nonce: 1n, newOwner, nextCommitment: successor.commitment,
  nextSalt: successor.salt, validUntil: 80 }
const digest = recoveryDigest(context.chainId, module, request)
const queued = { digest, executeAfter: 100, executeUntil: 604900 }
const fragment = (changed = request) => encodeFinalizeFragment({ v: 2, chainId: context.chainId, module, request: changed })
const tx = toHex(10, { size: 32 })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

function fixture({ canWrite = true, wallet = owner, demo = true } = {}) {
  let state: RecoveryState = { installed: true, owner, active, epoch: 7n, nonce: 1n, pendingPolicy: proposal,
    queued: null, delay: 86400, verifier: module, blockTimestamp: 90 }
  const backend = {
    deployment: { ...context }, canAdvanceLocalTime: demo,
    readState: vi.fn(async () => state),
    lookupQueuedRequest: vi.fn(async (): Promise<Recovery | null> => request),
    advanceLocalTime: vi.fn(async () => undefined),
    cancelPolicyChange: vi.fn(async () => tx),
    activatePolicy: vi.fn(async () => tx),
    invalidateApprovals: vi.fn(async () => tx),
    veto: vi.fn(async () => tx),
    uninstall: vi.fn(async () => tx),
    finalize: vi.fn(async () => tx),
    expire: vi.fn(async () => tx),
    waitForSuccess: vi.fn(async () => undefined),
  }
  session.mockReturnValue({ backend, account, walletAddress: wallet, networkName: 'Local demo', canWrite })
  return { backend, update: (changed: Partial<RecoveryState>) => { state = { ...state, ...changed } } }
}

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.clearAllMocks()
})

it('shows the first setup as pending until anyone activates it after the local waiting period', async () => {
  const { backend, update } = fixture({ wallet: newOwner })
  update({ active: null, epoch: 0n, nonce: 0n, pendingPolicy: { ...proposal, targetEpoch: 1n } })
  render(<StatusPage />)
  await screen.findByText('Your first setup is waiting')
  expect(button('Activate now').disabled).toBe(true)
  expect(button('Cancel change').disabled).toBe(true)
  expect(screen.getByTestId('status-countdown').textContent).toMatch(/10 seconds/)
  backend.advanceLocalTime.mockImplementationOnce(async () => { update({ blockTimestamp: 100 }) })
  fireEvent.click(button('Skip waiting period (local demo only)'))
  await waitFor(() => expect(button('Activate now').disabled).toBe(false))
  expect(backend.advanceLocalTime).toHaveBeenCalledWith(context, 10)
  backend.waitForSuccess.mockImplementationOnce(async () => { update({ active: proposal.candidate, epoch: 1n, pendingPolicy: null }) })
  fireEvent.click(button('Activate now'))
  expect(await screen.findByText('Your new protection is active.')).toBeTruthy()
  expect(backend.activatePolicy).toHaveBeenCalledWith(context, { ...proposal, targetEpoch: 1n })
  expect(screen.getByTestId('status-epoch').textContent).toBe('1')
})

it('withdraws only the pending policy and keeps the queued recovery visible', async () => {
  const { backend, update } = fixture()
  update({ queued, blockTimestamp: 110, nonce: 2n })
  render(<StatusPage />)
  await screen.findByText('A recovery is waiting')
  expect(button('Activate now').disabled).toBe(true)
  expect(button('Invalidate approvals').disabled).toBe(true)
  backend.waitForSuccess.mockImplementationOnce(async () => { update({ pendingPolicy: null }) })
  fireEvent.click(button('Cancel change'))
  expect(await screen.findByText('Change cancelled. Your current protection is still active.')).toBeTruthy()
  expect(backend.cancelPolicyChange).toHaveBeenCalledWith(context, proposal)
  expect(screen.getByText('A recovery is waiting')).toBeTruthy()
})

it('invalidates the current nonce while idle and vetoes the exact queued digest', async () => {
  const { backend, update } = fixture()
  render(<StatusPage />)
  await screen.findByText('Your account is protected')
  backend.waitForSuccess.mockImplementationOnce(async () => { update({ nonce: 2n }) })
  fireEvent.click(button('Invalidate approvals'))
  await screen.findByText(/earlier approvals are invalid/i)
  expect(backend.invalidateApprovals).toHaveBeenCalledWith(context)
  update({ queued, nonce: 3n })
  fireEvent.click(button('Refresh status'))
  await screen.findByText('A recovery is waiting')
  backend.waitForSuccess.mockImplementationOnce(async () => { update({ queued: null }) })
  fireEvent.click(button('Cancel recovery'))
  await screen.findByText(/recovery cancelled/i)
  expect(backend.veto).toHaveBeenCalledWith(context, digest)
  expect(screen.getByText('A protection change is waiting')).toBeTruthy()
})

it('checks the proposed policy identity again before writing, including a restarted identical proposal', async () => {
  const { backend, update } = fixture()
  render(<StatusPage />)
  await screen.findByText('A protection change is waiting')
  update({ pendingPolicy: { ...proposal, activateAfter: 110 } })
  fireEvent.click(button('Cancel change'))
  expect((await screen.findByRole('alert')).textContent).toMatch(/status has changed/i)
  expect(backend.cancelPolicyChange).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.getByTestId('status-countdown').textContent).toMatch(/20 seconds/))
})

it('blocks writes when the wallet is on a different chain and hides demo time controls on a non-local RPC', async () => {
  const { backend } = fixture({ canWrite: false, demo: false })
  render(<StatusPage />)
  await screen.findByText('A protection change is waiting')
  expect(button('Invalidate approvals').disabled).toBe(true)
  expect(button('Cancel change').disabled).toBe(true)
  expect(screen.queryByTestId('status-skip-delay')).toBeNull()
  fireEvent.click(button('Cancel change'))
  expect(backend.cancelPolicyChange).not.toHaveBeenCalled()
})

it('resumes confirmation without sending the operation again', async () => {
  const { backend, update } = fixture()
  backend.waitForSuccess.mockRejectedValueOnce(new Error('Receipt unavailable'))
  render(<StatusPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel change' }))
  await screen.findByRole('button', { name: 'Check transaction confirmation' })
  update({ pendingPolicy: null })
  fireEvent.click(button('Check transaction confirmation'))
  await screen.findByText(/change cancelled/i)
  expect(backend.cancelPolicyChange).toHaveBeenCalledTimes(1)
  expect(backend.waitForSuccess.mock.calls).toEqual([[tx], [tx]])
})

it('allows retry after a reverted write', async () => {
  const { backend } = fixture()
  backend.waitForSuccess.mockRejectedValueOnce(new TransactionNotAppliedError('The transaction failed. Refresh the account and try again.'))
  render(<StatusPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel change' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/refresh the account/i)
  expect(screen.queryByTestId('status-confirm')).toBeNull()
  expect(button('Cancel change').disabled).toBe(false)
})

it.each([queued.executeAfter, queued.executeUntil])('finalizes the full request at the inclusive network timestamp %d as any relayer', async (time) => {
  const { backend, update } = fixture({ wallet: newOwner })
  window.history.replaceState(null, '', '/owner/status' + fragment())
  update({ queued, nonce: 2n, blockTimestamp: time })
  render(<StatusPage />)
  await screen.findByText('A recovery is waiting')
  expect(button('Finalize recovery').disabled).toBe(false)
  expect(button('Cancel recovery').disabled).toBe(true)
  expect(screen.queryByTestId('status-expire')).toBeNull()
  backend.waitForSuccess.mockImplementationOnce(async () => {
    update({ owner: newOwner, epoch: 8n, active: successor, pendingPolicy: null, queued: null, nonce: 0n })
  })
  fireEvent.click(button('Finalize recovery'))
  await screen.findByText(/recovery complete/i)
  expect(backend.finalize).toHaveBeenCalledWith(context, request)
})

it('rejects another request pasted into a matching account and can recover the exact request from the network', async () => {
  const { backend, update } = fixture()
  update({ queued, nonce: 2n, blockTimestamp: queued.executeAfter })
  render(<StatusPage />)
  await screen.findByText('A recovery is waiting')
  fireEvent.click(screen.getByText('Paste the public finish link'))
  fireEvent.change(screen.getByLabelText('Public finish link'), { target: { value: fragment({ ...request, validUntil: 81 }) } })
  fireEvent.click(button('Check finish link'))
  expect((await screen.findByRole('alert')).textContent).toMatch(/does not match/i)
  expect(button('Finalize recovery').disabled).toBe(true)
  fireEvent.click(button('Find request on the network'))
  await waitFor(() => expect(button('Finalize recovery').disabled).toBe(false))
  expect(backend.lookupQueuedRequest).toHaveBeenCalledWith(context, queued.digest)
})

it('clears a previously accepted finish link when another link opens on the same page', async () => {
  const { update } = fixture()
  update({ queued, blockTimestamp: queued.executeAfter, nonce: 2n })
  window.history.replaceState(null, '', '/owner/status' + fragment())
  render(<StatusPage />)
  await screen.findByText('A recovery is waiting')
  expect(button('Finalize recovery').disabled).toBe(false)
  act(() => {
    window.history.pushState(null, '', '/owner/status' + fragment({ ...request, nonce: 7n }))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  expect((await screen.findByRole('alert')).textContent).toMatch(/does not match/i)
  expect(button('Finalize recovery').disabled).toBe(true)
})

it('permits expiry only after the execution window has passed and leaves the candidate proposal active', async () => {
  const { backend, update } = fixture({ wallet: newOwner })
  update({ queued, nonce: 2n, blockTimestamp: queued.executeUntil + 1 })
  render(<StatusPage />)
  await screen.findByText('A recovery is waiting')
  expect(screen.queryByTestId('status-finalize')).toBeNull()
  expect(button('Activate now').disabled).toBe(true)
  backend.waitForSuccess.mockImplementationOnce(async () => { update({ queued: null }) })
  fireEvent.click(button('Clear expired recovery'))
  await screen.findByText(/expired recovery cleared/i)
  expect(backend.expire).toHaveBeenCalledWith(context, digest)
  expect(button('Activate now').disabled).toBe(false)
})

it('requests a valid account before reading from a malformed status link', async () => {
  const { backend, update } = fixture()
  update({ active: null, pendingPolicy: null })
  window.history.replaceState(null, '', '/owner/status?account=invalid')
  render(<StatusPage />)
  expect(screen.getByRole('alert').textContent).toMatch(/link is invalid/i)
  expect(backend.readState).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Smart account address'), { target: { value: account } })
  fireEvent.click(button('Check account'))
  expect(await screen.findByText('Protection is off')).toBeTruthy()
  expect(backend.readState).toHaveBeenCalledWith(account)
})

it('requires confirmation before the current owner removes the module and its pending requests', async () => {
  const { backend, update } = fixture()
  update({ queued, nonce: 2n })
  render(<StatusPage />)
  await screen.findByText('A recovery is waiting')
  fireEvent.click(screen.getByText('Uninstall recovery protection'))
  const uninstall = button('Uninstall module')
  expect(uninstall.disabled).toBe(true)
  fireEvent.click(uninstall)
  expect(backend.uninstall).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox', { name: 'I understand and want to remove recovery protection.' }))
  expect(uninstall.disabled).toBe(false)
  backend.waitForSuccess.mockImplementationOnce(async () => {
    update({ installed: false, nonce: 0n, active: null, pendingPolicy: null, queued: null })
  })
  fireEvent.click(uninstall)
  await screen.findByText('Recovery protection was uninstalled.')
  expect(backend.uninstall).toHaveBeenCalledExactlyOnceWith(context)
  expect(screen.getByText('Protection is off')).toBeTruthy()
  expect(screen.queryByTestId('status-queued')).toBeNull()
  expect(screen.queryByTestId('status-pending')).toBeNull()
})

it('keeps uninstall controls away from a connected relayer', async () => {
  const { backend } = fixture({ wallet: newOwner })
  render(<StatusPage />)
  await screen.findByText('Your account is protected')
  expect(screen.queryByText('Uninstall recovery protection')).toBeNull()
  expect(backend.uninstall).not.toHaveBeenCalled()
})
