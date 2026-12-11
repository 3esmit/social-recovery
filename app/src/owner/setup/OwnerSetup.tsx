import { useEffect, useRef, useState } from 'react'
import { nonzeroAddress } from '../../core/validation'
import { useAppSession } from '../../session'
import { AddressChip, Stepper } from '../../ui/shared'
import { formatPoints } from '../../core/weights'
import { AccountPassword } from './AccountPassword'
import { FriendsEditor } from './FriendsEditor'
import { DownloadKit, SaveKit } from './SaveKit'
import { useOwnerSetup } from './useOwnerSetup'
import { summarizeWeights } from './weights'

const steps = ['Account and password', 'Friends', 'Review', 'Save kit']
const delays = [
  { seconds: 0n, label: 'No delay' }, { seconds: 86400n, label: '1 day' },
  { seconds: 259200n, label: '3 days' }, { seconds: 604800n, label: '7 days' },
]
const headings = ['Protect my account', 'Choose your recovery friends', 'Review your protection', 'Save your recovery kit']

interface SetupProps {
  active?: boolean
  onBackupPendingChange?: (pending: boolean) => void
}

export function OwnerSetup({ active = true, onBackupPendingChange }: SetupProps = {}) {
  const session = useAppSession()
  const [selectedAccount] = useState(() => {
    const preferred = new URLSearchParams(window.location.search).get('account')
    if (preferred === null) return undefined
    try { return nonzeroAddress(preferred, 'account') } catch { return null }
  })
  const setup = useOwnerSetup({ ...session, canWrite: active && session.canWrite, account: selectedAccount === undefined ? session.account : selectedAccount })
  const { backend, canWrite } = session
  const { step, account, state, friends, delay, message, activity, prepared, confirmed, pendingChange } = setup
  const [downloaded, setDownloaded] = useState(false)
  const [saved, setSaved] = useState(false)
  const backupPending = !saved && (!!prepared || (step === 2 && !!activity))
  useEffect(() => { onBackupPendingChange?.(backupPending) }, [backupPending, onBackupPendingChange])
  useEffect(() => {
    if (!backupPending) return
    const protectDownload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', protectDownload)
    return () => window.removeEventListener('beforeunload', protectDownload)
  }, [backupPending])
  const heading = useRef<HTMLHeadingElement>(null)
  const previous = useRef(step)
  useEffect(() => {
    if (previous.current !== step) heading.current?.focus()
    previous.current = step
  }, [step])
  const weights = summarizeWeights(friends.map(({ guardian }) => BigInt(guardian.weight)))
  if (!active) return null
  return <article className="flow setup-flow">
    <Stepper steps={steps} current={step} />
    <h1 tabIndex={-1} ref={heading}>{headings[step]}</h1>
    {message && <p role="alert" className="error">{message}</p>}
    {activity && <p className="notice" role="status" data-testid="setup-working"><progress aria-label={activity} /> {activity}</p>}
    {step === 0 && <AccountPassword account={account} busy={!!activity} canContinue={canWrite}
      onContinue={setup.chooseAccount} />}
    {step === 1 && backend && <>
      <FriendsEditor backend={backend} friends={friends} onChange={setup.setFriends} />
      <label>Wait before changing friends in the future
        <select value={delay.toString()} data-testid="setup-delay" onChange={e => setup.setDelay(BigInt(e.target.value))}>
          {delays.map(option => <option key={option.label} value={option.seconds.toString()}>{option.label}</option>)}
        </select>
      </label>
      <p>First-time protection starts as soon as your wallet confirms it. This waiting period gives you time to cancel later changes. A replacement follows the waiting period chosen in your current setup.</p>
      <div className="button-row"><button className="secondary" onClick={setup.editPassword}>Back</button>
        <button data-testid="setup-next-friends" disabled={!weights.reachable} onClick={() => { setup.setMessage(''); setup.setStep(2) }}>Review protection</button></div>
    </>}
    {step === 2 && account && <>
      <p>Protect <AddressChip address={account} /> on {session.networkName} with your password and these friends.</p>
      <ul className="friend-list" aria-label="Friends in this setup">{friends.map(({ guardian, resolved }, i) =>
        <li key={resolved}><strong>{guardian.label || (guardian.kind === 'ens' ? guardian.ensName : undefined) || `Friend ${i + 1}`}</strong>
          {guardian.kind === 'ens' && guardian.label && <span>{guardian.ensName}</span>}
          <AddressChip address={resolved} /><span>{formatPoints(BigInt(guardian.weight))} points</span></li>)}</ul>
      <p>{weights.description}</p>
      <p>Waiting period for future changes: {delays.find(d => d.seconds === delay)?.label.toLowerCase()}.</p>
      {state?.active && <p>Your current friends can still help until this change is activated. Keep your current kit during the waiting period.</p>}
      {state?.pending && <p>Confirming this setup will replace the change already waiting for activation.</p>}
      <div className="button-row">{!prepared && <button className="secondary" disabled={!!activity} onClick={() => setup.setStep(1)}>Back</button>}
        <button data-testid="setup-submit" disabled={!canWrite || !!activity} onClick={() => void setup.submit()}>
          {setup.transaction ? 'Check setup transaction' : prepared ? 'Retry setup' : 'Confirm and protect my account'}</button></div>
      {prepared && <div className="notice"><p>Your encrypted kit is ready. Keep a copy while waiting for confirmation.</p>
        <DownloadKit encrypted={prepared.encrypted} onDownload={() => setDownloaded(true)} />
        {downloaded && !activity && <button type="button" className="secondary" onClick={() => {
          setup.startOver(); setDownloaded(false)
        }}>I saved this kit. Start over</button>}</div>}
    </>}
    {step === 3 && confirmed && prepared && <SaveKit encrypted={prepared.encrypted} context={prepared.context} pending={pendingChange}
      downloaded={downloaded} onDownload={() => setDownloaded(true)} onFinish={() => setSaved(true)} />}
  </article>
}
