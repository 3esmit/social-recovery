import { useCallback, useEffect, useRef, useState } from 'react'
import { isAddressEqual, type Address, type Hex } from 'viem'
import type { RecoveryBackend, RecoveryState } from '../../backends/types'
import { TransactionNotAppliedError } from '../../backends/types'
import { buildWitness, recoveryDigest, sortedApprovals, type Approval, type Context, type Recovery } from '../../core/smr/model'
import { createSuccessorKit, parseKit, parseLocator, restoreKit, serializeKit, serializeLocator } from '../../core/smr/kit'
import { decodeResponseFragment, matchApprovalResponse } from '../../core/smr/payloads'
import { LocalProofError, proveRecovery } from '../../core/smr/prover'
import { checkActive, checkAvailable, finishFragment, makeBook, RecoveryNotice, rotated, trustedContext,
  type OpenProtection, type RequestBook } from './recovery'

interface Prepared {
  request: Recovery
  kitText: string
  locatorText: string
  epoch: bigint
  label: string
  message: string
}

interface Scheduled {
  context: Context
  request: Recovery
  digest: Hex
}

export function useRecovery(backend: RecoveryBackend | null, active = true) {
  const [open, setOpen] = useState<OpenProtection | null>(null)
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [book, setBook] = useState<RequestBook | null>(null)
  const [replies, setReplies] = useState<Record<number, Approval>>({})
  const [excluded, setExcluded] = useState<Set<number>>(new Set())
  const [scheduled, setScheduled] = useState<Scheduled | null>(null)
  const [state, setState] = useState<RecoveryState | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [proving, setProving] = useState(false)
  const proofSignal = useRef<AbortSignal | null>(null)
  const [confirming, setConfirming] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const pending = useRef<Hex | null>(null)
  const revision = useRef(0)
  const clearPrivate = useCallback(() => {
    setOpen(null)
    setPrepared(null)
    setBook(null)
    setReplies({})
    setExcluded(new Set())
  }, [])
  const reset = useCallback(() => {
    controller.current?.abort()
    controller.current = null
    pending.current = null
    clearPrivate()
    setScheduled(null)
    setState(null)
    setBusy('')
    setError('')
    setPollError('')
    setConfirming(false)
    setProving(false)
  }, [clearPrivate])

  const identity = backend && [backend.deployment.chainId, backend.deployment.module, backend.deployment.account, backend.deployment.manifestDigest].join('/')
  useEffect(() => { reset(); return () => controller.current?.abort() }, [identity, reset])
  useEffect(() => {
    return () => {
      controller.current?.abort()
      controller.current = null
      setBusy('')
    }
  }, [backend, active])

  async function run(label: string, failure: string, work: (b: RecoveryBackend, signal: AbortSignal) => Promise<void>) {
    if (!active || !backend || controller.current) return false
    const job = new AbortController()
    controller.current = job
    revision.current++
    setError('')
    setBusy(label)
    try {
      await work(backend, job.signal)
      return !job.signal.aborted
    } catch (e) {
      if (!job.signal.aborted) setError(e instanceof RecoveryNotice || e instanceof LocalProofError ? e.message : failure)
      return false
    } finally {
      if (controller.current === job) {
        controller.current = null
        setBusy('')
      }
    }
  }

  function unlock(input: string | Uint8Array, receipt: string, password: string) {
    return run('Opening your encrypted kit…', 'We couldn’t open this kit. Check its password, receipt and network, then try again.', async (b, signal) => {
      const locator = parseLocator(receipt)
      const ctx = trustedContext(b, locator)
      const bundle = typeof input === 'string' ? parseKit(input) : {locator, envelope: input}
      if (serializeLocator(bundle.locator) !== serializeLocator(locator)) throw new RecoveryNotice('This receipt belongs to a different kit. Choose the receipt you saved with this backup.')
      await b.verifyDeployment(ctx, locator.manifestDigest)
      const latest = await b.readState(ctx.account)
      checkActive(latest, locator)
      if (latest.queued) throw new RecoveryNotice('A recovery is already waiting. Open protection status to see its deadline or finish it.')
      signal.throwIfAborted()
      const restored = await restoreKit(password, locator, bundle.envelope, latest.active!, {...ctx, epoch: latest.epoch, manifestDigest: b.deployment.manifestDigest})
      signal.throwIfAborted()
      setOpen({locator, restored})
      setState(latest)
    })
  }

  function prepare(newOwner: Address | null, password: string, label: string, message: string) {
    return run('Preparing and checking your next recovery kit…', 'We couldn’t prepare the next kit. Connect the wallet you want to receive the account and approve its ownership check.', async (b, signal) => {
      if (!open || !newOwner) throw new RecoveryNotice('Connect the new wallet, then open your current kit.')
      const ctx = trustedContext(b, open.locator)
      const latest = await b.readState(ctx.account)
      checkAvailable(latest, open)
      if (isAddressEqual(ctx.account, newOwner) || isAddressEqual(ctx.module, newOwner)) {
        throw new RecoveryNotice('Choose a wallet you control as the new owner. The recovery module and the protected account cannot take ownership.')
      }
      if (isAddressEqual(latest.owner, newOwner)) throw new RecoveryNotice('This wallet already controls the account. Connect the new wallet you want to use.')
      if (latest.epoch === (1n << 64n) - 1n) throw new RecoveryNotice('This protection has reached its last epoch. Review the account’s other recovery options.')
      const epoch = latest.epoch + 1n
      const next = await createSuccessorKit(password, {...ctx, epoch, manifestDigest: open.locator.manifestDigest}, open.restored)
      signal.throwIfAborted()
      // Deadline follows the chain clock. It limits admission; finalization uses a separate window.
      const request: Recovery = {account: ctx.account, epoch: latest.epoch, nonce: latest.nonce, newOwner,
        nextCommitment: next.policy.commitment, nextSalt: next.policy.salt, validUntil: Math.min(2 ** 48 - 1, latest.blockTimestamp + 7 * 86400)}
      await b.confirmNewOwner(ctx, request)
      signal.throwIfAborted()
      setPrepared({request, epoch, kitText: serializeKit(next), locatorText: serializeLocator(next.locator), label, message})
    })
  }

  function invite() {
    return run('Checking your protection…', 'We couldn’t create invitations. Check the network and reopen your kit if protection changed.', async (b, signal) => {
      if (!open || !prepared) throw new Error('Missing backup')
      const latest = await b.readState(open.locator.account)
      checkAvailable(latest, open, prepared.request)
      signal.throwIfAborted()
      setBook(makeBook(open, prepared.request, prepared.label, prepared.message))
      setPrepared(null)
      setState(latest)
    })
  }

  function collect(text: string) {
    return run('Checking your friend’s reply…', 'This reply could not be verified. Ask your friend to sign their current invitation and send the reply again.', async (b, signal) => {
      if (!book || !open) throw new Error('Missing request')
      const decoded = decodeResponseFragment(text, book.context.chainId)
      const index = book.invitations.findIndex(i => i.kind === decoded.kind && isAddressEqual(i.signer, decoded.signer))
      if (index < 0) throw new RecoveryNotice('This reply is from a different wallet. Ask your friend to use the wallet named in their invitation.')
      matchApprovalResponse(book.invitations[index], decoded)
      const approval = {kind: decoded.kind, signature: decoded.signature, signer: decoded.signer}
      checkAvailable(await b.readState(book.context.account), open, book.request)
      await b.verifyApproval(book.context, book.request, approval)
      signal.throwIfAborted()
      setReplies(old => ({...old, [index]: approval}))
    })
  }

  function select(index: number, included: boolean) {
    if (controller.current || pending.current) return
    setExcluded(old => {
      const next = new Set(old)
      if (included) next.delete(index)
      else next.add(index)
      return next
    })
  }

  function schedule() {
    return run('Preparing your recovery proof…', 'Scheduling could not finish. Check the network and deadline. If a wallet stopped accepting its signature, choose another approved friend and retry.', async (b, signal) => {
      if (!book || !open) throw new Error('Missing request')
      const {context, request} = book
      const digest = recoveryDigest(context.chainId, context.module, request)
      const earlier = pending.current
      if (!earlier) {
        checkAvailable(await b.readState(context.account), open, request)
        await b.verifyDeployment(context, open.locator.manifestDigest)
        const chosen = sortedApprovals(Object.entries(replies).filter(([i]) => !excluded.has(Number(i))).map(([, approval]) => approval))
        await Promise.all(chosen.map(approval => b.verifyApproval(context, request, approval)))
        signal.throwIfAborted()
        const {witness, tag} = buildWitness(open.restored.scope, open.restored.key, open.restored.guardians, open.restored.threshold, digest, chosen)
        let proof: Hex
        proofSignal.current = signal
        setProving(true)
        try {
          proof = await proveRecovery(witness, open.locator.manifestDigest, s => { if (!signal.aborted) setBusy(s) }, signal, context.chainId)
        } finally {
          if (proofSignal.current === signal) {
            proofSignal.current = null
            setProving(false)
          }
          witness.key.fill(0)
          witness.root.fill(0)
          witness.threshold = witness.count = 0
          for (const row of witness.rows) {
            row.slot = row.weight = row.kind = 0
            row.address.fill(0)
            row.blind.fill(0)
            for (const sibling of row.siblings) sibling.fill(0)
          }
        }
        signal.throwIfAborted()
        checkAvailable(await b.readState(context.account), open, request)
        signal.throwIfAborted()
        setBusy('Confirm scheduling in your wallet…')
        const hash = await b.schedule(context, request, chosen, tag, proof)
        // A public finishing link survives reloads with no password, openings or signatures.
        if (!signal.aborted) {
          history.replaceState(history.state, '', '/owner/recover' + finishFragment(context, request))
          pending.current = hash
          setConfirming(true)
        }
        signal.throwIfAborted()
      }
      setBusy('Waiting for scheduling confirmation…')
      try { await b.waitForSuccess(earlier ?? pending.current!) }
      catch (err) {
        if (err instanceof TransactionNotAppliedError && !signal.aborted) { pending.current = null; setConfirming(false) }
        throw err
      }
      const latest = await b.readState(context.account)
      signal.throwIfAborted()
      if (latest.queued?.digest !== digest && !rotated(latest, request)) {
        pending.current = null
        setConfirming(false)
        throw new RecoveryNotice('This request is no longer queued. Check protection status before collecting fresh approvals.')
      }
      setScheduled({context, request, digest})
      setState(latest)
      pending.current = null
      setConfirming(false)
      clearPrivate()
    })
  }

  const watchAccount = scheduled?.context.account ?? open?.locator.account
  useEffect(() => {
    if (!active || !backend || !watchAccount) return
    let alive = true
    let polling = false
    async function refresh() {
      if (polling || controller.current) return
      polling = true
      const ticket = revision.current
      try {
        const next = await backend!.readState(watchAccount!)
        if (alive && ticket === revision.current && !controller.current) { setState(next); setPollError('') }
      } catch { if (alive && ticket === revision.current) setPollError('We couldn’t refresh the network time. Check your connection before continuing.') }
      finally { polling = false }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 3000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [active, backend, watchAccount])

  function advance() {
    return run('Advancing the local demo clock…', 'The clock didn’t advance. Check that your wallet is on the local demo and try again.', async (b, signal) => {
      if (!scheduled || !b.canAdvanceLocalTime) throw new Error('Local only')
      const {context, digest} = scheduled
      const latest = await b.readState(context.account)
      if (latest.queued?.digest !== digest) throw new Error('Different recovery')
      const seconds = latest.queued.executeAfter - latest.blockTimestamp
      if (seconds > 0) await b.advanceLocalTime(context, seconds)
      const next = await b.readState(context.account)
      signal.throwIfAborted()
      setState(next)
    })
  }

  function complete(expire = false) {
    return run(expire ? 'Clearing the expired request…' : 'Finalizing your recovery…', 'The transaction could not be confirmed. Check the network and the request’s time window, then retry.', async (b, signal) => {
      if (!scheduled) throw new Error('No queued request')
      const {context, request, digest} = scheduled
      const latest = await b.readState(context.account)
      if (latest.queued?.digest !== digest) {
        setState(latest)
        if (rotated(latest, request)) return
        throw new RecoveryNotice('This request is no longer queued. Check the current protection before starting again.')
      }
      const {executeAfter, executeUntil} = latest.queued
      if (expire ? latest.blockTimestamp <= executeUntil : latest.blockTimestamp < executeAfter || latest.blockTimestamp > executeUntil) {
        setState(latest)
        throw new RecoveryNotice('The network time is outside the window for this action. Check the displayed dates and retry when available.')
      }
      signal.throwIfAborted()
      const hash = expire ? await b.expire(context, digest) : await b.finalize(context, request)
      await b.waitForSuccess(hash)
      const next = await b.readState(context.account)
      signal.throwIfAborted()
      setState(next)
      if (!expire && !rotated(next, request)) throw new RecoveryNotice('The account readback did not confirm the new owner and policy. Check protection status before using the wallet.')
    })
  }

  function cancelProof() {
    const job = controller.current
    if (job && job.signal === proofSignal.current) job.abort()
  }

  function cancel(walletAddress: Address | null) {
    return run('Cancelling your recovery…', 'The recovery could not be cancelled. Check the connected owner wallet and current account status.', async (b, signal) => {
      if (!scheduled || !walletAddress) throw new Error('No scheduled recovery or connected wallet')
      const {context, digest} = scheduled
      const latest = await b.readState(context.account)
      if (latest.queued?.digest !== digest || !isAddressEqual(latest.owner, walletAddress)) {
        setState(latest)
        throw new RecoveryNotice('The recovery or current owner has changed. Check protection status.')
      }
      signal.throwIfAborted()
      const hash = await b.veto(context, digest)
      await b.waitForSuccess(hash)
      const next = await b.readState(context.account)
      signal.throwIfAborted()
      setState(next)
      if (next.queued?.digest === digest) throw new RecoveryNotice('The recovery is still scheduled. Check protection status.')
    })
  }

  return {open, prepared, book, scheduled, replies, excluded, state, busy, confirming, proving, error: error || pollError,
    unlock, prepare, invite, collect, select, schedule, cancelProof, advance, complete, cancel, reset}
}
