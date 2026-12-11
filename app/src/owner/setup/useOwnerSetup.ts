import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Address, Hash } from 'viem'
import { TransactionNotAppliedError, type RecoveryBackend, type RecoveryState } from '../../backends/types'
import { createKit, type CreatedKit, type KitContext } from '../../core/smr/kit'
import type { SetupFriend } from './FriendsEditor'
import { summarizeWeights } from './weights'

interface Session {
  backend: RecoveryBackend | null
  account: Address | null
  walletAddress: Address | null
  canWrite: boolean
}

function policyUnchanged(before: RecoveryState, after: RecoveryState) {
  return before.installed === after.installed && before.epoch === after.epoch &&
    before.active?.commitment === after.active?.commitment &&
    before.pendingPolicy?.candidate.commitment === after.pendingPolicy?.candidate.commitment &&
    before.pendingPolicy?.activateAfter === after.pendingPolicy?.activateAfter
}

// These errors carry guidance that can be displayed without exposing wallet or kit data.
class SetupChanged extends Error {}

export function useOwnerSetup(session: Session) {
  const [step, setStep] = useState(0)
  const [state, setState] = useState<RecoveryState | null>(null)
  const [context, setContext] = useState<KitContext | null>(null)
  const [friends, setFriends] = useState<SetupFriend[]>([])
  const [threshold, setThreshold] = useState(2)
  const [activity, setActivity] = useState('')
  const [message, setMessage] = useState('')
  const [kit, setKit] = useState<CreatedKit | null>(null)
  const [transaction, setTransaction] = useState<Hash | null>(null)
  const [finished, setFinished] = useState(false)
  const password = useRef('')
  const working = useRef(false)
  const live = useRef<Session | null>(session)
  useLayoutEffect(() => {
    live.current = session
    return () => { live.current = null }
  }, [session])
  useEffect(() => () => { password.current = '' }, [])

  function currentOwner() {
    const writer = session
    if (!writer.canWrite || !writer.backend || !writer.walletAddress || !writer.account) {
      throw new Error('Connect the owner wallet on the configured network, then retry.')
    }
    return {
      backend: writer.backend, account: writer.account,
      check: (value: RecoveryState) => {
        const current = live.current
        if (!current?.canWrite || current.backend !== writer.backend || current.account !== writer.account ||
            current.walletAddress !== writer.walletAddress || value.owner.toLowerCase() !== writer.walletAddress?.toLowerCase()) {
          throw new Error('Connect the wallet that controls this smart account and try again.')
        }
      },
    }
  }

  function checkContext(backend: RecoveryBackend, account: Address) {
    if (!context || context.module !== backend.deployment.module || context.chainId !== backend.deployment.chainId ||
        context.manifestDigest !== backend.deployment.manifestDigest || context.account !== account) {
      throw new SetupChanged('The deployment changed. Return to the first step and choose the account again.')
    }
    return context
  }

  async function chooseAccount(secret: string, confirmation: string) {
    if (working.current) return
    setMessage('')
    if ([...secret.normalize('NFC')].length < 12 || /[\uD800-\uDFFF]/u.test(secret)) {
      setMessage('Choose a password with at least 12 characters. Try several words you can remember.')
      return
    }
    if (secret !== confirmation) {
      setMessage('Your passwords do not match. Enter the same password in both fields.')
      return
    }
    working.current = true
    setActivity('Checking your account and its recovery module…')
    try {
      const { backend, account, check } = currentOwner()
      const { chainId, module, manifestDigest } = backend.deployment
      await backend.verifyDeployment({ chainId, module, account }, manifestDigest)
      const before = await backend.readState(account)
      check(before)
      setContext({ chainId, account, module, manifestDigest, epoch: before.epoch + 1n })
      setState(before)
      password.current = secret
      setStep(1)
    } catch {
      setMessage('The owner or recovery deployment could not be verified. Check the account, wallet and network, then retry.')
    } finally {
      working.current = false
      if (live.current) setActivity('')
    }
  }

  function restart() {
    password.current = ''
    setKit(null)
    setContext(null)
    setTransaction(null)
    setMessage('')
    setStep(0)
  }

  async function prepare() {
    if (working.current || !state || !summarizeWeights(friends.map(friend => friend.weight), threshold).reachable) return
    working.current = true
    setMessage('')
    setActivity('Securing your password and checking your backup…')
    try {
      const { backend, account, check } = currentOwner()
      const target = checkContext(backend, account)
      const before = await backend.readState(account)
      check(before)
      if (!policyUnchanged(state, before)) throw new SetupChanged('Protection changed while you were editing. Enter your password again to review the current policy.')
      const preparing = createKit(password.current, target, friends, threshold)
      password.current = ''
      const backup = await preparing
      check(before)
      setKit(backup)
      setStep(3)
    } catch (e) {
      restart()
      setMessage(e instanceof SetupChanged ? e.message : 'The backup could not be prepared. Check your network and owner wallet, then enter your password again.')
    } finally {
      working.current = false
      if (live.current) setActivity('')
    }
  }

  async function propose() {
    if (working.current || !kit || !state) return
    working.current = true
    setMessage('')
    setActivity(transaction ? 'Checking the setup transaction…' : 'Checking your account…')
    let submitted = transaction
    try {
      const { backend, account, check } = currentOwner()
      const target = checkContext(backend, account)
      await backend.verifyDeployment(target, target.manifestDigest)
      let current = await backend.readState(account)
      check(current)
      if (!submitted && current.pendingPolicy?.candidate.commitment !== kit.policy.commitment) {
        if (!policyUnchanged(state, current)) throw new SetupChanged('This account’s policy changed. Start a new setup and back up the new kit.')
        setActivity('Confirm the policy proposal in your wallet…')
        submitted = current.installed ? await backend.replacePolicy(target, kit.policy) : await backend.install(target, kit.policy)
        setTransaction(submitted)
      }
      if (submitted) {
        setActivity('Waiting for the policy proposal to be confirmed…')
        await backend.waitForSuccess(submitted)
        current = await backend.readState(account)
      }
      check(current)
      const pending = current.pendingPolicy
      const matchesPending = pending?.candidate.commitment === kit.policy.commitment && pending.candidate.salt === kit.policy.salt &&
        pending.targetEpoch === target.epoch
      const matchesActive = current.active?.commitment === kit.policy.commitment && current.active.salt === kit.policy.salt &&
        current.epoch === target.epoch
      if (!matchesPending && !matchesActive) {
        throw new SetupChanged('This kit does not match the current proposal. Check protection status before setting up again.')
      }
      setState(current)
      setFinished(true)
    } catch (e) {
      if (e instanceof SetupChanged) setMessage(e.message)
      else if (e instanceof TransactionNotAppliedError) {
        setTransaction(null)
        setMessage('The transaction did not go through. Reconnect the owner wallet and retry with the same backup.')
      } else setMessage(submitted
        ? 'The proposal could not be confirmed. Check your wallet connection and retry the status check.'
        : 'The policy could not be proposed. Check the owner wallet, network and balance, then try again.')
    } finally {
      working.current = false
      if (live.current) setActivity('')
    }
  }

  return { step, setStep, state, friends, setFriends, threshold, setThreshold, activity, message, kit, finished,
    transaction, prepare, propose, restart, chooseAccount }
}
