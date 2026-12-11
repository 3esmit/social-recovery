import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { getTypesForEIP712Domain, isAddressEqual } from 'viem'
import { typedRecovery, recoveryDigest } from '../core/smr/model'
import { decodeRequestFragment, encodeResponseFragment, type ApprovalResponse, type Invitation } from '../core/smr/payloads'
import { sanitizeDisplayText } from '../core/validation'
import { useAppSession } from '../session'
import { AddressChip, CopyButton, Stepper } from '../ui/shared'
import { useGuardianApproval } from './useGuardianApproval'

const steps = ['Review request', 'Confirm with your friend', 'Send your reply']

function PasteRequest({ onOpen, problem }: { onOpen: (input: string) => void; problem?: string }) {
  const [input, setInput] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    onOpen(input)
  }
  return <section className="card" aria-labelledby="read-invitation">
    <h2 id="read-invitation">Open your friend’s request</h2>
    {problem && <>
      <p className="error" role="alert">This request could not be opened. Ask your friend to send a fresh link, then paste it below.</p>
      <details><summary>Technical details</summary><p>{problem}</p></details>
    </>}
    <form onSubmit={submit}>
      <label htmlFor="guardian-request">Request link or payload</label>
      <textarea id="guardian-request" data-testid="guardian-request-input" rows={3} value={input}
        autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={e => setInput(e.target.value)} />
      <button type="submit" data-testid="guardian-open-request" disabled={!input.trim()}>Open request</button>
    </form>
  </section>
}

function ShareResponse({ response }: { response: ApprovalResponse }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  const url = new URL('/owner/recover', window.location.origin)
  url.hash = encodeResponseFragment(response)
  return <section className="card" aria-labelledby="share-reply">
    <h2 tabIndex={-1} id="share-reply" ref={heading}>Send this back to your friend</h2>
    <p>Your approval is signed. Send this reply privately to the friend you spoke with so they can schedule the recovery.</p>
    <CopyButton value={url.href} label="Copy response link" testId="guardian-copy-response" />
    <details><summary>Technical details</summary>
      <label htmlFor="guardian-response">Response link</label>
      <input readOnly id="guardian-response" data-testid="guardian-response" value={url.href} onFocus={e => e.target.select()} />
    </details>
  </section>
}

function duration(seconds: number) {
  const units = [['day', 86_400], ['hour', 3_600], ['minute', 60], ['second', 1]] as const
  const parts: string[] = []
  for (const [unit, size] of units) {
    const count = Math.floor(seconds / size)
    if (count) parts.push(`${count} ${unit}${count === 1 ? '' : 's'}`)
    seconds %= size
  }
  return parts.join(', ') || 'No waiting period'
}

function formatDeadline(seconds: number) {
  const date = new Date(seconds * 1000)
  return Number.isNaN(date.valueOf()) ? `Unix timestamp ${seconds}` : date.toLocaleString(undefined, { timeZoneName: 'short' })
}

function RequestSummary({ invitation, networkName, delay, allowWalletExport }: {
  invitation: Invitation; networkName: string; delay?: number; allowWalletExport: boolean
}) {
  const { request, chainId, module } = invitation
  const typed = typedRecovery(chainId, module, request)
  const signingData = JSON.stringify({
    ...typed, types: { ...typed.types, EIP712Domain: getTypesForEIP712Domain({ domain: typed.domain }) },
  }, (_, value: unknown) => typeof value === 'bigint' ? value.toString() : value)
  return <section className="card" aria-labelledby="guardian-review">
    <h2 id="guardian-review">Review the request</h2>
    <p>A friend asks you to help recover <AddressChip address={request.account} />. If enough friends approve, control of this account can move to <AddressChip address={request.newOwner} /> after the waiting period.</p>
    <p>Your approval also authorizes the next recovery policy. Its commitment is in Technical details below.</p>
    <dl>
      <dt>Network</dt><dd>{networkName} (chain {chainId})</dd>
      <dt>Recovery module</dt><dd><AddressChip address={module} /></dd>
      <dt>Last time to schedule</dt><dd>{formatDeadline(request.validUntil)}</dd>
      <dt>Waiting period after scheduling</dt><dd>{delay === undefined ? 'Checking the network…' : duration(delay)}</dd>
      <dt>Your enrolled {invitation.kind === 1 ? 'smart wallet' : 'wallet'}</dt><dd><AddressChip address={invitation.signer} /></dd>
    </dl>
    {(invitation.label || invitation.message) && <div className="requester-note">
      <h3>Message from the requester (not verified)</h3>
      {invitation.label && <p>{invitation.label}</p>}
      {invitation.message && <p>{invitation.message}</p>}
    </div>}
    <details><summary>Technical details</summary>
      <dl>
        <dt>Account</dt><dd><code>{request.account}</code></dd>
        <dt>New owner</dt><dd><code>{request.newOwner}</code></dd>
        <dt>Recovery module</dt><dd><code>{module}</code></dd>
        <dt>Guardian signer</dt><dd><code>{invitation.signer}</code></dd>
        <dt>Signing method</dt><dd>{invitation.kind === 0 ? 'Ethereum signing key' : 'ERC-1271 smart wallet'}</dd>
        <dt>Policy epoch</dt><dd>{String(request.epoch)}</dd>
        <dt>Request nonce</dt><dd>{String(request.nonce)}</dd>
        <dt>Successor policy commitment</dt><dd><code>{request.nextCommitment}</code></dd>
        <dt>Successor policy salt</dt><dd><code>{request.nextSalt}</code></dd>
        <dt>Request digest</dt><dd><code>{recoveryDigest(chainId, module, request)}</code></dd>
      </dl>
      {allowWalletExport && <CopyButton value={signingData} label="Copy typed request for smart wallet" />}
    </details>
  </section>
}

function ReviewRequest({ invitation }: { invitation: Invitation }) {
  const session = useAppSession()
  const approval = useGuardianApproval(invitation, session)
  const smartWallet = invitation.kind === 1
  const wrongNetwork = session.walletAddress && session.walletChainId !== invitation.chainId
  return <>
    <Stepper steps={steps} current={approval.response ? 2 : approval.confirmed ? 1 : 0} />
    {approval.response ? <ShareResponse response={approval.response} /> : <>
      <RequestSummary invitation={invitation} networkName={session.networkName} delay={approval.read?.delay} allowWalletExport={approval.canImport} />
      <section className="card" aria-labelledby="guardian-confirm">
        <h2 id="guardian-confirm">Confirm with your friend</h2>
        <p>Call your friend on a number you already know. Check the full account and new owner addresses together before signing.</p>
        <p>Once you share your signature, your friend can submit it before the deadline. You cannot take back a delivered copy. If your approval is used, your wallet address and signature become public.</p>
        <label><input type="checkbox" data-testid="guardian-confirm-friend" checked={approval.confirmed} disabled={!!approval.progress}
          onChange={e => approval.setConfirmed(e.target.checked)} /> I spoke with my friend and confirmed the account and its new owner.</label>
        {!session.walletAddress && !smartWallet ? <p>Connect a wallet on {session.networkName} to continue.</p> : wrongNetwork ?
          <p role="alert">Switch to {session.networkName} in your wallet before approving.</p> :
          !approval.signingWalletMatches && !smartWallet && <p role="alert">This invitation names a different wallet. Connect the wallet your friend enrolled.</p>}
        {!session.backend && <p role="status">The recovery network is unavailable. Check the connection above and reload.</p>}
        {approval.read?.problem && <div><p role="alert">{approval.read.problem}</p>
          <button type="button" className="secondary" onClick={approval.refresh}>Refresh account</button></div>}
        {(!smartWallet || approval.signingWalletMatches) && <button type="button" data-testid="guardian-approve-signature"
          disabled={!approval.canSign} onClick={() => void approval.approve(false)}>Sign an approval</button>}
        {smartWallet && <div>
          <h3>Use your smart wallet’s approval process</h3>
          <p>Copy the typed request from Technical details. Review it in the enrolled smart wallet on the network above. Once the wallet has all required confirmations, paste its final signature here.</p>
          <label htmlFor="guardian-contract-signature">Signature from your smart wallet</label>
          <textarea id="guardian-contract-signature" autoComplete="off" spellCheck={false} maxLength={8192} value={approval.signature}
            onChange={event => approval.setSignature(event.target.value)} />
          <button type="button" data-testid="guardian-import-signature" disabled={!approval.canImport || !approval.signature.trim()}
            onClick={() => void approval.approve(true)}>Verify smart wallet approval</button>
        </div>}
        {approval.progress && <p role="status">{approval.progress}</p>}
        {approval.problem && <p role="alert" className="error">{approval.problem}</p>}
      </section>
    </>}
  </>
}

export function GuardianPage() {
  const { backend, chainId, walletAddress, walletChainId } = useAppSession()
  const [input, setInput] = useState(() => window.location.hash)
  useEffect(() => {
    const readLocation = () => setInput(window.location.hash)
    window.addEventListener('hashchange', readLocation)
    return () => window.removeEventListener('hashchange', readLocation)
  }, [])
  const { invitation, problem } = useMemo(() => {
    if (!input) return {}
    try {
      const decoded = decodeRequestFragment(input, chainId)
      if (backend && (!isAddressEqual(decoded.module, backend.deployment.module) ||
          !isAddressEqual(decoded.request.account, backend.deployment.account))) {
        throw new Error('The invitation names a different account or recovery module.')
      }
      return { invitation: decoded }
    } catch (cause) {
      return { problem: cause instanceof Error ? sanitizeDisplayText(cause.message.slice(0, 200)) : 'Unrecognized request format.' }
    }
  }, [backend, chainId, input])
  return <>
    <h1>Help a friend recover their account</h1>
    {invitation ? <ReviewRequest key={JSON.stringify([input, walletAddress, walletChainId])} invitation={invitation} />
      : <PasteRequest onOpen={setInput} problem={problem} />}
  </>
}
