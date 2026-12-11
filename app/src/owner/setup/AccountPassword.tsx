import { useRef, useState } from 'react'
import type { Address } from 'viem'
import { Icon } from '../../ui/Icon'
import { AddressChip } from '../../ui/shared'

function strength(value: string) {
  const chars = [...value.normalize('NFC')]
  const unique = new Set(chars).size
  if (!chars.length) return 0
  if (chars.length < 12 || unique < 4) return 1
  return chars.length >= 18 && unique >= 8 ? 3 : 2
}

interface Props {
  account: Address | null
  canContinue: boolean
  busy: boolean
  onContinue: (password: string, confirmation: string) => Promise<void>
}

export function AccountPassword({ account, canContinue, busy, onContinue }: Props) {
  const [visible, setVisible] = useState(false)
  const [rating, setRating] = useState(0)
  const secret = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLInputElement>(null)
  return <form className="flow-body" onSubmit={event => {
    event.preventDefault()
    void onContinue(secret.current?.value ?? '', confirmation.current?.value ?? '')
  }}>
    {account ? <p>Smart account <AddressChip address={account} /></p> :
      <p>Connect to the configured recovery network to load your smart account.</p>}
    <fieldset disabled={busy}><legend>Choose your recovery password</legend>
      <label>Create a recovery password<input ref={secret} data-testid="setup-password"
        type={visible ? 'text' : 'password'} autoComplete="new-password" spellCheck={false}
        aria-describedby="setup-password-help" required onChange={e => setRating(strength(e.target.value))} /></label>
      <p id="setup-password-help">Use at least 12 characters. Several unrelated words can be easier to remember.</p>
      <div className="strength">
        <meter className="sr-only" min={0} max={3} value={rating} aria-label="Estimated password strength"/>
        <div className="strength-track" aria-hidden="true">{[1, 2, 3].map(level => <span key={level} data-filled={level <= rating}/>)}</div>
        <small>{['Enter a password', 'Weak password', 'Moderate password', 'Strong password'][rating]}</small>
      </div>
      <label>Confirm your password<input ref={confirmation} data-testid="setup-password-confirm"
        type={visible ? 'text' : 'password'} autoComplete="new-password" required spellCheck={false} /></label>
      <label className="check"><input type="checkbox" checked={visible} onChange={e => setVisible(e.target.checked)} /> <Icon name="eye"/> Show passwords</label>
    </fieldset>
    <p>We never store or send your password. If you forget it, friends can’t help you.</p>
    <button disabled={!account || !canContinue || busy} data-testid="setup-next-password">Choose my friends <Icon name="arrow"/></button>
  </form>
}
