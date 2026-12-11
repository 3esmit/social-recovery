// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bytesToHex } from 'viem'
import vector from '../../../../test/vectors/smr-ui.json'
import { BackupForm, SuccessorForm, UnlockForm } from './KitForms'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const wallet = '0x2222222222222222222222222222222222222222'
const account = '0x1111111111111111111111111111111111111111'
const locator = {
  v: 2, chainId: vector.chainId, account: vector.account, module: vector.module, epoch: String(vector.epoch),
  manifestDigest: vector.kit.envelopeSha256, commitment: vector.commitment, salt: vector.salt, kitDigest: vector.kit.envelopeSha256,
}
const kit = { kitText: JSON.stringify({ ...locator, smr1: vector.kit.envelope }), locatorText: JSON.stringify(locator), epoch: BigInt(vector.epoch) }

it('opens a pasted kit only with its independent receipt and keeps the password out of storage and navigation', async () => {
  const onUnlock = vi.fn(async () => false)
  const setItem = vi.spyOn(Storage.prototype, 'setItem')
  const href = window.location.href
  render(<UnlockForm busy={false} onUnlock={onUnlock} />)
  fireEvent.click(screen.getByLabelText('Paste backup text'))
  fireEvent.change(screen.getByLabelText('Encrypted kit text'), { target: { value: kit.kitText } })
  const pass = screen.getByLabelText<HTMLInputElement>('Recovery password')
  fireEvent.change(pass, { target: { value: ' unlock my kit ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock kit' }))
  expect(onUnlock).not.toHaveBeenCalled()

  fireEvent.change(screen.getByLabelText('Backup receipt text'), { target: { value: kit.locatorText } })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock kit' }))
  await waitFor(() => expect(onUnlock).toHaveBeenCalledWith(kit.kitText, kit.locatorText, ' unlock my kit '))
  expect(pass.value).toBe('')
  expect(setItem).not.toHaveBeenCalled()
  expect(window.location.href).toBe(href)
})

it('opens a raw SMR1 file without decoding its ciphertext as UTF-8', async () => {
  const onUnlock = vi.fn(async () => true)
  render(<UnlockForm busy={false} onUnlock={onUnlock} />)
  const bytes = Uint8Array.from([0x53, 0x4d, 0x52, 0x31, 0xff, 0xc8, 0x00])
  fireEvent.change(screen.getByLabelText('Encrypted recovery kit'), { target: { files: [new File([bytes], 'kit.smr')] } })
  fireEvent.change(screen.getByLabelText('Backup receipt'), { target: { files: [new File([kit.locatorText], 'receipt.json')] } })
  fireEvent.change(screen.getByLabelText('Recovery password'), { target: { value: 'secret' } })
  fireEvent.submit(screen.getByRole('button', { name: 'Unlock kit' }).closest('form')!)
  await waitFor(() => expect(onUnlock).toHaveBeenCalledWith(bytes, kit.locatorText, 'secret'))
})

it('rejects an oversized backup before reading its contents', async () => {
  const onUnlock = vi.fn(async () => true)
  const file = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'large.json')
  const read = vi.spyOn(file, 'arrayBuffer')
  render(<UnlockForm busy={false} onUnlock={onUnlock} />)
  fireEvent.change(screen.getByLabelText('Encrypted recovery kit'), { target: { files: [file] } })
  fireEvent.change(screen.getByLabelText('Backup receipt'), { target: { files: [new File(['x'], 'receipt.json')] } })
  fireEvent.change(screen.getByLabelText('Recovery password'), { target: { value: 'secret' } })
  fireEvent.submit(screen.getByRole('button', { name: 'Unlock kit' }).closest('form')!)
  expect((await screen.findByRole('alert')).textContent).toContain('up to 2 MB')
  expect(onUnlock).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

it('requires a connected new owner and two matching strong-enough passwords, then clears both fields', async () => {
  const onPrepare = vi.fn(async () => true)
  const setItem = vi.spyOn(Storage.prototype, 'setItem')
  const view = render(<SuccessorForm account={account} wallet={null} busy={false} onPrepare={onPrepare} />)
  const prepare = screen.getByRole('button', { name: 'Prepare my next kit' })
  expect(prepare.matches(':disabled')).toBe(true)
  view.rerender(<SuccessorForm account={account} wallet={wallet} busy={false} onPrepare={onPrepare} />)
  const pass = screen.getByLabelText<HTMLInputElement>('Password for your next kit')
  const confirm = screen.getByLabelText<HTMLInputElement>('Confirm your next password')
  const password = 'a safe café recovery '
  fireEvent.change(pass, { target: { value: 'short' } })
  fireEvent.change(confirm, { target: { value: 'short' } })
  fireEvent.click(prepare)
  expect(screen.getByRole('alert').textContent).toContain('at least 12')
  fireEvent.change(pass, { target: { value: password } })
  fireEvent.click(prepare)
  expect(screen.getByRole('alert').textContent).toContain('differ')
  expect(onPrepare).not.toHaveBeenCalled()

  fireEvent.change(confirm, { target: { value: password.normalize('NFD') } })
  fireEvent.change(screen.getByLabelText('Your name (optional)'), { target: { value: 'Alice' } })
  fireEvent.click(prepare)
  await waitFor(() => expect(onPrepare).toHaveBeenCalledWith(password, 'Alice', ''))
  expect(pass.value).toBe('')
  expect(confirm.value).toBe('')
  expect(setItem).not.toHaveBeenCalled()
})

it('downloads the exact interoperable SMR1 + receipt and requires confirmation for each successor', async () => {
  const fakeUrl = class extends URL {
    static override createObjectURL = vi.fn<(file: Blob) => string>().mockReturnValue('blob:test')
    static override revokeObjectURL = vi.fn()
  }
  vi.stubGlobal('URL', fakeUrl)
  const files: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { files.push(this.download) })
  const onContinue = vi.fn()
  const view = render(<BackupForm kit={kit} busy={false} onContinue={onContinue} />)
  const save = screen.getByRole<HTMLInputElement>('checkbox')
  const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Create invitations' })
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Download encrypted kit' }))
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Download backup receipt' }))
  expect(files).toEqual(['recovery-kit-epoch-7.smr', 'recovery-receipt-epoch-7.json'])
  const [binary, receipt] = fakeUrl.createObjectURL.mock.calls.map(([blob]) => blob)
  expect(binary.type).toBe('application/octet-stream')
  expect(bytesToHex(new Uint8Array(await binary.arrayBuffer()))).toBe(vector.kit.envelope)
  expect(await receipt.text()).toBe(kit.locatorText)
  fireEvent.click(screen.getByText('Download JSON copy'))
  const text = fakeUrl.createObjectURL.mock.calls[2][0]
  expect(await text.text()).toBe(kit.kitText)
  expect(next.disabled).toBe(true)
  fireEvent.click(save)
  fireEvent.click(next)
  expect(onContinue).toHaveBeenCalledOnce()
  view.rerender(<BackupForm kit={{ ...kit, locatorText: 'different receipt' }} busy={false} onContinue={onContinue} />)
  expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(true)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create invitations' }).disabled).toBe(true)
})
