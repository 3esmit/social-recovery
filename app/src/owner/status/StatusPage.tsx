import { useState, useSyncExternalStore, type FormEvent } from 'react'
import { isAddressEqual, type Address } from 'viem'
import type { RecoveryBackend } from '../../backends/types'
import { nonzeroAddress } from '../../core/validation'
import { decodeFinalizeFragment } from '../../core/smr/payloads'
import { useAppSession } from '../../session'
import { Icon } from '../../ui/Icon'
import { AddressChip, Badge, Countdown, DemoDelay } from '../../ui/shared'
import { useProtectionStatus } from './useProtectionStatus'
import { duration, localDate } from '../../ui/time'
import { QueuedRecovery } from './QueuedRecovery'

interface PanelProps {
  backend: RecoveryBackend
  account: Address
  canWrite: boolean
  walletAddress: Address | null
}

function UninstallProtection({ disabled, onUninstall }: { disabled: boolean; onUninstall(): void }) {
  const [confirmed, setConfirmed] = useState(false)
  return <details className="disclosure" onToggle={event => { if (!event.currentTarget.open) setConfirmed(false) }}>
    <summary>Uninstall recovery protection</summary>
    <p className="notice warning"><Icon name="warning" size={18}/> Uninstalling ends protection, invalidates your recovery kit, and clears any pending change or scheduled recovery. Your wallet will still control the account.</p>
    <label className="check"><input type="checkbox" checked={confirmed} disabled={disabled}
      onChange={event => setConfirmed(event.target.checked)}/> I understand and want to remove recovery protection.</label>
    <button type="button" className="danger" data-testid="status-uninstall" disabled={disabled || !confirmed} onClick={onUninstall}>
      Uninstall module
    </button>
  </details>
}

function ProtectionPanel({ backend, account, canWrite, walletAddress }: PanelProps) {
  const { state, readError, actionError, message, busy, submitted, submit, refresh } =
    useProtectionStatus(backend, account, walletAddress, canWrite)
  const isOwner = !!(state && walletAddress && isAddressEqual(walletAddress, state.owner))
  const disabled = !canWrite || busy || !!readError || !!submitted
  const target = state?.queued?.executeAfter ?? state?.pendingPolicy?.activateAfter
  const proposal = state?.pendingPolicy

  return <>
    {message && <p role="status" className="notice success" data-testid="status-success"><Icon name="success" size={20}/> {message}</p>}
    {readError && <p role="alert">{readError}</p>}
    {actionError && <p role="alert">{actionError}</p>}
    {submitted && !busy && <button type="button" data-testid="status-confirm"
      onClick={() => void submit(submitted.action)}>Check transaction confirmation</button>}
    {!state && !readError && <p role="status">Checking protection…</p>}
    {state && <>
      <div className="status-grid">
        <section className="card status-card" aria-labelledby="current-protection" data-testid="status-active">
          <span className={'card-icon ' + (state.active ? 'success' : proposal ? 'warning' : '')}><Icon name={state.active ? 'shield' : proposal ? 'clock' : 'lock'} size={24}/></span>
          <h2 id="current-protection">{state.active ? 'Your account is protected' :
            proposal ? 'Your first setup is waiting' : 'Protection is off'}</h2>
          <Badge tone={state.active ? 'success' : proposal ? 'warning' : 'neutral'} icon={state.active ? 'check' : undefined}>
            {state.active ? 'Active & secure' : proposal ? 'Pending activation' : 'Inactive'}
          </Badge>
          <dl>
            <dt>Current owner</dt><dd><AddressChip address={state.owner} /></dd>
            <dt>Protection version (epoch)</dt><dd data-testid="status-epoch">{state.epoch.toString()}</dd>
            <dt>Waiting period for changes and recovery</dt><dd>{duration(state.delay)}</dd>
          </dl>
          {state.active ? <>
            <p>Invalidating approvals means your friends must sign a fresh request. It leaves your protection in place.</p>
            <div className="actions">
              <button type="button" className="secondary" data-testid="status-invalidate" disabled={disabled || !isOwner || !!state.queued}
                onClick={() => void submit('invalidate')}>Invalidate approvals</button>
              {isOwner && <a className="button-link" href={`/owner/setup?account=${account}`}>Change protection <Icon name="arrow"/></a>}
            </div>
          </> : !proposal && <a className="button-link" href={`/owner/setup?account=${account}`}>Set up protection <Icon name="arrow"/></a>}
        </section>

        {proposal && <section className="card status-card" aria-labelledby="pending-protection" data-testid="status-pending">
          <span className="card-icon warning"><Icon name="clock" size={24}/></span>
          <h2 id="pending-protection">{state.active ? 'A protection change is waiting' : 'Activate your protection'}</h2>
          <p>{state.active ? 'Your current recovery kit still works until activation.' :
            'Recovery will be available once someone activates this first setup.'}</p>
          <p>Version {proposal.targetEpoch.toString()} can be activated after {localDate(proposal.activateAfter)}.</p>
          {state.blockTimestamp < proposal.activateAfter
            ? <Countdown seconds={proposal.activateAfter - state.blockTimestamp} delay={state.delay} testId="status-countdown"/>
            : <Badge tone="success" icon="check">Ready to activate</Badge>}
          {state.queued && <p>The queued recovery must be finished, cancelled or cleared before a new policy can activate.</p>}
          <div className="actions">
            <button type="button" data-testid="status-activate" disabled={disabled || !!state.queued || state.blockTimestamp < proposal.activateAfter}
              onClick={() => void submit('activate')}>Activate now</button>
            <button type="button" className="danger-outline" data-testid="status-cancel" disabled={disabled || !isOwner}
              onClick={() => void submit('cancel')}>Cancel change</button>
          </div>
        </section>}

        {state.queued && <QueuedRecovery key={state.queued.digest} backend={backend} account={account} queue={state.queued}
          now={state.blockTimestamp} delay={state.delay} disabled={disabled} isOwner={isOwner} submit={submit} />}
      </div>

      {!canWrite && <p>Connect a wallet on this network to take action.</p>}
      {canWrite && !isOwner && <p>Only the current owner can change protection, invalidate approvals or cancel a recovery.</p>}
      {backend.canAdvanceLocalTime && backend.deployment.chainId === 31337 && target !== undefined && target > state.blockTimestamp &&
        <DemoDelay testId="status-skip-delay" disabled={disabled} onAdvance={() => void submit('advance')}/>}
      {state.installed && isOwner && <UninstallProtection
        key={`${state.epoch}/${state.nonce}/${state.pendingPolicy?.candidate.commitment}/${state.pendingPolicy?.activateAfter}/${state.queued?.digest}`}
        disabled={disabled} onUninstall={() => void submit('uninstall')}/>}
      <details><summary>Technical details</summary><dl>
        <dt>Next request nonce</dt><dd data-testid="status-nonce">{state.nonce.toString()}</dd>
        <dt>Recovery module installed</dt><dd>{state.installed ? 'Yes' : 'No'}</dd>
        {state.active && <><dt>Active commitment</dt><dd><code>{state.active.commitment}</code></dd></>}
        {proposal && <><dt>Proposed commitment</dt><dd><code>{proposal.candidate.commitment}</code></dd></>}
        {state.queued && <><dt>Queued request digest</dt><dd><code>{state.queued.digest}</code></dd></>}
      </dl></details>
    </>}
    <button type="button" className="secondary" disabled={busy} onClick={refresh} data-testid="status-refresh">Refresh status</button>
  </>
}

function initialAccount(): { custom?: Address; invalid?: boolean } {
  const value = new URLSearchParams(window.location.search).get('account')
  try {
    if (value !== null) return { custom: nonzeroAddress(value, 'account') }
    if (window.location.hash.startsWith('#finalize=')) return { custom: decodeFinalizeFragment(window.location.hash).request.account }
    return {}
  } catch { return { invalid: true } }
}

function subscribeFragment(listener: () => void) {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

export function StatusPage() {
  const fragment = useSyncExternalStore(subscribeFragment, () => window.location.hash)
  return <AccountStatus key={fragment}/>
}

function AccountStatus() {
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
      page.hash = ''
      window.history.replaceState(window.history.state, '', page)
      setSelection({ custom: selected })
      setAddressText('')
      setInputError('')
    } catch {
      setInputError('That address isn’t valid. Paste the full smart account address and try again.')
    }
  }

  return <article className="status-page">
    <h1>Protection status</h1>
    <p>Check your current protection, review changes and manage recoveries.</p>
    {account && <p>Account on {session.networkName} <AddressChip address={account} /></p>}
    {selection.invalid && <p role="alert">This link is invalid. Enter the smart account you want to check.</p>}
    {session.backend && account && <ProtectionPanel key={`${session.backend.deployment.chainId}/${session.backend.deployment.module}/${account}`}
      backend={session.backend} account={account} canWrite={session.canWrite} walletAddress={session.walletAddress}/>}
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
    {!session.backend && <p role="status">Protection data is unavailable. Check that the network is running and reload this page.</p>}
  </article>
}
