// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Address } from 'viem'
import type { RecoveryBackend, RecoveryState } from '../backends/types'
import { decodeResponseFragment, encodeRequestFragment, matchApprovalResponse, type Invitation } from '../core/smr/payloads'
import { GuardianPage } from './GuardianPage'

const chainId = 31337
const module = '0x1111111111111111111111111111111111111111'
const account = '0x2222222222222222222222222222222222222222'
const signer = '0x3333333333333333333333333333333333333333'
const newOwner = '0x4444444444444444444444444444444444444444'
const signature = `0x${'11'.repeat(32)}${'22'.repeat(32)}1b` as const
const request = { account, newOwner, validUntil: 1800000000, nonce: 2n, epoch: 7n,
  nextCommitment: `0x${'aa'.repeat(32)}`, nextSalt: `0x${'01'.repeat(16)}` } as const
const invitation: Invitation = { v: 2, chainId, module, request, signer, kind: 0 }
const state: RecoveryState = {
  installed: true, owner: account, epoch: request.epoch, nonce: request.nonce,
  active: { commitment: `0x${'33'.repeat(32)}`, salt: `0x${'22'.repeat(16)}` },
  queued: null, pendingPolicy: null, delay: 86_400, blockTimestamp: request.validUntil, verifier: module,
}
const { useAppSession } = vi.hoisted(() => ({ useAppSession: vi.fn() }))
vi.mock('../session', () => ({ useAppSession }))
afterEach(cleanup)

function session() {
  const backend = {
    deployment: { chainId, module, account },
    readState: vi.fn<RecoveryBackend['readState']>().mockResolvedValue(state),
    signApproval: vi.fn<RecoveryBackend['signApproval']>().mockResolvedValue(signature),
    verifyApproval: vi.fn<RecoveryBackend['verifyApproval']>().mockResolvedValue(undefined),
  }
  return { backend, chainId, networkName: 'Local Anvil', walletAddress: signer as Address | null, walletChainId: chainId as number | null, canWrite: true }
}
function open(fragment: string, current = session()) {
  window.history.replaceState(null, '', '/guardian' + fragment)
  useAppSession.mockReturnValue(current)
  return { ...render(<GuardianPage />), ...current }
}
const sign = () => screen.getByTestId<HTMLButtonElement>('guardian-approve-signature')
const confirm = () => fireEvent.click(screen.getByTestId('guardian-confirm-friend'))

describe('guardian invitation', () => {
  it.each([
    ['malformed', '#request=~'],
    ['oversized', '#request=' + 'A'.repeat(8193)],
    ['another network', encodeRequestFragment({ ...invitation, chainId: 1 })],
    ['another account', encodeRequestFragment({ ...invitation, request: { ...request, account: signer } })],
    ['another module', encodeRequestFragment({ ...invitation, module: signer })],
  ])('rejects a request for %s with diagnostics collapsed', (_, fragment) => {
    const { container, backend } = open(fragment)
    expect(screen.getByRole('alert').textContent).toMatch(/could not be opened/i)
    expect(container.querySelector('details')?.open).toBe(false)
    expect(screen.queryByTestId('guardian-approve-signature')).toBeNull()
    expect(backend.readState).not.toHaveBeenCalled()
  })

  it('keeps requester text inert and exposes the delay and technical fields for review', async () => {
    const label = '<img src=x onerror=alert(1)>'
    const { container } = open(encodeRequestFragment({ ...invitation, label, message: 'Call me first.' }))
    expect(screen.getByText('Message from the requester (not verified)')).toBeTruthy()
    expect(screen.getByText(label)).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
    expect(await screen.findByText('1 day')).toBeTruthy()
    expect(screen.getByText('Local Anvil (chain 31337)')).toBeTruthy()
    expect(screen.getByText(request.nextCommitment).closest('details')?.open).toBe(false)
  })

  it('opens a pasted link, requires the friend check, and returns an EIP-712 reply at the inclusive deadline', async () => {
    const { backend } = open('')
    fireEvent.change(screen.getByTestId('guardian-request-input'), { target: { value: 'https://example.test/guardian' + encodeRequestFragment(invitation) } })
    fireEvent.click(screen.getByTestId('guardian-open-request'))
    await screen.findByText('1 day')
    expect(sign().disabled).toBe(true)
    confirm()
    fireEvent.click(sign())
    const link = await screen.findByTestId<HTMLInputElement>('guardian-response')
    const reply = decodeResponseFragment(link.value, chainId)
    const context = { chainId, module, account }
    expect(backend.signApproval).toHaveBeenCalledWith(context, request)
    expect(backend.verifyApproval).toHaveBeenCalledWith(context, request, { kind: 0, signer, signature })
    expect(reply.signature).toBe(signature)
    expect(() => matchApprovalResponse(invitation, reply)).not.toThrow()
    expect(new URL(link.value).origin).toBe(window.location.origin)
    expect(screen.queryByTestId('guardian-approve-onchain')).toBeNull()
  })

  it.each(['chain', 'wallet'])('blocks an incompatible connected %s', async difference => {
    const current = session()
    if (difference === 'chain') current.walletChainId = 1
    else current.walletAddress = newOwner
    const { backend } = open(encodeRequestFragment(invitation), current)
    await screen.findByText('1 day')
    confirm()
    expect(sign().disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toMatch(/switch|different wallet/i)
    expect(backend.signApproval).not.toHaveBeenCalled()
  })

  const invalidStates: [string, Partial<RecoveryState>][] = [
    ['uninstalled', { installed: false }], ['inactive', { active: null }], ['older epoch', { epoch: 8n }],
    ['consumed nonce', { nonce: 3n }], ['expired', { blockTimestamp: request.validUntil + 1 }],
    ['already queued', { queued: { digest: request.nextCommitment, executeAfter: 1, executeUntil: 2 } }],
    ['same owner', { owner: newOwner }], ['reused successor', { active: { commitment: request.nextCommitment, salt: request.nextSalt } }],
  ]
  it.each(invalidStates)('checks chain state before signing for %s', async (_, change) => {
    const current = session()
    current.backend.readState.mockResolvedValue({ ...state, ...change })
    open(encodeRequestFragment(invitation), current)
    await screen.findByRole('alert')
    confirm()
    expect(sign().disabled).toBe(true)
    expect(current.backend.signApproval).not.toHaveBeenCalled()
  })

  it('reads the policy again before signing and discards consent invalidated while the wallet was open', async () => {
    const { backend } = open(encodeRequestFragment(invitation))
    await screen.findByText('1 day')
    backend.readState.mockResolvedValueOnce(state).mockResolvedValue({ ...state, nonce: state.nonce + 1n })
    confirm()
    fireEvent.click(sign())
    expect((await screen.findByRole('alert')).textContent).toMatch(/fresh invitation/i)
    expect(backend.signApproval).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('guardian-response')).toBeNull()
  })

  it.each(['external', 'connected'])('verifies a contract wallet result from a %s wallet against the enrolled signer and kind', async connection => {
    const current = session()
    if (connection === 'external') {
      current.walletAddress = null
      current.walletChainId = null
      current.canWrite = false
    } else {
      current.walletAddress = newOwner
    }
    const contractInvitation = { ...invitation, kind: 1 as const }
    open(encodeRequestFragment(contractInvitation), current)
    await screen.findByText('1 day')
    confirm()
    expect(screen.queryByTestId('guardian-approve-signature')).toBeNull()
    fireEvent.change(screen.getByLabelText('Signature from your smart wallet'), { target: { value: '0x001234' } })
    fireEvent.click(screen.getByTestId('guardian-import-signature'))
    const link = await screen.findByTestId<HTMLInputElement>('guardian-response')
    expect(current.backend.verifyApproval).toHaveBeenCalledWith({ chainId, module, account }, request, { kind: 1, signer, signature: '0x001234' })
    expect(() => matchApprovalResponse(contractInvitation, decodeResponseFragment(link.value))).not.toThrow()
    expect(current.backend.signApproval).not.toHaveBeenCalled()
  })

  it('keeps rejected ERC-1271 approvals out of replies', async () => {
    const current = session()
    current.backend.verifyApproval.mockRejectedValue(new Error('wallet rejected'))
    open(encodeRequestFragment({ ...invitation, kind: 1 }), current)
    await screen.findByText('1 day')
    confirm()
    fireEvent.change(screen.getByLabelText('Signature from your smart wallet'), { target: { value: '0x12' } })
    fireEvent.click(screen.getByTestId('guardian-import-signature'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/enrolled smart wallet/i))
    expect(screen.queryByTestId('guardian-response')).toBeNull()
    expect(current.backend.signApproval).not.toHaveBeenCalled()
  })
})
