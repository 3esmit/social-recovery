import { useEffect, useRef, useState } from 'react'
import { useAppSession } from '../../session'
import { duration, localDate } from '../../ui/time'
import { AddressChip, CopyButton, Stepper } from '../../ui/shared'
import { decodeFinalizeFragment } from '../../core/smr/payloads'
import { CollectApprovals } from './CollectApprovals'
import { BackupForm, SuccessorForm, UnlockForm } from './KitForms'
import { rotated, samePolicy, statusLink } from './recovery'
import { useRecovery } from './useRecovery'

const steps = ['Open your kit', 'Choose a wallet', 'Save next kit', 'Ask friends', 'Finish']
type Flow = ReturnType<typeof useRecovery>

function QueuedRecovery({flow, canWrite, local}: {flow: Flow; canWrite: boolean; local: boolean}) {
  const {scheduled, state} = flow
  if (!scheduled || !state) return null
  const {context, request, digest} = scheduled
  const busy = Boolean(flow.busy)
  if (rotated(state, request)) return <section className="flow-body" data-testid="recovery-success">
    <h2>Account recovered</h2>
    <p>Your account is now controlled by <AddressChip address={request.newOwner}/> and protected by the new kit you saved.</p>
    <a href={'/owner/status?account=' + context.account}>View active protection</a>
  </section>
  const queue = state.queued
  if (!queue || queue.digest !== digest) return <section className="flow-body">
    <h2>This request has closed</h2><p>It may have been cancelled or cleared after expiry. Check protection status and use the active kit if you need to start again.</p>
    <a href={'/owner/status?account=' + context.account}>View protection status</a>
  </section>
  const seconds = queue.executeAfter - state.blockTimestamp
  const later = state.blockTimestamp > queue.executeUntil
  return <section className="flow-body" data-testid="recovery-window">
    <h2>{later ? 'The finishing window has closed' : seconds > 0 ? 'Your recovery is scheduled' : 'Your recovery is ready to finish'}</h2>
    {later ? <p>Clear this expired request before starting again. Your current owner and protection still apply.</p>
      : <><p>Anyone can finish the move to <AddressChip address={request.newOwner}/> from {localDate(queue.executeAfter)} through {localDate(queue.executeUntil)}.</p>
      {seconds > 0 && <p role="status">Waiting for the network clock. About {duration(seconds)} remaining.</p>}</>}
    <CopyButton value={statusLink(context, request)} label="Copy public finishing link"/>
    <p>Keep this link to finish later or send it to someone who can submit the transaction. It contains the public request.</p>
    {local && seconds > 0 && <button disabled={!canWrite || busy} onClick={() => void flow.advance()}>Skip waiting period (local demo only)</button>}
    <button data-testid={later ? 'expire-recovery' : 'finalize-recovery'} disabled={!canWrite || busy || seconds > 0}
      onClick={() => void flow.complete(later)}>{later ? 'Clear expired request' : 'Finalize recovery'}</button>
  </section>
}

export function OwnerRecovery({active = true}: {active?: boolean}) {
  const {backend, walletAddress, canWrite, chainId} = useAppSession()
  const flow = useRecovery(backend, active)
  const [fragment, setFragment] = useState(() => window.location.hash)
  useEffect(() => {
    if (!active) return
    const read = () => setFragment(window.location.hash)
    read()
    window.addEventListener('popstate', read)
    window.addEventListener('hashchange', read)
    return () => {window.removeEventListener('popstate', read); window.removeEventListener('hashchange', read)}
  }, [active])
  const step = flow.scheduled ? 4 : flow.book ? 3 : flow.prepared ? 2 : flow.open ? 1 : 0
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {if (active && step > 0) title.current?.focus()}, [step, active])
  if (!active) return null
  const busy = Boolean(flow.busy)
  const {book, open, state} = flow
  let resumeLink = ''
  if (!open && !flow.scheduled && fragment.startsWith('#finalize=')) {
    try {
      const f = decodeFinalizeFragment(fragment, chainId)
      resumeLink = statusLink({chainId: f.chainId, module: f.module, account: f.request.account}, f.request)
    } catch { /* Only validated public requests can produce local navigation. */ }
  }
  const stale = !!(book && open && state && (state.queued || !state.installed || state.epoch !== book.request.epoch ||
    !samePolicy(state.active, open.locator) || state.nonce !== book.request.nonce || state.blockTimestamp > book.request.validUntil))
  const hasReply = fragment.startsWith('#response=') && fragment.length <= 16*1024
  return <div className="flow-page">
    <h1 ref={title} tabIndex={-1}>Recover my account</h1>
    <Stepper steps={steps} current={step}/>
    {busy && <p role="status" aria-live="polite">{flow.busy}</p>}
    {flow.error && <p role="alert" className="error">{flow.error}</p>}
    {resumeLink && <p><a href={resumeLink}>Check or finish your scheduled recovery</a>. Anyone can finish it without opening the private kit.</p>}
    {hasReply && step < 3 && <p>Return to the tab where you created this invitation and paste your friend’s reply there.</p>}
    {step === 0 && <><UnlockForm busy={busy || !backend} onUnlock={flow.unlock}/><p>Already scheduled? <a href="/owner/status">Check protection status to finish.</a></p></>}
    {step === 1 && open && <SuccessorForm wallet={walletAddress} account={open.locator.account} busy={busy || !canWrite}
      onPrepare={(password, label, message) => flow.prepare(walletAddress, password, label, message)}/>}
    {step === 2 && flow.prepared && <BackupForm key={flow.prepared.locatorText} kit={flow.prepared} busy={busy} onContinue={flow.invite}/>}
    {step === 3 && book && open && <>
      <CollectApprovals key={hasReply ? fragment : ''} initialResponse={hasReply ? fragment : ''} rows={open.restored.guardians.map((g,i) => ({
        label: g.label, address: g.address, weight: g.weight, invitation: book.links[i],
        received: !!flow.replies[i], selected: !!flow.replies[i] && !flow.excluded.has(i),
      }))} threshold={open.restored.threshold} newOwner={book.request.newOwner} validUntil={book.request.validUntil}
        canWrite={canWrite} busy={busy} stale={stale} confirming={flow.confirming}
        onSelect={flow.select} onImport={flow.collect} onSchedule={() => void flow.schedule()}/>
      <p>Keep this tab open until scheduling is confirmed. Closing it discards the open kit and the collected replies.</p>
      <CopyButton value={statusLink(book.context, book.request)} label="Copy public finishing link"/>
    </>}
    {step === 4 && <QueuedRecovery flow={flow} canWrite={canWrite} local={!!backend?.canAdvanceLocalTime}/>}
    {open && <button type="button" className="secondary" disabled={busy || flow.confirming} onClick={flow.reset}>Close and lock kit</button>}
  </div>
}
