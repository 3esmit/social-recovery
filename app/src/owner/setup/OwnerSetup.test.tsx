// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Hex } from 'viem'
import { decryptKit } from '../../core/kit'
import { derivePrivateHash } from '../../core/kdf'
import { executeHash, partialReveal, publicHash } from '../../core/encoding'
import { OwnerSetup } from './OwnerSetup'

const fixture = vi.hoisted(() => {
  const account = '0x1111111111111111111111111111111111111111'
  const owner = '0x2222222222222222222222222222222222222222'
  const recoveryContract = '0x3333333333333333333333333333333333333333'
  let active: { publicHash: string } | null = null
  const backend = {
    deployment: { chainId: 31337, recoveryContract },
    capabilities: { supportsEns: true },
    readOwner: vi.fn(async () => owner),
    readState: vi.fn(async () => ({ nonce: 0n, active, pending: null })),
    setup: vi.fn(async (_context: unknown, commitment: string) => {
      active = { publicHash: commitment }
      return '0x' + 'aa'.repeat(32)
    }),
    waitForSuccess: vi.fn(async () => undefined),
  }
  return { backend, account, session: { backend, canWrite: true, walletAddress: owner, account: account as string | null, networkName: 'Local Anvil' } }
})
vi.mock('../../session', () => ({ useAppSession: () => fixture.session }))
afterEach(() => {
  cleanup()
  fixture.session.account = fixture.account
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps passwords out of storage and URLs and requires a saved encrypted kit', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  const pushed = vi.spyOn(history, 'pushState')
  const replaced = vi.spyOn(history, 'replaceState')
  const initialUrl = location.href
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:encrypted-test-kit' }
    static revokeObjectURL() {}
  })
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const password = 'an unrelated local phrase for this kit'

  render(<OwnerSetup />)
  fireEvent.change(screen.getByTestId('setup-password'), { target: { value: password } })
  fireEvent.change(screen.getByTestId('setup-password-confirm'), { target: { value: password } })
  fireEvent.click(screen.getByTestId('setup-next-password'))
  await screen.findByRole('heading', { name: 'Choose your recovery friends' })
  expect(screen.queryByDisplayValue(password)).toBeNull()
  fireEvent.change(screen.getByTestId('friend-identifier'), { target: { value: fixture.session.walletAddress } })
  fireEvent.change(screen.getByTestId('friend-label'), { target: { value: 'A private friend' } })
  fireEvent.change(screen.getByTestId('friend-points'), { target: { value: '100' } })
  fireEvent.click(screen.getByTestId('friend-add'))
  fireEvent.click(screen.getByTestId('setup-next-friends'))
  fireEvent.click(screen.getByTestId('setup-submit'))
  await screen.findByRole('heading', { name: 'Save your recovery kit' }, { timeout: 10000 })
  expect(writes).not.toHaveBeenCalled()
  const done = screen.getByTestId<HTMLButtonElement>('setup-finish')
  expect(done.disabled).toBe(true)
  fireEvent.click(screen.getByTestId('kit-download'))
  expect(clicked).toHaveBeenCalledTimes(1)
  expect(done.disabled).toBe(true)
  fireEvent.click(screen.getByTestId('kit-saved'))
  fireEvent.click(screen.getByTestId('kit-remember'))
  fireEvent.click(done)
  await screen.findByTestId('setup-complete')

  expect(writes).toHaveBeenCalledTimes(1)
  const [key, encrypted] = writes.mock.calls[0]
  expect(Object.keys(JSON.parse(encrypted)).sort()).toEqual(['ciphertext', 'format', 'iv', 'kdf', 'v'])
  expect(key + encrypted).not.toContain(password)
  expect(encrypted).not.toContain('A private friend')
  expect(sessionStorage.length).toBe(0)
  expect(pushed).not.toHaveBeenCalled()
  expect(replaced).not.toHaveBeenCalled()
  expect(location.href).toBe(initialUrl)
  const kit = await decryptKit(encrypted, password)
  expect(kit.guardians[0].label).toBe('A private friend')
  const priv = await derivePrivateHash(password, kit.kdf)
  const opening = executeHash(priv, kit.recoveryContract, BigInt(kit.setupNonce))
  expect(kit.partialReveal).toEqual(partialReveal(opening))
  expect(kit).not.toHaveProperty('executeHash')
  expect(kit).not.toHaveProperty('privateHash')
  expect(fixture.backend.setup.mock.calls[0][1]).toEqual(publicHash(kit.partialReveal as Hex, kit.merkleRoot))
}, 15000)

it('rejects short or unconfirmed passwords without consulting the account', async () => {
  fixture.backend.readOwner.mockClear()
  render(<OwnerSetup />)
  fireEvent.change(screen.getByTestId('setup-password'), { target: { value: 'short' } })
  fireEvent.change(screen.getByTestId('setup-password-confirm'), { target: { value: 'short' } })
  fireEvent.click(screen.getByTestId('setup-next-password'))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('at least 12'))
  fireEvent.change(screen.getByTestId('setup-password'), { target: { value: 'a longer local test password' } })
  fireEvent.click(screen.getByTestId('setup-next-password'))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('do not match'))
  expect(fixture.backend.readOwner).not.toHaveBeenCalled()
})

it('adopts the demo account after deployment loads and preserves a manually entered address', () => {
  fixture.session.account = null
  const { rerender, unmount } = render(<OwnerSetup />)
  expect(screen.getByTestId('setup-account')).toBeTruthy()
  fixture.session.account = fixture.account
  rerender(<OwnerSetup />)
  expect(screen.queryByTestId('setup-account')).toBeNull()
  expect(screen.getByText('0x1111…1111')).toBeTruthy()
  unmount()

  fixture.session.account = null
  const manual = render(<OwnerSetup />)
  fireEvent.change(screen.getByTestId('setup-account'), { target: { value: fixture.session.walletAddress } })
  fixture.session.account = fixture.account
  manual.rerender(<OwnerSetup />)
  expect(screen.getByTestId<HTMLInputElement>('setup-account').value).toBe(fixture.session.walletAddress)
})
