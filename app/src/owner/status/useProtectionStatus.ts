import { useEffect, useRef, useState } from 'react'
import type { Address, Hex } from 'viem'
import { TransactionNotAppliedError, type RecoveryBackend, type RecoveryState } from '../../backends/types'

const pollInterval = 5_000
type Action = 'activate' | 'cancel'
interface SubmittedChange {
  action: Action
  proposal: Hex
  hash: Hex
}

interface Reading {
  state: RecoveryState
  observedAt: number
  owner: Address | null
}

export function useProtectionStatus(backend: RecoveryBackend, account: Address, canWrite: boolean) {
  const [reading, setReading] = useState<Reading | null>(null)
  const [refreshCount, setRefreshCount] = useState(0)
  const [readError, setReadError] = useState('')
  const [message, setMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState<Action | null>(null)
  const [submitted, setSubmitted] = useState<SubmittedChange | null>(null)
  const inFlight = useRef(false)
  const writableBackend = useRef(canWrite ? backend : null)
  const [now, setNow] = useState(() => performance.now())

  useEffect(() => {
    writableBackend.current = canWrite ? backend : null
    return () => { writableBackend.current = null }
  }, [backend, canWrite])

  useEffect(() => {
    let active = true
    let fetching = false
    async function refresh() {
      if (fetching) return
      fetching = true
      try {
        const state = await backend.readState(account)
        // Reading the managed owner is optional for account integrations.
        const owner = state.pending ? await backend.readOwner(account).catch(() => null) : null
        if (!active) return
        const observedAt = performance.now()
        setNow(observedAt)
        setReading(previous => ({
          state, owner,
          // Anvil can keep returning the same block until the next transaction.
          observedAt: previous?.state.blockTimestamp === state.blockTimestamp ? previous.observedAt : observedAt,
        }))
        setReadError('')
      } catch {
        if (active) setReadError('We couldn’t read this account’s protection. Check the network connection and refresh.')
      } finally {
        fetching = false
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), pollInterval)
    return () => { active = false; window.clearInterval(timer) }
  }, [account, backend, refreshCount])

  const target = reading?.state.pendingActivatesAt ?? null
  const elapsed = reading ? BigInt(Math.floor(Math.max(0, now - reading.observedAt) / 1_000)) : 0n
  const difference = target !== null && reading ? target - (reading.state.blockTimestamp + elapsed) : 0n
  const remaining = difference > 0n ? difference : 0n
  const counting = remaining > 0n
  useEffect(() => {
    if (!counting) return
    const timer = window.setInterval(() => setNow(performance.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [counting])

  async function submit(action: Action) {
    if (inFlight.current || (submitted && submitted.action !== action)) return
    const proposal = reading?.state.pending?.publicHash
    if (!submitted && (!canWrite || readError || !proposal ||
      (action === 'activate' && (target === null || remaining > 0n)))) return
    inFlight.current = true
    setBusy(action)
    setActionError('')
    setMessage('')
    let sent = submitted
    try {
      if (!sent) {
        const before = await backend.readState(account)
        if (writableBackend.current !== backend) {
          setActionError('The wallet connection changed. Check the connected wallet before continuing.')
          return
        }
        if (!proposal || before.pending?.publicHash !== proposal) {
          setActionError('The account has a different protection status now. Review it before continuing.')
          return
        }
        const context = { ...backend.deployment, account }
        const hash = action === 'activate' ? await backend.activate(context) : await backend.cancelSetup(context)
        sent = { action, proposal, hash }
        setSubmitted(sent)
      }
      await backend.waitForSuccess(sent.hash)
      const after = await backend.readState(account)
      setSubmitted(null)
      setReading(null)
      if (action === 'activate' && after.active?.publicHash === sent.proposal) {
        setMessage('Your new protection is active.')
      } else if (action === 'cancel' && !after.pending && after.active && after.active.publicHash !== sent.proposal) {
        setMessage('Change cancelled. Your current protection is still active.')
      } else {
        setMessage('Your transaction was confirmed. Review the latest account protection below.')
      }
    } catch (cause) {
      if (cause instanceof TransactionNotAppliedError) {
        setSubmitted(null)
        setActionError(cause.message)
      } else {
        setActionError(sent ? 'Your transaction was sent. Check its confirmation again when the network is available.' :
          'We couldn’t submit the change. Check your wallet and refresh the account status before trying again.')
      }
    } finally {
      setRefreshCount(value => value + 1)
      inFlight.current = false
      setBusy(null)
    }
  }

  return { reading, readError, actionError, message, busy, remaining, submitted, submit, refresh: () => setRefreshCount(value => value + 1) }
}
