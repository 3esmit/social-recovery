// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Hex } from 'viem'
import type { RecoveryState } from '../../backends/types'
import type { Policy } from '../../core/smr/model'
import { parseLocator, restoreKit } from '../../core/smr/kit'
import { OwnerSetup } from './OwnerSetup'

const fixture = vi.hoisted(() => {
  const account = '0x1111111111111111111111111111111111111111' as const
  const owner = '0x2222222222222222222222222222222222222222' as const
  const module = '0x3333333333333333333333333333333333333333' as const
  const identity = '0x4444444444444444444444444444444444444444' as const
  const manifestDigest = ('0x' + '55'.repeat(32)) as Hex
  function emptyState(): RecoveryState {
    return { installed: false, owner, active: null, epoch: 0n, nonce: 0n, pendingPolicy: null,
      queued: null, delay: 604800, verifier: identity, blockTimestamp: 5000 }
  }
  const rpc = {state: emptyState()}
  const write = (_ctx: unknown, candidate: Policy) => {
    rpc.state = {...rpc.state, installed:true, pendingPolicy:{targetEpoch:rpc.state.epoch+1n, candidate, activateAfter:609800}}
    return Promise.resolve(('0x' + 'aa'.repeat(32)) as Hex)
  }
  const backend = {
    deployment: {chainId:31337, module, account, manifestDigest},
    verifyDeployment: vi.fn(async () => {}),
    readState: vi.fn(async () => rpc.state),
    resolveEns: vi.fn(async () => ({address:identity})),
    install: vi.fn(write), replacePolicy: vi.fn(write),
    waitForSuccess: vi.fn(async () => undefined),
  }
  return { backend, rpc, emptyState, account, identity, owner,
    session: {backend, canWrite:true, account, walletAddress:owner, networkName:'Local Anvil'} }
})
vi.mock('../../session', () => ({ useAppSession: () => fixture.session }))

const password = 'an unrelated local phrase for this kit'
function start(secret = password, confirmation = secret) {
  fireEvent.change(screen.getByTestId('setup-password'), {target:{value:secret}})
  fireEvent.change(screen.getByTestId('setup-password-confirm'), {target:{value:confirmation}})
  fireEvent.click(screen.getByTestId('setup-next-password'))
}
beforeEach(() => {
  fixture.rpc.state = fixture.emptyState()
  fixture.session.canWrite = true
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('Blob', NodeBlob)
  vi.clearAllMocks()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each([false, true])('backs up both files before proposing, preserving ENS and password privacy (installed=%s)', async installed => {
  fixture.rpc.state.installed = installed
  fixture.rpc.state.epoch = installed ? 7n : 0n
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  const pushed = vi.spyOn(history, 'pushState')
  const replaced = vi.spyOn(history, 'replaceState')
  const files: Promise<ArrayBuffer>[] = []
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL(blob: Blob | MediaSource) {
      if (!('arrayBuffer' in blob)) throw new Error('Expected a file download')
      files.push(blob.arrayBuffer())
      return 'blob:backup'
    }
    static revokeObjectURL() {}
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  render(<OwnerSetup />)
  start()
  await screen.findByRole('heading', {name:'Choose your recovery friends'})
  expect(screen.queryByDisplayValue(password)).toBeNull()
  fireEvent.change(screen.getByTestId('friend-identifier'), {target:{value:'Carol.ETH'}})
  fireEvent.change(screen.getByTestId('friend-label'), {target:{value:'Carol'}})
  fireEvent.change(screen.getByTestId('friend-kind'), {target:{value:'1'}})
  fireEvent.click(screen.getByTestId('friend-add'))
  const confirmation = await screen.findByText(/points to/)
  expect(fixture.backend.resolveEns).toHaveBeenCalledWith('carol.eth')
  expect(confirmation.textContent).toContain('Local Anvil')
  fireEvent.click(screen.getByRole('button', {name:'Confirm and add friend'}))
  expect(screen.getByTestId<HTMLButtonElement>('setup-next-friends').disabled).toBe(true)
  fireEvent.change(screen.getByTestId('setup-threshold'), {target:{value:'1'}})
  fireEvent.click(screen.getByTestId('setup-next-friends'))
  fireEvent.click(screen.getByTestId('setup-submit'))
  await screen.findByRole('heading', {name:'Save your recovery kit'}, {timeout:15000})
  expect(fixture.backend.install).not.toHaveBeenCalled()
  expect(fixture.backend.replacePolicy).not.toHaveBeenCalled()
  expect(screen.getByTestId<HTMLButtonElement>('setup-finish').disabled).toBe(true)
  fireEvent.click(screen.getByTestId('kit-download'))
  fireEvent.click(screen.getByTestId('locator-download'))
  expect(screen.getByTestId<HTMLButtonElement>('setup-finish').disabled).toBe(true)
  fireEvent.click(screen.getByTestId('kit-saved'))
  fireEvent.click(screen.getByTestId('setup-finish'))
  await screen.findByTestId('setup-complete')
  expect(screen.getByRole('heading', {name:'Your protection is waiting for activation'})).toBeTruthy()

  const [raw, receiptFile] = await Promise.all(files)
  const decoder = new TextDecoder()
  const receipt = decoder.decode(receiptFile)
  const locator = parseLocator(receipt)
  expect(decoder.decode(raw.slice(0, 4))).toBe('SMR1')
  expect(locator.epoch).toBe(installed ? 8n : 1n)
  expect(fixture.backend.install).toHaveBeenCalledTimes(installed ? 0 : 1)
  expect(fixture.backend.replacePolicy).toHaveBeenCalledTimes(installed ? 1 : 0)
  const { candidate } = fixture.rpc.state.pendingPolicy!
  const restored = await restoreKit(password, locator, new Uint8Array(raw), candidate, locator)
  expect(restored.guardians).toHaveLength(1)
  expect(restored.guardians[0]).toMatchObject({kind:1,address:fixture.identity,weight:1,label:'Carol (carol.eth)'})
  expect(writes).not.toHaveBeenCalled()
  expect(pushed).not.toHaveBeenCalled()
  expect(replaced).not.toHaveBeenCalled()
  for (const text of [decoder.decode(raw), receipt, location.href, JSON.stringify(
    [fixture.backend.install.mock.calls,fixture.backend.replacePolicy.mock.calls], (_k, value) => typeof value === 'bigint' ? value.toString() : value)]) {
    expect(text).not.toContain(password)
    expect(text).not.toContain('carol.eth')
  }
}, 20000)

it('rejects weak or unconfirmed passwords before reading account state', async () => {
  render(<OwnerSetup />)
  start('short')
  expect(screen.getByRole('alert').textContent).toContain('at least 12')
  start(password, 'another password')
  expect(screen.getByRole('alert').textContent).toContain('do not match')
  expect(fixture.backend.readState).not.toHaveBeenCalled()
})

it('blocks enrollment when the connected wallet does not control the account', async () => {
  fixture.rpc.state.owner = fixture.identity
  render(<OwnerSetup/>)
  start()
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('owner'))
  expect(screen.queryByTestId('friend-identifier')).toBeNull()
  expect(fixture.backend.install).not.toHaveBeenCalled()
})

it('requires different addresses even across signing kinds', async () => {
  render(<OwnerSetup/>)
  start()
  await screen.findByTestId('friend-identifier')
  for (const kind of ['0','1']) {
    fireEvent.change(screen.getByTestId('friend-kind'), {target:{value:kind}})
    fireEvent.change(screen.getByTestId('friend-identifier'), {target:{value:fixture.identity}})
    fireEvent.click(screen.getByTestId('friend-add'))
  }
  expect(screen.getByRole('alert').textContent).toContain('already on your list')
})
