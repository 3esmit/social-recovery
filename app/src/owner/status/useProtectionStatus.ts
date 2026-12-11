import { useEffect, useRef, useState } from 'react'
import { isAddressEqual, type Address, type Hash } from 'viem'
import { TransactionNotAppliedError, type RecoveryBackend, type RecoveryState } from '../../backends/types'
import { recoveryDigest, type Recovery } from '../../core/smr/model'

type Action = 'activate' | 'cancel' | 'invalidate' | 'veto' | 'finalize' | 'expire' | 'advance' | 'uninstall'
type Submitted = {
  hash: Hash
  action: Action
  before: RecoveryState
  request?: Recovery
}
const changed = 'The account status has changed. Review the updated protection and try again.'

function confirmedMessage({ action, before, request }: Submitted, after: RecoveryState) {
  switch (action) {
    case 'activate':
      if (after.active?.commitment === before.pendingPolicy?.candidate.commitment &&
          after.epoch === before.pendingPolicy?.targetEpoch) return 'Your new protection is active.'
      break
    case 'cancel':
      if (!after.pendingPolicy && after.epoch === before.epoch && after.active?.commitment === before.active?.commitment) {
        return after.active ? 'Change cancelled. Your current protection is still active.' : 'First setup cancelled. You can propose a new setup.'
      }
      break
    case 'uninstall':
      if (!after.installed && !after.active && !after.pendingPolicy && !after.queued &&
          after.epoch === before.epoch && isAddressEqual(after.owner, before.owner)) return 'Recovery protection was uninstalled.'
      break
    case 'invalidate':
      if (after.epoch === before.epoch && after.nonce === before.nonce + 1n) {
        return 'Earlier approvals are invalid. Send a fresh request if you still need help.'
      }
      break
    case 'veto':
    case 'expire':
      if (!after.queued && after.epoch === before.epoch) {
        return action === 'veto' ? 'Recovery cancelled. Your friends would need to approve a new request.' : 'Expired recovery cleared. You can start a new request.'
      }
      break
    case 'finalize':
      if (request && after.installed && !after.queued && !after.pendingPolicy && after.epoch === request.epoch + 1n &&
          after.nonce === 0n && isAddressEqual(after.owner, request.newOwner) && after.active?.salt === request.nextSalt &&
          after.active?.commitment === request.nextCommitment) {
        return 'Recovery complete. Your new wallet controls the account. Keep the successor recovery kit safe.'
      }
  }
  return 'Transaction confirmed. Review the current owner and protection below.'
}

export function useProtectionStatus(backend: RecoveryBackend, account: Address, walletAddress: Address | null, canWrite: boolean) {
  const [state, setState] = useState<RecoveryState | null>(null)
  const [readError, setReadError] = useState('')
  const [message, setMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState<Submitted | null>(null)
  const [refreshCount, setRefreshCount] = useState(0)
  const refresh = () => setRefreshCount(value => value + 1)
  const inFlight = useRef(false)
  const writable = useRef<RecoveryBackend | null>(null)

  useEffect(() => {
    writable.current = canWrite ? backend : null
    return () => { writable.current = null }
  }, [backend, walletAddress, canWrite])

  useEffect(() => {
    let current = true
    let reading = false
    async function read() {
      if (reading) return
      reading = true
      try {
        const latest = await backend.readState(account)
        if (current) { setState(latest); setReadError('') }
      } catch {
        if (current) setReadError('We couldn’t read the account status. Check your network and refresh.')
      } finally { reading = false }
    }
    void read()
    const timer = window.setInterval(() => void read(), 4_000)
    return () => { current = false; window.clearInterval(timer) }
  }, [backend, account, refreshCount])

  async function confirm(sent: Submitted) {
    await backend.waitForSuccess(sent.hash)
    const after = await backend.readState(account)
    setSubmitted(null)
    setState(after)
    setMessage(confirmedMessage(sent, after))
  }

  async function submit(action: Action, request?: Recovery) {
    if (inFlight.current || !state || (!submitted && (!canWrite || readError))) return
    inFlight.current = true
    setBusy(true)
    setActionError('')
    setMessage('')
    let sent = submitted
    try {
      if (sent) { await confirm(sent); return }
      const before = await backend.readState(account)
      const context = { chainId: backend.deployment.chainId, module: backend.deployment.module, account }
      if (writable.current !== backend) throw new Error(changed)
      const ownerAction = action === 'invalidate' || action === 'veto' || action === 'cancel' || action === 'uninstall'
      if (!before.installed || (ownerAction && (!walletAddress || !isAddressEqual(before.owner, walletAddress)))) {
        throw new Error(changed)
      }
      const proposal = before.pendingPolicy
      const queued = before.queued
      let hash: Hash
      switch (action) {
        case 'activate':
        case 'cancel':
          if (!proposal || proposal.targetEpoch !== state.pendingPolicy?.targetEpoch ||
              proposal.candidate.commitment !== state.pendingPolicy.candidate.commitment ||
              proposal.candidate.salt !== state.pendingPolicy.candidate.salt ||
              proposal.activateAfter !== state.pendingPolicy.activateAfter) throw new Error(changed)
          if (action === 'activate' && (queued || before.blockTimestamp < proposal.activateAfter)) throw new Error(changed)
          hash = action === 'activate' ? await backend.activatePolicy(context, proposal) : await backend.cancelPolicyChange(context, proposal)
          break
        case 'uninstall':
          if (before.epoch !== state.epoch || before.nonce !== state.nonce ||
              before.active?.commitment !== state.active?.commitment ||
              before.pendingPolicy?.candidate.commitment !== state.pendingPolicy?.candidate.commitment ||
              before.pendingPolicy?.activateAfter !== state.pendingPolicy?.activateAfter ||
              before.queued?.digest !== state.queued?.digest) throw new Error(changed)
          hash = await backend.uninstall(context)
          break
        case 'invalidate':
          if (!before.active || queued || before.epoch !== state.epoch || before.nonce !== state.nonce) throw new Error(changed)
          hash = await backend.invalidateApprovals(context)
          break
        case 'veto':
        case 'expire':
        case 'finalize':
          if (!queued || queued.digest !== state.queued?.digest) throw new Error(changed)
          if (action === 'expire') {
            if (before.blockTimestamp <= queued.executeUntil) throw new Error(changed)
            hash = await backend.expire(context, queued.digest)
          } else if (action === 'veto') {
            hash = await backend.veto(context, queued.digest)
          } else {
            if (!request || !isAddressEqual(request.account, account) || request.epoch !== before.epoch ||
                before.blockTimestamp < queued.executeAfter || before.blockTimestamp > queued.executeUntil ||
                recoveryDigest(context.chainId, context.module, request) !== queued.digest) throw new Error(changed)
            hash = await backend.finalize(context, request)
          }
          break
        case 'advance': {
          const target = queued?.executeAfter ?? proposal?.activateAfter
          const displayed = state.queued?.executeAfter ?? state.pendingPolicy?.activateAfter
          if (context.chainId !== 31337 || !backend.canAdvanceLocalTime || !target ||
              target !== displayed || target <= before.blockTimestamp) throw new Error(changed)
          await backend.advanceLocalTime(context, target - before.blockTimestamp)
          setMessage('Local demo time advanced. Check the updated waiting period below.')
          return
        }
      }
      sent = { action, hash, before, request }
      setSubmitted(sent)
      await confirm(sent)
    } catch (cause) {
      if (cause instanceof TransactionNotAppliedError) {
        setSubmitted(null)
        setActionError(cause.message)
      } else if (sent) {
        setActionError('Your transaction was sent. Check its confirmation again when your network is available.')
      } else {
        setActionError(cause instanceof Error && cause.message === changed ? changed :
          'This action didn’t complete. Check your wallet and refresh the account status before trying again.')
      }
    } finally {
      refresh()
      inFlight.current = false
      setBusy(false)
    }
  }

  return { state, readError, actionError, message, busy, submitted, submit, refresh }
}
