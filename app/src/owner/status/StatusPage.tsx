import { useState, type FormEvent } from 'react'
import { isAddressEqual, type Address } from 'viem'
import type { RecoveryBackend } from '../../backends/types'
import { nonzeroAddress } from '../../core/validation'
import { useAppSession } from '../../session'
import { AddressChip } from '../../ui/shared'
import { useProtectionStatus } from './useProtectionStatus'

function duration(seconds: bigint) {
  if (seconds === 0n) return 'No delay'
  const units = [['day', 86_400n], ['hour', 3_600n], ['minute', 60n], ['second', 1n]] as const
  const parts: string[] = []
  for (const [name, size] of units) {
    const count = seconds / size
    if (count > 0n) parts.push(`${count} ${name}${count === 1n ? '' : 's'}`)
    seconds %= size
  }
  return parts.join(', ')
}

interface PanelProps {
  backend: RecoveryBackend
  account: Address
  canWrite: boolean
  walletAddress: Address | null
}

function ProtectionPanel({ backend, account, canWrite, walletAddress }: PanelProps) {
  const { reading, readError, actionError, message, busy, remaining, submitted, submit, refresh } =
    useProtectionStatus(backend, account, canWrite)
  const state = reading?.state
  const canCancel = !reading?.owner || (walletAddress !== null && isAddressEqual(walletAddress, reading.owner))
  const disabled = !canWrite || busy !== null || Boolean(readError) || Boolean(submitted)

  return (
    <>
      {message && <p role="status" data-testid="status-success">{message}</p>}
      {readError && <p role="alert">{readError}</p>}
      {actionError && <p role="alert">{actionError}</p>}
      {submitted && !busy && <button type="button" data-testid="status-confirm"
        onClick={() => void submit(submitted.action)}>Check transaction confirmation</button>}
      {!state && !readError && <p role="status">Checking protection…</p>}
      {state && <>
        <section className="card" aria-labelledby="current-protection" data-testid="status-active">
          <h2 id="current-protection">{state.active ? 'Your account is protected' : 'Protection is off'}</h2>
          {state.active ? (
            <dl>
              <dt>Delay for changes to your protection</dt><dd>{duration(state.active.setupDelay)}</dd>
              <dt>Completed recoveries</dt><dd data-testid="status-nonce">{state.nonce.toString()}</dd>
            </dl>
          ) : (
            <>
              <p>Choose a password and recovery friends to protect this account.</p>
              <a href={`/owner/setup?account=${account}`}>Set up protection</a>
              <p>Completed recoveries: <span data-testid="status-nonce">{state.nonce.toString()}</span></p>
            </>
          )}
        </section>
        {state.pending && <section className="card" aria-labelledby="pending-protection" data-testid="status-pending">
          <h2 id="pending-protection">A change is waiting</h2>
          <p>Your current protection still works. Activating the change replaces it with your new setup.</p>
          <p>Delay for future changes after activation: {duration(state.pending.setupDelay)}.</p>
          {remaining > 0n
            ? <p>Ready to activate in about <span data-testid="status-countdown" role="timer">{duration(remaining)}</span>.</p>
            : <p>Ready to activate. The network checks the waiting period when it confirms your change.</p>}
          <div className="actions">
            <button type="button" disabled={disabled || remaining > 0n || state.pendingActivatesAt === null}
              data-testid="status-activate" onClick={() => void submit('activate')}>
              {busy === 'activate' ? 'Activating…' : 'Activate now'}
            </button>
            <button type="button" disabled={disabled || !canCancel} data-testid="status-cancel"
              onClick={() => void submit('cancel')}>{busy === 'cancel' ? 'Cancelling…' : 'Cancel change'}</button>
          </div>
          {!canWrite && <p>Connect a wallet on this network to manage the change.</p>}
          {canWrite && !canCancel && <p>To cancel, connect the wallet that owns this account.</p>}
        </section>}
        <details>
          <summary>Technical details</summary>
          <dl>
            <dt>Account nonce</dt><dd>{state.nonce.toString()}</dd>
            {state.active && <><dt>Active commitment</dt><dd><code>{state.active.publicHash}</code></dd></>}
            {state.pending && <><dt>Pending commitment</dt><dd><code>{state.pending.publicHash}</code></dd></>}
          </dl>
        </details>
      </>}
      <button type="button" disabled={busy !== null} onClick={refresh} data-testid="status-refresh">Refresh status</button>
    </>
  )
}

function initialAccount(): { custom?: Address; invalid?: boolean } {
  const value = new URLSearchParams(window.location.search).get('account')
  if (value === null) return {}
  try { return { custom: nonzeroAddress(value, 'account') } } catch { return { invalid: true } }
}

export function StatusPage() {
  const session = useAppSession()
  const [selection, setSelection] = useState(initialAccount)
  const [addressText, setAddressText] = useState('')
  const [inputError, setInputError] = useState('')
  const account = selection.invalid ? null : selection.custom ?? session.account

  function selectAccount(event: FormEvent) {
    event.preventDefault()
    try {
      const selected = nonzeroAddress(addressText.trim(), 'account')
      const page = new URL(window.location.href)
      page.searchParams.set('account', selected)
      window.history.replaceState(window.history.state, '', page)
      setSelection({ custom: selected })
      setAddressText('')
      setInputError('')
    } catch {
      setInputError('That address isn’t valid. Paste the full smart account address and try again.')
    }
  }

  return <article>
    <h1>Protection status</h1>
    <p>Check the protection on your account and manage any changes.</p>
    {account && <p>Account on {session.networkName} <AddressChip address={account} /></p>}
    {selection.invalid && <p role="alert">This link has an invalid account address. Enter the smart account you want to check.</p>}
    <details open={!account || undefined}>
      <summary>{account ? 'Check a different account' : 'Choose an account'}</summary>
      <form onSubmit={selectAccount}>
        <label htmlFor="status-account">Smart account address</label>
        <input id="status-account" data-testid="status-account" value={addressText} onChange={e => setAddressText(e.target.value)}
          autoCapitalize="none" autoComplete="off" spellCheck={false} />
        <button type="submit" data-testid="status-select-account">Check account</button>
        {inputError && <p role="alert">{inputError}</p>}
      </form>
    </details>
    {!session.backend && <p role="status">Protection data is unavailable. Check that the configured network is running and reload this page.</p>}
    {session.backend && account && <ProtectionPanel
      key={`${session.backend.deployment.chainId}/${session.backend.deployment.recoveryContract}/${account}`}
      backend={session.backend} account={account} canWrite={session.canWrite} walletAddress={session.walletAddress}
    />}
  </article>
}
