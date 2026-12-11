import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isAddress } from 'viem'
import { CalldataPreview } from '../CalldataPreview'
import { decodeRecoveryCalldata } from '../core/calldata'
import { decodeRequestFragment, encodeResponseFragment, pastedFragment, sanitizeDisplayText, type ApprovalRequest, type ApprovalResponse } from '../core/payloads'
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

function FriendIdentity({ approval, request }: {
  approval: ReturnType<typeof useGuardianApproval>
  request: ApprovalRequest
}) {
  const { backend, walletAddress, canWrite } = useAppSession()
  return <fieldset disabled={Boolean(approval.progress || approval.submitted)}>
    <legend>How are you listed?</legend>
    {request.suggestedSigner && <p>Your friend sent this invitation to {isAddress(request.suggestedSigner)
      ? <AddressChip address={request.suggestedSigner} /> : <strong>{request.suggestedSigner}</strong>}.</p>}
    {!approval.useEns && walletAddress && request.suggestedSigner && isAddress(request.suggestedSigner) &&
      walletAddress.toLowerCase() !== request.suggestedSigner.toLowerCase() &&
      <p role="status">This invitation names a different wallet. Connect the invited wallet or choose the ENS name your friend enrolled.</p>}
    <label><input type="radio" name="guardian-identity" checked={!approval.useEns}
      onChange={() => approval.selectIdentity(false)} /> My connected wallet</label>
    {backend?.capabilities.supportsEns && <label><input type="radio" name="guardian-identity"
      data-testid="guardian-use-ens" checked={approval.useEns} onChange={() => approval.selectIdentity(true)} /> I’m listed by my ENS name</label>}
    {approval.useEns && <>
      <label htmlFor="guardian-ens-name">Your ENS name</label>
      <input id="guardian-ens-name" data-testid="guardian-ens-name" value={approval.ensName} placeholder="carol.eth"
        maxLength={255} autoCorrect="off" autoCapitalize="none" spellCheck={false} onChange={e => approval.editName(e.target.value)} />
      <button type="button" className="secondary" data-testid="guardian-check-ens" disabled={!canWrite || !approval.ensName.trim()}
        onClick={() => void approval.checkName()}>Check ENS name</button>
      {approval.confirmedNode && walletAddress && <p role="status">Confirmed. This name points to <AddressChip address={walletAddress} />.</p>}
    </>}
  </fieldset>
}

function ShareResponse({ response }: { response: ApprovalResponse }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  const url = new URL('/owner/recover', window.location.origin)
  url.hash = encodeResponseFragment(response)
  return <section className="card" aria-labelledby="share-reply">
    <h2 tabIndex={-1} id="share-reply" ref={heading}>Send this back to your friend</h2>
    <p>{response.method === 'onchain'
      ? 'Your approval is confirmed. Your friend can see it automatically, or you can share this reply.'
      : 'Your approval is signed. Send this reply privately so your friend can submit it.'}</p>
    <CopyButton value={url.href} label="Copy response link" testId="guardian-copy-response" />
    <details><summary>Technical details</summary>
      <label htmlFor="guardian-response">Response link</label>
      <input readOnly id="guardian-response" data-testid="guardian-response" value={url.href} onFocus={e => e.target.select()} />
    </details>
  </section>
}

function ReviewRequest({ request }: { request: ApprovalRequest }) {
  const session = useAppSession()
  const unknown = decodeRecoveryCalldata(request.calldata).kind === 'unknown'
  const approval = useGuardianApproval(request, unknown, session)
  const { walletAddress, walletChainId, networkName, backend, signDigest } = session
  const current = approval.response ? 2 : approval.contactChecked ? 1 : 0
  return <>
    <Stepper steps={steps} current={current} />
    {approval.response ? <ShareResponse response={approval.response} /> : <>
      <section className="card" aria-labelledby="guardian-review">
        <h2 id="guardian-review">Review the request</h2>
        <p>{request.label ? 'The requester below asks' : 'A friend asks'} you to help recover account <AddressChip address={request.account} /> on <strong>{networkName}</strong> (chain {request.chainId}).</p>
        <CalldataPreview calldata={request.calldata} account={request.account} />
        {(request.label || request.message) && <div className="requester-note">
          <h3>Message from the requester (not verified)</h3>
          {request.label && <p>{request.label}</p>}
          {request.message && <p>{request.message}</p>}
        </div>}
      </section>
      <section className="card" aria-labelledby="guardian-confirm">
        <h2 id="guardian-confirm">Confirm with your friend</h2>
        <p>Call your friend on a number you already know. Check the account and the new owner’s full wallet address together before approving.</p>
        <FriendIdentity approval={approval} request={request} />
        <fieldset disabled={Boolean(approval.progress || approval.submitted)}>
          <legend>Before approving</legend>
          <label><input type="checkbox" data-testid="guardian-confirm-friend" checked={approval.contactChecked}
            onChange={e => approval.setContactChecked(e.target.checked)} /> I spoke with my friend and confirmed this request and its destination.</label>
          {unknown && <label className="call-warning"><input type="checkbox" data-testid="guardian-unknown-override"
            checked={approval.acceptUnknown} onChange={e => approval.setAcceptUnknown(e.target.checked)} />
            I understand this unrecognized call could do more than change the owner, and I verified the exact action.</label>}
        </fieldset>
        {!walletAddress ? <p>Connect your wallet to approve.</p> : walletChainId !== request.chainId &&
          <p role="alert">Switch to {networkName} in your wallet before approving.</p>}
        <div className="actions">
          <button type="button" data-testid="guardian-approve-onchain" disabled={!approval.ready}
            onClick={() => void approval.approve('onchain')}>{approval.submitted ? 'Check confirmation' : 'Approve onchain'}</button>
          {!approval.submitted && signDigest && backend?.capabilities.supportsOffchainSignature && <button type="button" className="secondary"
            data-testid="guardian-approve-signature" disabled={!approval.ready} onClick={() => void approval.approve('signature')}>Sign an approval</button>}
        </div>
        <p>Onchain approval costs a network fee. If your friend enrolled an ERC-1271 smart wallet, connect that wallet and use its onchain confirmation process.
          {signDigest && backend?.capabilities.supportsOffchainSignature &&
            ' You can also sign in your demo wallet and let your friend pay the network fee.'}</p>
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
  let request: ApprovalRequest | undefined
  let problem: string | undefined
  if (input) {
    try {
      const decoded = decodeRequestFragment(pastedFragment(input, 'request'), chainId)
      if (backend && decoded.recoveryContract.toLowerCase() !== backend.deployment.recoveryContract.toLowerCase()) {
        throw new Error('The request specifies a different recovery contract.')
      }
      request = decoded
    } catch (cause) {
      problem = cause instanceof Error ? sanitizeDisplayText(cause.message.slice(0, 200)) : 'Unrecognized request format.'
    }
  }
  return <>
    <h1>Help a friend recover their account</h1>
    {request ? <ReviewRequest key={JSON.stringify([input, walletAddress, walletChainId])} request={request} />
      : <PasteRequest onOpen={setInput} problem={problem} />}
  </>
}
