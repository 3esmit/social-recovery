import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Address } from 'viem'
import { listSavedKitAccounts, loadEncryptedKit } from '../../core/savedKit'
import type { RecoveryDeployment } from '../../backends/types'
import { MAX_FRAGMENT_LENGTH } from '../../core/payloads'
import { useAppSession } from '../../session'
import { AddressChip, shortAddress, Stepper } from '../../ui/shared'
import { CollectApprovals } from './CollectApprovals'
import { useRecovery } from './useRecovery'

const steps = ['Open your kit', 'Choose a wallet', 'Ask friends', 'Finish']

function UnlockForm({ deployment, defaultAccount, busy, onUnlock }: {
  deployment?: RecoveryDeployment; defaultAccount: Address | null; busy: boolean
  onUnlock(input: Blob | string, password: string): Promise<boolean>
}) {
  const accounts = deployment ? listSavedKitAccounts(deployment) : []
  const requested = new URLSearchParams(window.location.search).get('account')?.toLowerCase()
  const [chosen, setChosen] = useState('')
  const savedAccount = accounts.find(a => a === chosen) ?? accounts.find(a => a.toLowerCase() === requested)
    ?? accounts.find(a => a === defaultAccount) ?? accounts[0]
  const saved = deployment && savedAccount ? loadEncryptedKit({ ...deployment, account: savedAccount }) : null
  const [mode, setMode] = useState<'file' | 'paste' | 'saved'>(saved ? 'saved' : 'file')
  const [file, setFile] = useState<File | null>(null)
  const [text, setText] = useState('')
  const [show, setShow] = useState(false)
  const password = useRef<HTMLInputElement>(null)
  const usable = mode === 'saved' ? saved : mode === 'file' ? file : text.trim()
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!usable || !password.current?.value) return
    const task = onUnlock(usable, password.current.value)
    password.current.value = ''
    void task
  }
  return <form className="flow-body" onSubmit={submit}>
    <h2>Open your recovery kit</h2>
    <p>Your encrypted kit contains your list of friends. Open it here with the password you chose when you set up protection.</p>
    <fieldset className="choice-row"><legend>Where is your kit?</legend>
      <label><input type="radio" name="kit-source" checked={mode === 'file'} onChange={() => setMode('file')} /> Kit file</label>
      <label><input type="radio" name="kit-source" checked={mode === 'paste'} onChange={() => setMode('paste')} /> Paste kit text</label>
      {accounts.length > 0 && <label><input type="radio" name="kit-source" checked={mode === 'saved'} onChange={() => setMode('saved')} /> Saved on this device</label>}
    </fieldset>
    {mode === 'saved' && savedAccount && <div>
      {accounts.length > 1 && <label>Account for the saved kit<select value={savedAccount} data-testid="saved-kit-account"
        onChange={e => setChosen(e.target.value)}>
        {accounts.map(a => <option key={a} value={a}>{shortAddress(a)}</option>)}
      </select></label>}
      <p>Saved account <AddressChip address={savedAccount} /></p>
      {!saved && <p role="alert">This saved kit cannot be read. Choose a kit file or paste your backup instead.</p>}
    </div>}
    {mode === 'file' && <label>Recovery kit file<input type="file" accept="application/json,.json" data-testid="kit-file"
      required onChange={e => setFile(e.target.files?.[0] ?? null)} /></label>}
    {mode === 'paste' && <label>Encrypted kit text<textarea data-testid="kit-text" required spellCheck={false}
      maxLength={2 * 1024 * 1024} value={text} onChange={e => setText(e.target.value)} /></label>}
    <label>Recovery password<input data-testid="recovery-password" type={show ? 'text' : 'password'} ref={password} autoComplete="off" required /></label>
    <label className="checkbox-label"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> Show password</label>
    <button disabled={busy || !deployment || !usable} data-testid="unlock-kit">Unlock kit</button>
  </form>
}

function EarlierInvitationForm({ busy, onRestore }: { busy: boolean; onRestore(input: string): Promise<boolean> }) {
  const [invitation, setInvitation] = useState('')
  return <form className="flow-body" onSubmit={e => { e.preventDefault(); void onRestore(invitation) }}>
    <h2>Find an earlier invitation</h2>
    <p>This older kit needs a recovery link you previously sent for this protection. Check your messages or ask a friend for the original link. You’ll choose the new wallet in the next step.</p>
    <label>Earlier guardian invitation<textarea data-testid="earlier-invitation" required spellCheck={false}
      maxLength={MAX_FRAGMENT_LENGTH + 2048} value={invitation} onChange={e => setInvitation(e.target.value)} /></label>
    <button disabled={busy || !invitation.trim()} data-testid="check-earlier-invitation">Check invitation</button>
    <p>If you have a newer copy of the active kit, open that instead. If no invitation exists and you still control the account, set up protection again and save the new kit.</p>
  </form>
}

function DestinationForm({ wallet, account, busy, onStart }: {
  wallet: Address | null; account: Address; busy: boolean
  onStart(destination: string, label: string, message: string): Promise<boolean>
}) {
  const [manual, setManual] = useState(false)
  const [destination, setDestination] = useState('')
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const address = manual || !wallet ? destination.trim() : wallet
  return <form className="flow-body" onSubmit={e => { e.preventDefault(); void onStart(address, name, message) }}>
    <h2>Choose your new wallet</h2>
    <p>Your friends will approve moving control of <AddressChip address={account} /> to this wallet. Make sure you can open it.</p>
    {wallet && <fieldset><legend>Which wallet should control your account?</legend>
      <label><input name="destination" type="radio" checked={!manual} onChange={() => setManual(false)} /> My connected wallet</label>
      <AddressChip address={wallet} />
      <label><input name="destination" type="radio" checked={manual} onChange={() => setManual(true)} /> Another wallet I control</label>
    </fieldset>}
    {(manual || !wallet) && <label>New owner wallet address<input required data-testid="new-owner" spellCheck={false} autoCapitalize="none"
      value={destination} onChange={e => { setManual(true); setDestination(e.target.value) }} /></label>}
    <label>Your name (optional)<input data-testid="request-label" maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
    <label>Message to your friends (optional)<textarea data-testid="request-message" maxLength={512} value={message} onChange={e => setMessage(e.target.value)} /></label>
    <p>Only include details you want to share. Keep your password and kit private.</p>
    <button data-testid="make-invitations" disabled={busy || !address}>Create invitations</button>
  </form>
}

function replyFromLocation() {
  const hash = window.location.hash
  return window.location.pathname === '/owner/recover' && hash.startsWith('#response=') && hash.length <= MAX_FRAGMENT_LENGTH ? hash : ''
}

export function OwnerRecovery({ active = true }: { active?: boolean }) {
  const { backend, account, walletAddress, canWrite } = useAppSession()
  const flow = useRecovery(backend, active)
  const [reply, setReply] = useState('')
  useEffect(() => {
    if (!active) return
    const read = () => setReply(replyFromLocation())
    read()
    window.addEventListener('hashchange', read)
    window.addEventListener('popstate', read)
    return () => { window.removeEventListener('hashchange', read); window.removeEventListener('popstate', read) }
  }, [active])
  const step = flow.finished ? 3 : flow.request ? 2 : flow.unlocked ? 1 : 0
  const heading = useRef<HTMLHeadingElement>(null)
  const currentPart = flow.needsInvitation ? 'earlier invitation' : step
  const lastPart = useRef(currentPart)
  useEffect(() => {
    if (active && currentPart !== lastPart.current) heading.current?.focus()
    lastPart.current = currentPart
  }, [active, currentPart])
  if (!active) return null
  return <div className="flow-page">
    <h1 ref={heading} tabIndex={-1}>{flow.finished ? 'Account recovered' : 'Recover my account'}</h1>
    <Stepper steps={steps} current={step} />
    {reply && step < 2 && <p role="status">You have a friend’s reply. Open your kit and choose the same new wallet to check it.</p>}
    {flow.busy && <p role="status" aria-live="polite">{flow.busy}</p>}
    {flow.replyNotice && <p role="status">{flow.replyNotice}</p>}
    {flow.error && <p role="alert" className="error">{flow.error}</p>}
    {step === 0 && (flow.needsInvitation
      ? <EarlierInvitationForm busy={Boolean(flow.busy)} onRestore={flow.restoreInvitation} />
      : <UnlockForm deployment={backend?.deployment} defaultAccount={account} busy={Boolean(flow.busy)} onUnlock={flow.unlock} />)}
    {step === 1 && flow.unlocked && <DestinationForm wallet={walletAddress} account={flow.unlocked.kit.account}
      busy={Boolean(flow.busy)} onStart={flow.start} />}
    {step === 2 && flow.newOwner && <CollectApprovals key={reply} rows={flow.rows} newOwner={flow.newOwner} busy={Boolean(flow.busy)}
      canWrite={canWrite} awaitingExecution={flow.awaitingExecution} initialResponse={reply} onSelect={flow.select} onImport={flow.collect}
      onRefresh={() => void flow.refresh()} onRecover={() => void flow.execute()} />}
    {step === 2 && <p>Keep this tab open until recovery finishes. You can switch wallets here. If you close or reload the tab, open the kit again and paste saved signature replies.</p>}
    {step === 2 && <button className="secondary" disabled={Boolean(flow.busy) || flow.awaitingExecution} onClick={flow.editDestination}>Change new wallet</button>}
    {(flow.needsInvitation || step === 1 || step === 2) && <button className="secondary" disabled={Boolean(flow.busy)} onClick={flow.reset}>Close and lock kit</button>}
    {step === 3 && flow.newOwner && <div className="flow-body" data-testid="recovery-success">
      <p role="status">Your account is now controlled by <AddressChip address={flow.newOwner} />.</p>
      <p>Your protection was single-use. Set it up again and save a new kit for the next time you need help.</p>
      <a href={`/owner/setup?account=${flow.recoveredAccount}`}>Set up protection again</a>
      <button type="button" className="secondary" onClick={flow.reset}>Open another kit</button>
    </div>}
  </div>
}
