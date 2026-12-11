import { useRef, useState } from 'react'
import type { Address } from 'viem'
import { AddressChip } from '../../ui/shared'

function strength(value: string) {
  const chars = [...value.normalize('NFC')]
  const unique = new Set(chars).size
  if (!chars.length) return 0
  if (chars.length < 12 || unique < 4) return 1
  if (chars.length >= 18 && unique >= 8) return 3
  return 2
}

interface Props {
  account: Address | null
  canContinue: boolean
  busy: boolean
  onContinue: (account: string, password: string, confirmation: string) => Promise<void>
}

export function AccountPassword({ account, canContinue, busy, onContinue }: Props) {
  const [customAccount, setCustomAccount] = useState(false)
  const enterAddress = customAccount || !account
  const [visible, setVisible] = useState(false)
  const [rating, setRating] = useState(0)
  const address = useRef<HTMLInputElement>(null)
  const secret = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLInputElement>(null)
  return <form onSubmit={event => {
    event.preventDefault()
    void onContinue(enterAddress ? address.current?.value ?? '' : account,
      secret.current?.value ?? '', confirmation.current?.value ?? '')
  }}>
    <fieldset disabled={busy}><legend>Which account are you protecting?</legend>
      {account && <p>Smart account <AddressChip address={account} /></p>}
      {account && <label className="check"><input type="checkbox" checked={customAccount}
        onChange={event => setCustomAccount(event.target.checked)} /> Use a different smart account</label>}
      {enterAddress && <label>Smart account address<input autoComplete="off" inputMode="text" spellCheck={false}
        data-testid="setup-account" ref={address} onChange={() => setCustomAccount(true)} required placeholder="Paste your smart account address" /></label>}
      <label>Create a recovery password<input ref={secret} data-testid="setup-password"
        type={visible ? 'text' : 'password'} autoComplete="new-password" spellCheck={false}
        aria-describedby="setup-password-help" required onChange={event => setRating(strength(event.target.value))} /></label>
      <p id="setup-password-help">Use at least 12 characters. A few unrelated words can be easier to remember.</p>
      <div className="strength"><meter min={0} max={3} value={rating} aria-label="Estimated password strength" />
        <span>{['Enter a password', 'Weak password', 'Moderate password', 'Strong password'][rating]}</span></div>
      <label>Confirm your password<input ref={confirmation} data-testid="setup-password-confirm"
        type={visible ? 'text' : 'password'} autoComplete="new-password" required spellCheck={false} /></label>
      <label className="check"><input type="checkbox" checked={visible} onChange={e => setVisible(e.target.checked)} /> Show passwords</label>
    </fieldset>
    <p>We never store or send your password. If you forget it, friends can’t help you.</p>
    <button disabled={!canContinue || busy} data-testid="setup-next-password">Choose my friends</button>
  </form>
}
