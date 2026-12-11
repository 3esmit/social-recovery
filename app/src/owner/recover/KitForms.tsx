import { useRef, useState, type FormEvent } from 'react'
import type { Address } from 'viem'
import { FileDrop } from '../../ui/FileDrop'
import { Icon } from '../../ui/Icon'
import { AddressChip } from '../../ui/shared'

import { BackupFiles, type EncodedKit } from '../../ui/BackupFiles'

export type { EncodedKit }
type KitInput = string | Uint8Array
const kitLimit = 2 * 1024 * 1024
const locatorLimit = 4096

export function UnlockForm({ busy, onUnlock }: {
  busy: boolean
  onUnlock(kit: KitInput, locator: string, password: string): Promise<boolean>
}) {
  const [paste, setPaste] = useState(false)
  const [show, setShow] = useState(false)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const password = useRef<HTMLInputElement>(null)
  const kitFile = useRef<File | undefined>(undefined)
  const locatorFile = useRef<File | undefined>(undefined)
  const kitText = useRef<HTMLTextAreaElement>(null)
  const locatorText = useRef<HTMLTextAreaElement>(null)

  async function unlock(event: FormEvent) {
    event.preventDefault()
    if (busy || reading || !password.current?.value) return
    const passphrase = password.current.value
    password.current.value = ''
    setError('')
    setReading(true)
    try {
      let kit: KitInput
      let locator: string
      if (paste) {
        kit = kitText.current?.value ?? ''
        locator = locatorText.current?.value ?? ''
        if (kit.length > kitLimit || locator.length > locatorLimit || !kit.trim() || !locator.trim()) {
          setError('Paste the complete encrypted kit and its separate backup receipt. You can also choose the files instead.')
          return
        }
      } else {
        const kitBackup = kitFile.current
        const receipt = locatorFile.current
        if (!kitBackup || !receipt || !kitBackup.size || !receipt.size || kitBackup.size > kitLimit || receipt.size > locatorLimit) {
          setError('Choose your encrypted kit (up to 2 MB) and its separate backup receipt (up to 4 KB).')
          return
        }
        const bytes = new Uint8Array(await kitBackup.arrayBuffer())
        const utf8 = new TextDecoder('utf-8', { fatal: true })
        kit = bytes[0] === 0x53 && bytes[1] === 0x4d && bytes[2] === 0x52 && bytes[3] === 0x31 ? bytes : utf8.decode(bytes)
        locator = utf8.decode(await receipt.arrayBuffer())
      }
      await onUnlock(kit, locator, passphrase)
    } catch {
      setError('Your backups could not be opened. Check both files and your password, then try again.')
    } finally {
      setReading(false)
    }
  }

  return <form className="flow-body" onSubmit={unlock}>
    <h2 className="icon-heading"><Icon name="lock" size={20}/> Open your recovery kit</h2>
    <p>Use the encrypted kit and the receipt you saved separately when you set up protection. Your password unlocks them on this device.</p>
    <fieldset disabled={busy || reading}><legend>Where are your backups?</legend>
      <div className="backup-source">
        <label><input type="radio" name="backup-source" checked={!paste} onChange={() => setPaste(false)} /> Choose files</label>
        <label><input type="radio" name="backup-source" checked={paste} onChange={() => { kitFile.current = undefined; locatorFile.current = undefined; setPaste(true) }} /> Paste backup text</label>
      </div>
      {paste ? <>
        <label>Encrypted kit text<textarea ref={kitText} data-testid="kit-text" maxLength={kitLimit} spellCheck={false} required /></label>
        <label>Backup receipt text<textarea ref={locatorText} data-testid="locator-text" maxLength={locatorLimit} spellCheck={false} required /></label>
      </> : <div className="file-grid">
        <FileDrop label="Encrypted recovery kit" testId="kit-file" accept=".json,.smr,.smr1,application/json,application/octet-stream"
          limit={kitLimit} limitLabel="2 MB" disabled={busy || reading} onFile={file => { kitFile.current = file }}/>
        <FileDrop label="Backup receipt" testId="locator-file" accept=".json,application/json"
          limit={locatorLimit} limitLabel="4 KB" disabled={busy || reading} onFile={file => { locatorFile.current = file }}/>
      </div>}
      <label>Recovery password<input ref={password} data-testid="recovery-password" type={show ? 'text' : 'password'} autoComplete="off" spellCheck={false} required /></label>
      <label><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> <Icon name="eye"/> Show password</label>
      <button data-testid="unlock-kit"><Icon name="lock"/> Unlock kit</button>
    </fieldset>
    {error && <p role="alert" className="error">{error}</p>}
  </form>
}

export function SuccessorForm({ wallet, account, busy, onPrepare }: {
  wallet: Address | null
  account: Address
  busy: boolean
  onPrepare(password: string, label: string, message: string): Promise<boolean>
}) {
  const password = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLInputElement>(null)
  const name = useRef<HTMLInputElement>(null)
  const message = useRef<HTMLTextAreaElement>(null)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const [preparing, setPreparing] = useState(false)
  async function prepare(event: FormEvent) {
    event.preventDefault()
    if (!wallet || busy || preparing || !password.current || !confirmation.current) return
    const value = password.current.value
    if ([...value.normalize('NFC')].length < 12) {
      setError('Choose a password with at least 12 characters. A few unrelated words can help.')
      return
    }
    if (value.normalize('NFC') !== confirmation.current.value.normalize('NFC')) {
      setError('The passwords differ. Re-enter the same password in both boxes.')
      return
    }
    password.current.value = ''
    confirmation.current.value = ''
    setError('')
    setPreparing(true)
    try {
      await onPrepare(value, name.current?.value ?? '', message.current?.value ?? '')
    } catch {
      setError('The next kit could not be prepared. Check the connected wallet and try again.')
    } finally {
      setPreparing(false)
    }
  }
  return <form className="flow-body" onSubmit={prepare}>
    <h2>Choose your new wallet</h2>
    <p>Recovering your account <AddressChip address={account} /> will give control to the wallet you connect here.</p>
    {wallet ? <p>New owner <AddressChip address={wallet} />. To choose a different wallet, switch accounts in the wallet menu.</p>
      : <p>Connect the wallet you want to use as the new owner before continuing.</p>}
    <fieldset disabled={busy || preparing || !wallet}><legend>Protect the account after recovery</legend>
      <p>Your friends and their voting weights carry over. Choose a password for the next kit. You’ll need it for any future recovery.</p>
      <div className="successor-passwords">
        <label>Password for your next kit<input ref={password} data-testid="successor-password" type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false} required /></label>
        <label>Confirm your next password<input ref={confirmation} data-testid="successor-password-confirm" type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false} required /></label>
      </div>
      <label><input type="checkbox" checked={visible} onChange={e => setVisible(e.target.checked)} /> <Icon name="eye"/> Show passwords</label>
      <label>Your name (optional)<input ref={name} data-testid="request-label" maxLength={120} /></label>
      <label>Message for your friends (optional)<textarea ref={message} data-testid="request-message" maxLength={512} /></label>
      <p>Include only details you want to share with your friends. Keep your password and backup private.</p>
      <button data-testid="prepare-successor" aria-busy={preparing || undefined}>Prepare my next kit <Icon name="arrow"/></button>
    </fieldset>
    {error && <p role="alert" className="error">{error}</p>}
  </form>
}

export function BackupForm({ kit, busy, onContinue }: { kit: EncodedKit; busy: boolean; onContinue(): void }) {
  return <section className="backup-step">
    <h2>Save your next recovery kit</h2>
    <p>Once recovery finishes, you’ll use these new backups. Keep the encrypted kit where you can reach it after losing this device. Keep its receipt separately.</p>
    <BackupFiles kit={kit} busy={busy} onContinue={onContinue} actionLabel="Create invitations" actionTestId="make-invitations" />
  </section>
}
