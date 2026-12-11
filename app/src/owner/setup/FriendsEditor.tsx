import { useRef, useState } from 'react'
import type { Address } from 'viem'
import type { RecoveryBackend } from '../../backends/types'
import type { KitGuardian } from '../../core/kit'
import { nonzeroAddress, sanitizeDisplayText } from '../../core/validation'
import { formatPoints } from '../../core/weights'
import { AddressChip } from '../../ui/shared'
import { summarizeWeights, weightFromPoints } from './weights'

export interface SetupFriend {
  guardian: KitGuardian
  resolved: Address
}

interface Props {
  backend: RecoveryBackend
  friends: SetupFriend[]
  onChange: (friends: SetupFriend[]) => void
}

export function FriendsEditor({ backend, friends, onChange }: Props) {
  const [identifier, setIdentifier] = useState('')
  const [label, setLabel] = useState('')
  const [points, setPoints] = useState('50')
  const [pending, setPending] = useState<SetupFriend>()
  const [lookingUp, setLookingUp] = useState(false)
  const [error, setError] = useState('')
  const identifierInput = useRef<HTMLInputElement>(null)
  const summary = summarizeWeights(friends.map(({ guardian }) => BigInt(guardian.weight)))

  function append(friend: SetupFriend) {
    if (friends.some(({ resolved, guardian }) => resolved.toLowerCase() === friend.resolved.toLowerCase() ||
      (guardian.kind === 'ens' && friend.guardian.kind === 'ens' && guardian.ensNode === friend.guardian.ensNode))) {
      setError('That friend is already on your list. Choose a different wallet or name.')
      return
    }
    onChange([...friends, friend])
    setIdentifier('')
    setLabel('')
    setPending(undefined)
    identifierInput.current?.focus()
  }

  async function addFriend() {
    setError('')
    if (pending) { append(pending); return }
    let weight: string
    try {
      weight = weightFromPoints(points).toString()
    } catch {
      setError('Enter a positive number of points with up to 18 decimal places, then try again.')
      return
    }
    const name = identifier.trim()
    const friendLabel = sanitizeDisplayText(label).trim()
    if (friendLabel.length > 160) {
      setError('Use a shorter name for your friend, up to 160 characters.')
      return
    }
    if (/^0x/i.test(name)) {
      try {
        const address = nonzeroAddress(name, 'Friend address')
        append({ resolved: address, guardian: { kind: 'address', address, weight, label: friendLabel } })
      } catch {
        setError('That wallet address is incomplete or invalid. Copy the address from your friend’s wallet and try again.')
      }
      return
    }
    if (!name || name.length > 255 || !backend.capabilities.supportsEns || name !== sanitizeDisplayText(name)) {
      setError('Enter a wallet address or a supported ENS name, then try again.')
      return
    }
    setLookingUp(true)
    try {
      const { address, node } = await backend.resolveEns(name)
      if (!address) {
        setError('This name has no wallet on this network. Check the spelling or ask your friend for a wallet address.')
        return
      }
      setPending({ resolved: address, guardian: { kind: 'ens', ensName: name, ensNode: node, label: friendLabel, weight } })
    } catch {
      setError('We couldn’t look up that ENS name. Check the spelling and network, then try again.')
    } finally {
      setLookingUp(false)
    }
  }

  function edit() { setPending(undefined); setError('') }

  return <div className="friends-editor">
    <p>Choose people you trust to recognize you if you lose access to your wallet.</p>
    <fieldset disabled={lookingUp}>
      <legend>Add a recovery friend</legend>
      <label>Friend’s wallet address or ENS name
        <input ref={identifierInput} data-testid="friend-identifier" value={identifier} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          maxLength={255} onChange={e => { edit(); setIdentifier(e.target.value) }} placeholder="Address or name.eth" />
      </label>
      <label>Friend’s name or nickname (optional)
        <input data-testid="friend-label" value={label} maxLength={160} onChange={e => { edit(); setLabel(e.target.value) }} />
      </label>
      <label>How much does this friend count?
        <input data-testid="friend-points" inputMode="decimal" value={points} maxLength={79}
          aria-describedby="friend-point-target" onChange={e => { edit(); setPoints(e.target.value) }} />
      </label>
      <div role="group" aria-label="Point presets" className="button-row">
        {[25, 50, 75, 100].map(preset => <button type="button" className="secondary" key={preset}
          aria-pressed={points === String(preset)} onClick={() => { edit(); setPoints(String(preset)) }}>{preset} points</button>)}
      </div>
      <p id="friend-point-target">Friends need 100 points together to approve a recovery.</p>
      {pending && pending.guardian.kind === 'ens' && <div className="notice" role="status">
        <p>{pending.guardian.ensName} resolves to <AddressChip address={pending.resolved} />. Check this wallet with your friend before adding them.</p>
      </div>}
      {error && <p role="alert" className="error">{error}</p>}
      <button data-testid="friend-add" type="button" disabled={!identifier.trim() || lookingUp} onClick={() => void addFriend()}>
        {lookingUp ? 'Looking up name…' : pending ? 'Confirm and add friend' : identifier.trim() && !/^0x/i.test(identifier.trim()) ? 'Check ENS name' : 'Add friend'}
      </button>
    </fieldset>
    {friends.length > 0 && <ul aria-label="Your recovery friends" className="friend-list">
      {friends.map(({ guardian, resolved }, index) => {
        const name = guardian.label || (guardian.kind === 'ens' ? guardian.ensName : undefined) || `Friend ${index + 1}`
        return <li key={resolved}>
          <strong>{name}</strong>
          {guardian.kind === 'ens' && guardian.ensName !== name && <span> {guardian.ensName}</span>}
          <span> <AddressChip address={resolved} /></span>
          <span> {formatPoints(BigInt(guardian.weight))} points</span>
          <button type="button" className="secondary" aria-label={`Remove ${name}`} onClick={() => {
            onChange(friends.filter((_, i) => i !== index)); setError('')
          }}>Remove</button>
        </li>
      })}
    </ul>}
    <div aria-live="polite" data-testid="friend-summary" className="summary">
      <p><strong>{formatPoints(summary.total)} points</strong> · Needed to recover: 100 points</p>
      <p>{summary.description}</p>
    </div>
  </div>
}
