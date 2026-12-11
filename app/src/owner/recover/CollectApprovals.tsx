import { useState } from 'react'
import type { Address } from 'viem'
import { localDate } from '../../ui/time'
import { AddressChip, Badge, CopyButton } from '../../ui/shared'
import { countPoints } from './recovery'

export interface CollectionRow {
  address: Address
  label?: string
  weight: number
  invitation: string
  received: boolean
  selected: boolean
}

interface Props {
  rows: readonly CollectionRow[]
  threshold: number
  newOwner: Address
  busy: boolean
  canWrite: boolean
  confirming: boolean
  stale: boolean
  validUntil: number
  initialResponse?: string
  onSelect(index: number, included: boolean): void
  onImport(text: string): Promise<boolean>
  onSchedule(): void
}

export function CollectApprovals({rows, threshold, newOwner, busy, canWrite, confirming, stale, validUntil, initialResponse = '', onImport, onSelect, onSchedule}: Props) {
  const [reply, setReply] = useState(initialResponse)
  const selected = rows.filter(row => row.received && row.selected)
  const total = selected.reduce((sum,row) => sum + row.weight, 0)
  const needed = countPoints(rows.filter(row => !row.received).map(row => row.weight), threshold - total)
  const enough = total >= threshold && selected.length <= 16
  if (confirming) return <section className="flow-body">
    <h2>Confirming your request</h2>
    <p>The scheduling transaction was sent. You can check that same transaction again.</p>
    <button onClick={onSchedule} disabled={busy}>Check confirmation</button>
  </section>
  return <section className="flow-body approval-tracker">
    <h2>Ask friends for help</h2>
    <p>Send each invitation privately. Ask your friends to check the new wallet with you before signing. Control will move to <AddressChip address={newOwner} /> after the waiting period.</p>
    <p>Schedule by {localDate(validUntil)}. Only friends you include in the final group will have their wallets revealed onchain.</p>
    {stale && <p role="alert">These invitations are no longer current. Check protection status, then start again if needed.</p>}
    <div className="approval-progress" role="status">
      <strong className="badge points-badge" data-testid="approval-points">{total} of {threshold} points</strong>
      <progress aria-label="Selected approval points" className={enough ? 'success' : undefined} value={Math.min(total, threshold)} max={threshold} />
      <p>{selected.length > 16 ? 'Choose up to 16 friends whose points reach the threshold.' : enough
        ? 'You have enough approvals to schedule recovery.' : needed
        ? `Waiting for at least ${needed} more ${needed === 1 ? 'approval' : 'approvals'}.` : 'Select more signed replies to reach the required points.'}</p>
    </div>
    <ul className="friend-list">{rows.map((row,i) => {
      const name = row.label || `Friend ${i + 1}`
      return <li className="friend-row" key={row.address} data-testid={`friend-approval-${i}`}>
        <div><strong>{name}</strong>{' '}<AddressChip address={row.address}/>
          <small>{row.weight} {row.weight === 1 ? 'point' : 'points'}</small>
        </div>
        <Badge tone={row.received ? 'success' : 'neutral'} icon={row.received ? 'check' : 'clock'}>
          {row.received ? 'Signature received' : 'Waiting for approval'}
        </Badge>
        <CopyButton testId={`friend-invite-${i}`} value={row.invitation} label={`Copy invitation for ${name}`}/>
        {row.received && <label><input type="checkbox" checked={row.selected} disabled={busy || stale}
          onChange={e => onSelect(i, e.target.checked)}/> Include {name}’s approval</label>}
      </li>
    })}</ul>
    <button type="button" data-testid="schedule-recovery" disabled={busy || stale || !canWrite || !enough} onClick={onSchedule}>Prepare proof and schedule recovery</button>
    <form onSubmit={async e => {e.preventDefault(); if (await onImport(reply)) setReply('')}}>
      <label>Response link or payload<textarea data-testid="approval-response" maxLength={16 * 1024}
        value={reply} onChange={e => setReply(e.target.value)} spellCheck={false}/></label>
      <button disabled={busy || stale || !reply.trim()} data-testid="add-response">Check response</button>
    </form>
    <details><summary>Technical details</summary>{rows.map((row,i) => <label key={row.address}>
      Invitation for {row.label || `friend ${i + 1}`}<input readOnly value={row.invitation} onFocus={e => e.currentTarget.select()}/>
    </label>)}</details>
  </section>
}
