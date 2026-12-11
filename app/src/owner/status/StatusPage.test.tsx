// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toHex, type Address } from 'viem'
import { TransactionNotAppliedError, type RecoveryState } from '../../backends/types'
import { StatusPage } from './StatusPage'

const session = vi.hoisted(() => vi.fn())
vi.mock('../../session', () => ({ useAppSession: session }))

const account: Address = '0x1111111111111111111111111111111111111111'
const owner: Address = '0x2222222222222222222222222222222222222222'
const recoveryContract: Address = '0x3333333333333333333333333333333333333333'
const active = { publicHash: toHex(10, {size: 32}), setupDelay: 86400n, timestamp: 10n }
const pending = { publicHash: toHex(11, {size: 32}), setupDelay: 259200n, timestamp: 100n }
const tx = toHex(12, {size: 32})

function fixture({ canWrite = true, wallet = owner } = {}) {
  let state: RecoveryState = { active, pending, nonce: 1n, blockTimestamp: 100n, pendingActivatesAt: 86500n }
  const backend = {
    deployment: { chainId: 31337, recoveryContract },
    readState: vi.fn(async () => state),
    readOwner: vi.fn(async () => owner),
    cancelSetup: vi.fn(async () => tx),
    activate: vi.fn(async () => tx),
    waitForSuccess: vi.fn(async () => undefined),
  }
  session.mockReturnValue({ backend, account, walletAddress: wallet, walletChainId: 31337, networkName: 'Local demo', canWrite })
  return { backend, update: (changed: Partial<RecoveryState>) => { state = { ...state, ...changed } } }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
  vi.clearAllMocks()
})

it('keeps the countdown moving when the local chain has not mined another block', async () => {
  vi.useFakeTimers()
  const { backend, update } = fixture()
  update({ blockTimestamp: 86_494n })
  await act(async () => { render(<StatusPage />) })
  const activate = screen.getByRole('button', { name: 'Activate now' }) as HTMLButtonElement
  expect(activate.disabled).toBe(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
  // Re-reading the same block while polling must preserve the original time anchor.
  expect(backend.readState).toHaveBeenCalledTimes(2)
  expect(screen.getByTestId('status-countdown').textContent).toBe('1 second')
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  expect(activate.disabled).toBe(false)
})

it('loads the selected account and waits for the active delay before enabling activation', async () => {
  const { backend, update } = fixture()
  window.history.replaceState(null, '', `/owner/status?account=${owner}`)
  render(<StatusPage />)
  expect(await screen.findByText('Your account is protected')).toBeTruthy()
  expect(backend.readState).toHaveBeenCalledWith(owner)
  const activate = screen.getByRole('button', { name: 'Activate now' }) as HTMLButtonElement
  expect(activate.disabled).toBe(true)
  expect(screen.getByTestId('status-countdown').textContent).toBe('1 day')

  update({ blockTimestamp: 86500n })
  fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }))
  await waitFor(() => expect(activate.disabled).toBe(false))
  backend.waitForSuccess.mockImplementationOnce(async () => {
    update({ active: pending, pending: null, pendingActivatesAt: null })
  })
  fireEvent.click(activate)
  expect(await screen.findByText('Your new protection is active.')).toBeTruthy()
  expect(backend.activate).toHaveBeenCalledWith({ ...backend.deployment, account: owner })
  expect(backend.waitForSuccess).toHaveBeenCalledWith(tx)
  expect(await screen.findByText('3 days')).toBeTruthy()
  expect(screen.queryByText('A change is waiting')).toBeNull()
})

it('confirms cancellation, refreshes state, and retains the active protection', async () => {
  const { backend, update } = fixture()
  render(<StatusPage />)
  const cancel = await screen.findByRole('button', { name: 'Cancel change' })
  backend.waitForSuccess.mockImplementationOnce(async () => { update({ pending: null, pendingActivatesAt: null }) })
  fireEvent.click(cancel)
  expect(await screen.findByText('Change cancelled. Your current protection is still active.')).toBeTruthy()
  expect(backend.cancelSetup).toHaveBeenCalledWith({ ...backend.deployment, account })
  expect(backend.waitForSuccess).toHaveBeenCalledWith(tx)
  expect(await screen.findByText('Your account is protected')).toBeTruthy()
  expect(screen.queryByText('A change is waiting')).toBeNull()
})

it('blocks writes on a mismatched chain and gives actionable confirmation errors', async () => {
  const { backend, update } = fixture({ canWrite: false })
  update({ blockTimestamp: 86500n })
  const view = render(<StatusPage />)
  const cancel = await screen.findByRole('button', { name: 'Cancel change' }) as HTMLButtonElement
  expect(cancel.disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Activate now' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(cancel)
  expect(backend.cancelSetup).not.toHaveBeenCalled()
  session.mockReturnValue({ ...session(), canWrite: true })
  backend.waitForSuccess.mockRejectedValueOnce(new TransactionNotAppliedError('The transaction failed. Refresh the account and try again.'))
  view.rerender(<StatusPage />)
  fireEvent.click(cancel)
  expect((await screen.findByRole('alert')).textContent).toMatch(/refresh the account and try again/i)
  expect(screen.queryByTestId('status-success')).toBeNull()
  expect(screen.queryByTestId('status-confirm')).toBeNull()
})

it('resumes a delayed confirmation across wallet switches without acting on a replacement proposal', async () => {
  const { backend, update } = fixture()
  backend.waitForSuccess.mockRejectedValueOnce(new Error('Receipt unavailable'))
  const view = render(<StatusPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel change' }))
  await screen.findByRole('button', { name: 'Check transaction confirmation' })
  update({ pending: { ...pending, publicHash: toHex(13, { size: 32 }), setupDelay: 600n } })
  session.mockReturnValue({ ...session(), walletAddress: null, canWrite: false })
  view.rerender(<StatusPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }))
  expect(await screen.findByText(/after activation: 10 minutes/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Check transaction confirmation' }))
  expect(await screen.findByText(/transaction was confirmed. Review the latest/i)).toBeTruthy()
  expect(screen.queryByText(/change cancelled/i)).toBeNull()
  expect(backend.cancelSetup).toHaveBeenCalledTimes(1)
  expect(backend.waitForSuccess.mock.calls).toEqual([[tx], [tx]])
})

it('requires a fresh review when the proposal changes after the status page was opened', async () => {
  const { backend, update } = fixture()
  render(<StatusPage />)
  const cancel = await screen.findByRole('button', { name: 'Cancel change' })
  update({ pending: { ...pending, publicHash: toHex(14, { size: 32 }), setupDelay: 60n } })
  fireEvent.click(cancel)
  expect((await screen.findByRole('alert')).textContent).toMatch(/review it before continuing/i)
  expect(await screen.findByText(/after activation: 1 minute/)).toBeTruthy()
  expect(backend.cancelSetup).not.toHaveBeenCalled()
})

it('asks for a valid account when a pasted status URL contains an invalid address', async () => {
  const { backend, update } = fixture()
  update({ active: null, pending: null, pendingActivatesAt: null })
  window.history.replaceState(null, '', '/owner/status?account=wrong')
  render(<StatusPage />)
  expect(screen.getByRole('alert').textContent).toMatch(/invalid account address/i)
  expect(backend.readState).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Smart account address'), { target: { value: owner } })
  fireEvent.click(screen.getByRole('button', { name: 'Check account' }))
  expect(await screen.findByText('Protection is off')).toBeTruthy()
  expect(backend.readState).toHaveBeenCalledWith(owner)
  expect(screen.getByRole('link', { name: 'Set up protection' }).getAttribute('href'))
    .toBe(`/owner/setup?account=${owner}`)
})
