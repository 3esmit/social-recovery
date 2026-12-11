// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { encodeFunctionData, zeroHash, type Hash } from 'viem'
import { recoveryCallsAbi } from '../core/calldata'
import { approveHash, ensNamehash, leafHash, signingHash } from '../core/encoding'
import { decodeResponseFragment, encodeRequestFragment, matchApprovalResponse, type ApprovalRequest } from '../core/payloads'
import { TransactionNotAppliedError, type RecoveryBackend } from '../backends/types'
import { GuardianPage } from './GuardianPage'

const chainId = 31337
const recoveryContract = '0x1111111111111111111111111111111111111111'
const account = '0x2222222222222222222222222222222222222222'
const signer = '0x3333333333333333333333333333333333333333'
const newOwner = '0x4444444444444444444444444444444444444444'
const txHash = `0x${'ab'.repeat(32)}` as const
const calldata = encodeFunctionData({ abi: recoveryCallsAbi, functionName: 'recover', args: [newOwner] })
const request: ApprovalRequest = { v: 1, chainId, recoveryContract, account, calldest: account, partialReveal: zeroHash, calldata }

afterEach(cleanup)

const { useAppSession } = vi.hoisted(() => ({ useAppSession: vi.fn() }))
vi.mock('../session', () => ({ useAppSession }))

function session() {
  const backend = {
    deployment: { chainId, recoveryContract },
    capabilities: { supportsEns: true, supportsOffchainSignature: true },
    signingPayload: vi.fn<RecoveryBackend['signingPayload']>(async (call, identity) => {
      const leaf = leafHash(identity.ensNode === zeroHash ? identity.signer : identity.ensNode)
      const approval = approveHash(leaf, call.partialReveal, call.calldest, call.calldata)
      return { ...identity, leafHash: leaf, approveHash: approval,
        signingHash: signingHash(recoveryContract, BigInt(chainId), approval, identity.ensNode) }
    }),
    approve: vi.fn<RecoveryBackend['approve']>().mockResolvedValue(txHash),
    waitForSuccess: vi.fn(async (hash: Hash) => hash),
    resolveEns: vi.fn<RecoveryBackend['resolveEns']>(),
    verifyPreSigned: vi.fn<RecoveryBackend['verifyPreSigned']>().mockResolvedValue(undefined),
  }
  return {
    backend, chainId, networkName: 'Local Anvil', walletAddress: signer,
    walletChainId: chainId, canWrite: true, signDigest: vi.fn(async () => '0x1200'),
  }
}

function open(fragment: string, currentSession = session()) {
  window.history.replaceState(null, '', '/guardian' + fragment)
  useAppSession.mockReturnValue(currentSession)
  return { ...currentSession, ...render(<GuardianPage />) }
}

function onchain() {
  return screen.getByTestId<HTMLButtonElement>('guardian-approve-onchain')
}

describe('guardian review', () => {
  it.each([
    ['malformed fragment', '#request=~'],
    ['oversized fragment', '#request=' + 'A'.repeat(8193)],
    ['request for another chain', encodeRequestFragment({ ...request, chainId: 1 })],
    ['request for a different deployment', encodeRequestFragment({ ...request, recoveryContract: newOwner })],
  ])('refuses a %s and keeps diagnostic details collapsed', async (_, fragment) => {
    const { container, backend } = open(fragment)
    await screen.findByRole('alert')
    expect(container.querySelector('details')?.open).toBe(false)
    expect(screen.queryByTestId('guardian-approve-onchain')).toBeNull()
    expect(backend.signingPayload).not.toHaveBeenCalled()
    expect(backend.approve).not.toHaveBeenCalled()
  })

  it('renders unverified requester text as plain text, including markup', async () => {
    const label = '<img src=x onerror=alert(1)>'
    const { container } = open(encodeRequestFragment({ ...request, label, message: 'Please call me first.' }))
    await screen.findByText(/message from the requester \(not verified\)/i)
    expect(container.textContent).toContain(label)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[onerror]')).toBeNull()
  })

  it('opens a request pasted as a complete guardian link', async () => {
    open('')
    const fragment = encodeRequestFragment({ ...request, label: 'Alex' })
    fireEvent.change(screen.getByTestId('guardian-request-input'),
      { target: { value: `${window.location.origin}/guardian${fragment}` } })
    fireEvent.click(screen.getByTestId('guardian-open-request'))
    await screen.findByTestId('guardian-confirm-friend')
    expect(document.body.textContent).toContain('Alex')
  })

  it('checks an ENS name against the connected guardian before signing', async () => {
    const current = session()
    const ensNode = ensNamehash('carol.eth')
    current.backend.resolveEns.mockResolvedValueOnce({ node: ensNode, address: newOwner })
      .mockResolvedValue({ node: ensNode, address: signer })
    open(encodeRequestFragment({ ...request, suggestedSigner: 'carol.eth' }), current)
    fireEvent.click(await screen.findByTestId('guardian-check-ens'))
    await waitFor(() => expect(current.backend.resolveEns).toHaveBeenCalledWith('carol.eth'))
    fireEvent.click(screen.getByTestId('guardian-confirm-friend'))
    expect(onchain().disabled).toBe(true)
    expect(current.signDigest).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('guardian-check-ens'))
    const signature = screen.getByTestId<HTMLButtonElement>('guardian-approve-signature')
    await waitFor(() => expect(signature.disabled).toBe(false))
    fireEvent.click(signature)
    const returned = await screen.findByTestId<HTMLInputElement>('guardian-response')
    expect(decodeResponseFragment(new URL(returned.value, window.location.origin).hash, chainId)).toMatchObject({
      method: 'signature', signer, ensNode, signature: '0x1200',
    })
    expect(current.signDigest).toHaveBeenCalledOnce()
    expect(current.backend.verifyPreSigned).toHaveBeenCalledOnce()
    expect(current.backend.approve).not.toHaveBeenCalled()
  })

  it.each([false, true])('blocks a mismatched wallet even with a cached canWrite value of %s', async (canWrite) => {
    const current = session()
    current.walletChainId = 1
    current.canWrite = canWrite
    const { backend } = open(encodeRequestFragment(request), current)
    const confirm = await screen.findByTestId('guardian-confirm-friend')
    fireEvent.click(confirm)
    const approve = screen.queryByTestId<HTMLButtonElement>('guardian-approve-onchain')
    expect(approve === null || approve.disabled).toBe(true)
    if (approve) fireEvent.click(approve)
    expect(backend.approve).not.toHaveBeenCalled()
    expect(current.signDigest).not.toHaveBeenCalled()
  })

  it('requires separate acknowledgement for unrecognized calldata', async () => {
    const unknown = { ...request, calldata: '0xdeadbeef' as const }
    const { backend, container } = open(encodeRequestFragment(unknown))
    await screen.findByTestId('guardian-unknown-override')
    expect(container.querySelector('details[open]')).toBeNull()
    expect(onchain().disabled).toBe(true)
    fireEvent.click(screen.getByTestId('guardian-confirm-friend'))
    expect(onchain().disabled).toBe(true)
    fireEvent.click(screen.getByTestId('guardian-unknown-override'))
    expect(onchain().disabled).toBe(false)
    expect(backend.approve).not.toHaveBeenCalled()
  })

  it('returns an onchain response only after a confirmed wallet approval', async () => {
    const current = session()
    let confirmReceipt!: (confirmed: Hash) => void
    current.backend.waitForSuccess.mockReturnValueOnce(new Promise<Hash>(resolve => { confirmReceipt = resolve }))
    open(encodeRequestFragment(request), current)
    await screen.findByTestId('guardian-approve-onchain')
    expect(onchain().disabled).toBe(true)
    fireEvent.click(screen.getByTestId('guardian-confirm-friend'))
    fireEvent.click(onchain())
    await waitFor(() => expect(current.backend.waitForSuccess).toHaveBeenCalledWith(txHash))
    expect(screen.queryByTestId('guardian-response')).toBeNull()
    confirmReceipt(txHash)
    const response = await screen.findByTestId<HTMLInputElement>('guardian-response')
    const encoded = new URL(response.value, window.location.origin).hash
    const decoded = decodeResponseFragment(encoded, chainId)
    expect(decoded).toMatchObject({ v: 1, method: 'onchain', txHash, account, recoveryContract, signer, ensNode: zeroHash })
    expect(() => matchApprovalResponse(request, decoded)).not.toThrow()
  })

  it('resumes a submitted approval after an RPC timeout without sending or signing again', async () => {
    const current = session()
    current.backend.waitForSuccess.mockRejectedValueOnce(new Error('RPC timed out'))
    open(encodeRequestFragment(request), current)
    fireEvent.click(screen.getByTestId('guardian-confirm-friend'))
    fireEvent.click(onchain())
    await screen.findByText(/your approval was sent/i)
    expect(screen.queryByTestId('guardian-response')).toBeNull()
    expect(screen.queryByTestId('guardian-approve-signature')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Check confirmation' }))
    await screen.findByTestId('guardian-response')
    expect(current.backend.approve).toHaveBeenCalledTimes(1)
    expect(current.backend.waitForSuccess.mock.calls).toEqual([[txHash], [txHash]])
  })

  it('permits a fresh approval after the network confirms the first one failed', async () => {
    const current = session()
    current.backend.waitForSuccess.mockRejectedValueOnce(
      new TransactionNotAppliedError('Your transaction failed. Check your wallet and try again.'),
    )
    open(encodeRequestFragment(request), current)
    fireEvent.click(screen.getByTestId('guardian-confirm-friend'))
    fireEvent.click(onchain())
    await screen.findByText(/your transaction failed/i)
    fireEvent.click(screen.getByRole('button', { name: 'Approve onchain' }))
    await screen.findByTestId('guardian-response')
    expect(current.backend.approve).toHaveBeenCalledTimes(2)
  })
})
