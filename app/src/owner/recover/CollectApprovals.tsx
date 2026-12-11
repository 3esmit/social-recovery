import { useState, type FormEvent } from 'react'
import type { Address } from 'viem'
import type { KitGuardian } from '../../core/kit'
import { formatPoints, minimumFriends, THRESHOLD } from '../../core/weights'
import { AddressChip, CopyButton } from '../../ui/shared'

export interface CollectionRow {
  guardian: KitGuardian
  invitation: string
  status: 'waiting' | 'onchain' | 'signature'
  selected: boolean
}

interface Props {
  rows: readonly CollectionRow[]
  newOwner: Address
  busy: boolean
  canWrite: boolean
  awaitingExecution?: boolean
  initialResponse?: string
  onSelect(index: number, selected: boolean): void
  onImport(text: string): Promise<boolean>
  onRefresh?(): void
  onRecover(): void
}

function approvalSummary(selected: bigint, available: bigint, waitingWeights: bigint[]) {
  if (selected >= THRESHOLD) return 'You have enough approvals to recover your account.'
  if (available >= THRESHOLD) return 'Select more of the approvals below to reach 100 points.'
  const needed = minimumFriends(waitingWeights, THRESHOLD - available)
  if (needed === null) return 'You need more points. Check the links and reach out to your friends.'
  const count = needed === 1 ? '1 more approval' : `${needed} more approvals`
  return `Waiting for at least ${count}.`
}

const statusLabels = {
  waiting: 'Waiting for approval',
  onchain: 'Approved onchain',
  signature: 'Signature received',
} as const

function FriendApproval({ row, index, busy, onSelect }: {
  row: CollectionRow
  index: number
  busy: boolean
  onSelect: Props['onSelect']
}) {
  const { guardian, status } = row
  const name = guardian.label || (guardian.kind === 'ens' && guardian.ensName) || `Friend ${index + 1}`
  const points = formatPoints(BigInt(guardian.weight))
  return (
    <li className="friend-row" data-testid={`friend-approval-${index}`}>
      <div>
        <strong>{name}</strong>{' '}
        {guardian.kind === 'address' && <AddressChip address={guardian.address} />}
        {guardian.kind === 'ens' && guardian.ensName && guardian.ensName !== name && <span>{guardian.ensName}</span>}
        {guardian.kind === 'ens' && !guardian.ensName && <p>ENS guardian. Ask this friend to choose their ENS name when they approve.</p>}
        <p>{points} {points === '1' ? 'point' : 'points'} · {statusLabels[status]}</p>
      </div>
      <CopyButton value={row.invitation} label={`Copy invitation for ${name}`} testId={`friend-invite-${index}`} />
      {status !== 'waiting' && (
        <label className="checkbox-label">
          <input type="checkbox" checked={row.selected} disabled={busy}
            data-testid={`friend-selected-${index}`} onChange={event => onSelect(index, event.target.checked)} />
          Include {name}’s approval
        </label>
      )}
    </li>
  )
}

export function CollectApprovals({ rows, newOwner, busy, canWrite, awaitingExecution = false, initialResponse = '', onSelect, onImport, onRefresh, onRecover }: Props) {
  const [reply, setReply] = useState(initialResponse)
  const [importError, setImportError] = useState('')
  if (awaitingExecution) {
    return <div className="flow-body">
      <h2>Confirming your recovery</h2>
      <p role="status">Your recovery transaction was sent. Resume confirmation to check that same transaction.</p>
      <button type="button" disabled={busy} onClick={onRecover} data-testid="recover-now">Resume confirmation</button>
    </div>
  }
  const available = rows.filter(row => row.status !== 'waiting')
  const selected = available.filter(row => row.selected).reduce((sum, row) => sum + BigInt(row.guardian.weight), 0n)
  const total = available.reduce((sum, row) => sum + BigInt(row.guardian.weight), 0n)
  const waitingWeights = rows.filter(row => row.status === 'waiting').map(row => BigInt(row.guardian.weight))
  async function addReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setImportError('')
    try {
      if (await onImport(reply.trim())) setReply('')
    } catch {
      setImportError('We couldn’t check that reply. Ask your friend to copy their response again.')
    }
  }

  return (
    <div className="flow-body">
      <h2>Ask friends for help</h2>
      <p>Send each friend their own invitation. Their approval helps move control of your account to <AddressChip address={newOwner} />.</p>
      <div className="approval-progress" role="status">
        <strong data-testid="approval-points">{formatPoints(selected)} of 100 points</strong>
        <progress aria-label="Selected approval points" aria-valuetext={`${formatPoints(selected)} of 100 points`} max={100}
          value={Number(selected >= THRESHOLD ? THRESHOLD : selected) / 1e18} />
        <p>{approvalSummary(selected, total, waitingWeights)}</p>
      </div>
      <ul className="friend-list">
        {rows.map((row, index) => <FriendApproval key={row.guardian.kind === 'address' ? row.guardian.address : row.guardian.ensNode}
          row={row} index={index} busy={busy} onSelect={onSelect} />)}
      </ul>
      <details>
        <summary>Technical details</summary>
        <p>Copy a full invitation below if your clipboard is unavailable.</p>
        {rows.map((row, index) => (
          <label key={index}>
            Invitation for {row.guardian.label || `friend ${index + 1}`}
            <input readOnly type="text" value={row.invitation} onFocus={event => event.target.select()} />
          </label>
        ))}
      </details>
      <form onSubmit={event => void addReply(event)}>
        <h3>Add a friend’s reply</h3>
        <p>Paste a signed reply here. Approvals sent onchain appear automatically.</p>
        <label>
          Response link or payload
          <textarea data-testid="approval-response" value={reply} onChange={event => setReply(event.target.value)}
            disabled={busy} autoCapitalize="none" spellCheck={false} />
        </label>
        {importError && <p role="alert">{importError}</p>}
        <button type="submit" data-testid="add-response" disabled={busy || !reply.trim()}>Check response</button>
        {onRefresh && <button type="button" className="secondary" disabled={busy} onClick={onRefresh}>Refresh approvals</button>}
      </form>
      <button type="button" disabled={busy || !canWrite || selected < THRESHOLD} data-testid="recover-now" onClick={onRecover}>
        Recover now
      </button>
    </div>
  )
}
