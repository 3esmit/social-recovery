import { useState } from 'react'
import type { Address } from 'viem'
import { normalize } from 'viem/ens'
import type { RecoveryBackend } from '../../backends/types'
import type { EnrollmentFriend } from '../../core/smr/kit'
import { nonzeroAddress, sanitizeDisplayText } from '../../core/validation'
import { Icon } from '../../ui/Icon'
import { AddressChip } from '../../ui/shared'
import { summarizeWeights } from './weights'

export interface SetupFriend extends EnrollmentFriend { ensName?: string }
export const walletKind = (kind: 0 | 1) => kind === 0 ? 'Signing key' : 'Smart wallet'

interface Props {
  backend: RecoveryBackend
  networkName: string
  friends: SetupFriend[]
  onChange: (friends: SetupFriend[]) => void
  threshold: number
  onThreshold: (value: number) => void
}

export function FriendsEditor({ backend, networkName, friends, onChange, threshold, onThreshold }: Props) {
  const [identifier, setIdentifier] = useState('')
  const [label, setLabel] = useState('')
  const [points, setPoints] = useState('1')
  const [kind, setKind] = useState<0 | 1>(0)
  const [pending, setPending] = useState<SetupFriend | null>(null)
  const [lookingUp, setLookingUp] = useState(false)
  const [error, setError] = useState('')
  const summary = summarizeWeights(friends.map(friend => friend.weight), threshold)
  function edit() { setPending(null); setError('') }

  function append(friend: SetupFriend) {
    if (friends.some(item => item.address.toLowerCase() === friend.address.toLowerCase())) {
      setError('This wallet is already on your list. Choose a different friend.')
      return
    }
    onChange([...friends, friend])
    setIdentifier('')
    setLabel('')
    setKind(0)
    edit()
  }

  async function addFriend() {
    setError('')
    if (friends.length >= 64) { setError('You can add up to 64 friends. Remove one to make room.'); return }
    if (pending) { append(pending); return }
    const weight = Number(points)
    if (!/^\d+$/.test(points) || weight < 1 || weight > 65535) {
      setError('Give this friend a whole number of points between 1 and 65,535.')
      return
    }
    const identifierText = identifier.trim()
    const nickname = sanitizeDisplayText(label).trim()
    if (/^0x/i.test(identifierText)) {
      try {
        append({ kind, address: nonzeroAddress(identifierText, 'friend'), weight, label: nickname })
      } catch {
        setError('The wallet address is incomplete. Copy the full address from your friend and try again.')
      }
      return
    }
    setLookingUp(true)
    try {
      if (!identifierText.includes('.') || identifierText !== sanitizeDisplayText(identifierText)) throw new Error()
      const name = normalize(identifierText)
      const result = await backend.resolveEns(name)
      const address: Address = nonzeroAddress(result.address, 'ENS address')
      setPending({ kind, address, weight, ensName: name, label: nickname ? `${nickname} (${name})` : name })
    } catch {
      setError('This name could not be resolved on this network. Check the spelling or confirm the wallet address directly with your friend.')
    } finally {
      setLookingUp(false)
    }
  }

  return <div className="flow-body friends-editor">
    <h2>Trusted friends</h2>
    <p>Choose people who will recognize you if you lose your wallet. Their names and points are private.</p>
    {friends.length === 0 ? <div className="friends-empty">
      <Icon name="friends" size={28}/><h3>No friends added yet</h3>
    </div> : <div className="friend-table">
      <div className="friend-table-head" aria-hidden="true"><span>Name</span><span>Address or ENS</span><span>Weight</span></div>
      <ul aria-label="Your recovery friends" className="friend-list">
        {friends.map((friend, i) => <li key={friend.address}>
          <strong>{friend.label || `Friend ${i + 1}`}</strong><AddressChip address={friend.address}/>
          <span>{friend.weight} {friend.weight === 1 ? 'point' : 'points'}<small>{walletKind(friend.kind)}</small></span>
          <button type="button" className="icon-button secondary" aria-label={`Remove ${friend.label || 'friend ' + (i + 1)}`}
            onClick={() => { onChange(friends.filter((_, index) => i !== index)); edit() }}><Icon name="trash"/></button>
        </li>)}
      </ul>
    </div>}
    <fieldset className="friend-fields" disabled={lookingUp || friends.length >= 64}>
      <legend>Add a recovery friend</legend>
      <label>Friend’s wallet address or ENS name
        <input data-testid="friend-identifier" value={identifier} autoComplete="off" autoCapitalize="none" spellCheck={false}
          maxLength={255} aria-invalid={Boolean(error) || undefined} aria-describedby={error ? 'friend-error' : undefined} onChange={e => { edit(); setIdentifier(e.target.value) }} placeholder="Address or name.eth" />
      </label>
      <label>Name or contact hint (optional)
        <input data-testid="friend-label" value={label} maxLength={160} onChange={e => { edit(); setLabel(e.target.value) }} />
      </label>
      <label>How does your friend sign?
        <select data-testid="friend-kind" value={kind} onChange={e => { edit(); setKind(e.target.value === '1' ? 1 : 0) }}>
          <option value="0">Signing key (ordinary wallet)</option>
          <option value="1">Smart wallet (ERC-1271)</option>
        </select>
      </label>
      <label>How much does this friend count?
        <input type="number" data-testid="friend-points" min={1} max={65535} step={1} value={points}
          onChange={e => { edit(); setPoints(e.target.value) }} />
      </label>
      {pending && <div className="notice" role="status"><p>{pending.ensName} points to <AddressChip address={pending.address} /> on {networkName}.
        {' '}Confirm this {walletKind(pending.kind).toLowerCase()} with your friend. Later name changes won’t change who can sign.</p></div>}
      {error && <p id="friend-error" role="alert" className="error">{error}</p>}
      <button data-testid="friend-add" className="secondary compact" type="button" aria-busy={lookingUp || undefined}
        disabled={!identifier.trim() || lookingUp} onClick={() => void addFriend()}>
        {!lookingUp && <Icon name="plus"/>}{lookingUp ? 'Checking name…' : pending ? 'Confirm and add friend' : identifier.trim() && !/^0x/i.test(identifier.trim()) ? 'Check ENS name' : 'Add friend'}
      </button>
    </fieldset>
    <label>How many points are needed to recover?
      <input type="number" min={1} max={16 * 65535} step={1} data-testid="setup-threshold" value={threshold || ''}
        onChange={e => onThreshold(Number(e.target.value))} />
    </label>
    <div aria-live="polite" data-testid="friend-summary" className="threshold-status">
      <p><strong>{summary.total} points available</strong> · {threshold} needed</p><p>{summary.description}</p>
    </div>
  </div>
}
