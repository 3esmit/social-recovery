import { useState } from 'react'
import { isAddressEqual, type Address } from 'viem'
import type { RecoveryBackend, RecoveryState } from '../../backends/types'
import { recoveryDigest, type Recovery } from '../../core/smr/model'
import { decodeFinalizeFragment } from '../../core/smr/payloads'
import { Icon } from '../../ui/Icon'
import { AddressChip, Countdown } from '../../ui/shared'
import { localDate } from '../../ui/time'

type Props = {
  backend: RecoveryBackend
  account: Address
  queue: NonNullable<RecoveryState['queued']>
  now: number
  delay: number
  disabled: boolean
  isOwner: boolean
  submit: (action: 'veto' | 'expire' | 'finalize', request?: Recovery) => Promise<void>
}

export function QueuedRecovery({ backend, account, queue, now, delay, disabled, isOwner, submit }: Props) {
  const { module, chainId } = backend.deployment
  const context = { chainId, module, account }
  const matches = (request: Recovery) => isAddressEqual(request.account, account) &&
    recoveryDigest(chainId, module, request) === queue.digest
  const parse = (text: string) => {
    const payload = decodeFinalizeFragment(text, chainId)
    if (!isAddressEqual(payload.module, module) || !matches(payload.request)) throw new Error('Different recovery')
    return payload.request
  }
  const [initial] = useState(() => {
    if (!window.location.hash.startsWith('#finalize=')) return { request: null, error: '' }
    try { return { request: parse(window.location.hash), error: '' } }
    catch { return { request: null, error: 'This link does not match the queued recovery. Ask for the public finish link or find the request on the network.' } }
  })
  const [request, setRequest] = useState<Recovery | null>(initial.request)
  const [error, setError] = useState(initial.error)
  const [text, setText] = useState('')
  const [searching, setSearching] = useState(false)
  const tooEarly = now < queue.executeAfter
  const expired = now > queue.executeUntil

  async function loadFromChain() {
    setSearching(true)
    setError('')
    try {
      const found = await backend.lookupQueuedRequest(context, queue.digest)
      if (!found || !matches(found)) throw new Error('Unavailable')
      setRequest(found)
    } catch {
      setError('The full request could not be found on this network. Ask for the public finish link and paste it below.')
    } finally { setSearching(false) }
  }

  return <section className="card status-card queued-status" aria-labelledby="queued-recovery" data-testid="status-queued">
    <span className="card-icon warning"><Icon name="clock" size={24}/></span>
    <h2 id="queued-recovery">A recovery is waiting</h2>
    <Countdown seconds={queue.executeAfter - now} delay={delay} expired={expired}/>
    <p>Friends have approved this request. The current owner can cancel it until someone finishes the recovery.</p>
    <dl><dt>Opens</dt><dd>{localDate(queue.executeAfter)}</dd><dt>Closes</dt><dd>{localDate(queue.executeUntil)}</dd></dl>
    {expired ? <p>The recovery window has closed. Anyone can clear the expired request.</p> :
      <p>Anyone with the public request and a wallet on this network can finish the recovery during its window.</p>}
    {request ? <p>Control will move to <AddressChip address={request.newOwner} />.</p> : !expired && <>
      <button type="button" className="secondary" aria-busy={searching || undefined} disabled={searching} onClick={() => void loadFromChain()}>
        {searching ? 'Looking up the request…' : 'Find request on the network'}
      </button>
      <details open={Boolean(error) || undefined}><summary>Paste the public finish link</summary>
        <form onSubmit={event => {
          event.preventDefault()
          try { setRequest(parse(text)); setError(''); setText('') }
          catch { setError('This link does not match the queued recovery. Ask the requester for its public finish link.') }
        }}>
          <label htmlFor="finish-link">Public finish link</label>
          <textarea id="finish-link" data-testid="status-finish-link" value={text} maxLength={16384} spellCheck={false}
            onChange={event => setText(event.target.value)} />
          <button type="submit">Check finish link</button>
        </form>
      </details>
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      {expired
        ? <button type="button" data-testid="status-expire" disabled={disabled} onClick={() => void submit('expire')}>Clear expired recovery</button>
        : <button type="button" data-testid="status-finalize" disabled={disabled || tooEarly || !request}
          onClick={() => request && void submit('finalize', request)}>Finalize recovery</button>}
      <button type="button" className="danger" data-testid="status-veto" disabled={disabled || !isOwner}
        onClick={() => void submit('veto')}>Cancel recovery</button>
    </div>
  </section>
}
