import { useEffect, useMemo, useRef } from 'react'
import { serializeKit, serializeLocator } from '../../core/smr/kit'
import { useAppSession } from '../../session'
import { BackupFiles } from '../../ui/BackupFiles'
import { AddressChip, Stepper } from '../../ui/shared'
import { AccountPassword } from './AccountPassword'
import { FriendsEditor, walletKind } from './FriendsEditor'
import { useOwnerSetup } from './useOwnerSetup'
import { summarizeWeights } from './weights'

const steps = ['Account and password', 'Friends', 'Review', 'Back up and protect']
const headings = ['Protect my account', 'Choose your recovery friends', 'Review your protection', 'Save your recovery kit']

interface SetupProps {
  active?: boolean
  onBackupPendingChange?: (pending: boolean) => void
}

export function OwnerSetup({ active = true, onBackupPendingChange }: SetupProps = {}) {
  const session = useAppSession()
  const setup = useOwnerSetup({ ...session, canWrite: active && session.canWrite })
  const { account, backend, canWrite } = session
  const { step, state, friends, threshold, message, activity, kit, finished } = setup
  const backupPending = !finished && (!!kit || (step === 2 && !!activity))
  const files = useMemo(() => kit && ({
    kitText: serializeKit(kit), locatorText: serializeLocator(kit.locator), epoch: kit.locator.epoch,
  }), [kit])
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
  const weights = summarizeWeights(friends.map(friend => friend.weight), threshold)
  if (!active) return null
  const proposal = state?.pendingPolicy
  const activationDate = proposal && proposal.candidate.commitment === kit?.policy.commitment && new Date(proposal.activateAfter * 1000)
  return <article className="flow setup-flow">
    <Stepper steps={steps} current={step} />
    <h1 tabIndex={-1} ref={heading}>{finished ? 'Protection status' : headings[step]}</h1>
    {message && <p role="alert" className="error">{message}</p>}
    {activity && <p className="notice" role="status" data-testid="setup-working"><progress aria-label={activity} /> {activity}</p>}
    {step === 0 && <AccountPassword account={account} busy={!!activity} canContinue={canWrite} onContinue={setup.chooseAccount} />}
    {step === 1 && backend && <>
      <FriendsEditor backend={backend} networkName={session.networkName} friends={friends} onChange={setup.setFriends}
        threshold={threshold} onThreshold={setup.setThreshold} />
      <div className="button-row"><button className="secondary" onClick={setup.restart}>Back</button>
        <button data-testid="setup-next-friends" disabled={!weights.reachable || !canWrite}
          onClick={() => setup.setStep(2)}>Review protection</button></div>
    </>}
    {step === 2 && account && state && <>
      <p>Protect <AddressChip address={account} /> on {session.networkName} with your password and these friends.</p>
      <ul className="friend-list" aria-label="Friends in this setup">{friends.map((friend, i) =>
        <li key={friend.address}><strong>{friend.label || `Friend ${i + 1}`}</strong>{' '}<AddressChip address={friend.address} />
          <span>{walletKind(friend.kind)} · {friend.weight} {friend.weight === 1 ? 'point' : 'points'}</span></li>)}</ul>
      <p>{threshold} {threshold === 1 ? 'point is' : 'points are'} needed. {weights.description}</p>
      <p>After you propose this protection, it can be activated in {state.delay % 86400 === 0
        ? `${state.delay / 86400} ${state.delay === 86400 ? 'day' : 'days'}` : `${state.delay} seconds`}.
        {' '}Anyone can activate it then. You can cancel the proposal while it is waiting.</p>
      {state.active && <p>Keep your current kit until the new protection is active. Your current friends can still help during the wait.</p>}
      {state.pendingPolicy && <p>Submitting this proposal replaces the change already waiting and restarts its waiting period.</p>}
      {state.queued && <p>A recovery is already scheduled. It must finish, expire or be cancelled before this proposal can activate.</p>}
      <div className="button-row"><button className="secondary" disabled={!!activity} onClick={() => setup.setStep(1)}>Back</button>
        <button data-testid="setup-submit" disabled={!canWrite || !!activity} onClick={() => void setup.prepare()}>Prepare encrypted kit</button></div>
    </>}
    {step === 3 && files && !finished && <>
      <p>The app has tested this kit with your password. Save the kit and its separate receipt somewhere you can reach from a new device.</p>
      <BackupFiles kit={files} busy={!!activity || !canWrite} onContinue={() => void setup.propose()}
        actionTestId="setup-finish" actionLabel={setup.transaction ? 'Check setup transaction' : state?.installed ? 'Propose updated protection' : 'Install recovery protection'} />
      {!setup.transaction && !activity && <button type="button" className="secondary" onClick={setup.restart}>Start a new setup</button>}
    </>}
    {finished && <div data-testid="setup-complete" className="notice" role="status">
      <h2>{activationDate ? 'Your protection is waiting for activation' : 'Your protection is active'}</h2>
      {activationDate && <p>Activate after <time dateTime={activationDate.toISOString()}>{activationDate.toLocaleString()}</time>.
        {' '}Open protection status at that time to activate your policy.</p>}
      <a className="button-link" href="/owner/status">View protection status</a>
    </div>}
  </article>
}
