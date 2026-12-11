import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Address, Hex } from 'viem'
import { TransactionNotAppliedError, type RecoveryBackend, type RecoveryContext, type RecoveryState } from '../../backends/types'
import { executeHash, leafHash, partialReveal, publicHash, treeLeaf } from '../../core/encoding'
import { derivePrivateHash, newKdf } from '../../core/kdf'
import { encryptKit, type RecoveryKit } from '../../core/kit'
import { merkleRoot } from '../../core/merkle'
import { nonzeroAddress } from '../../core/validation'
import type { SetupFriend } from './FriendsEditor'

type Session = {
  backend: RecoveryBackend | null
  account: Address | null
  walletAddress: Address | null
  canWrite: boolean
}

interface PreparedSetup {
  context: RecoveryContext
  publicHash: Hex
  setupNonce: bigint
  encrypted: string
  delay: bigint
}

async function prepareSetup(
  context: RecoveryContext, friends: readonly SetupFriend[], nonce: bigint, delay: bigint, password: string,
): Promise<PreparedSetup> {
  const guardians = friends.map(friend => friend.guardian)
  const leaves = guardians.map(friend =>
    treeLeaf(leafHash(friend.kind === 'address' ? friend.address : friend.ensNode), BigInt(friend.weight)))
  const kit: RecoveryKit = {
    v: 1, ...context, guardians, merkleRoot: merkleRoot(leaves), kdf: newKdf(),
    createdAt: new Date().toISOString(), setupNonce: nonce.toString(),
  }
  const privateHash = await derivePrivateHash(password, kit.kdf)
  const reveal = partialReveal(executeHash(privateHash, context.recoveryContract, nonce))
  kit.partialReveal = reveal
  return {
    context, publicHash: publicHash(reveal, kit.merkleRoot), setupNonce: nonce,
    encrypted: await encryptKit(kit, password), delay,
  }
}

function sameProtection(a: RecoveryState, b: RecoveryState) {
  return a.nonce === b.nonce && a.active?.publicHash === b.active?.publicHash && a.pending?.publicHash === b.pending?.publicHash
}

export function useOwnerSetup(session: Session) {
  const [step, setStep] = useState(0)
  const [account, setAccount] = useState<Address | null>(null)
  const [state, setState] = useState<RecoveryState | null>(null)
  const [friends, setFriends] = useState<SetupFriend[]>([])
  const [delay, setDelay] = useState(86400n)
  const [message, setMessage] = useState('')
  const [activity, setActivity] = useState('')
  const [prepared, setPrepared] = useState<PreparedSetup | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [pendingChange, setPendingChange] = useState(false)
  const [transaction, setTransaction] = useState<Hex | null>(null)
  const password = useRef('')
  const working = useRef(false)
  const live = useRef<Session | null>(session)
  useLayoutEffect(() => {
    live.current = session
    return () => { live.current = null }
  }, [session])
  useEffect(() => () => { password.current = '' }, [])

  function currentWriter() {
    const current = live.current
    return current?.canWrite && current.walletAddress && current.backend ? current : null
  }

  function sameWriter(writer: Session) {
    const now = currentWriter()
    return now !== null && now.backend === writer.backend && now.walletAddress === writer.walletAddress
  }

  async function chooseAccount(input: string, secret: string, confirmation: string) {
    if (working.current) return
    setMessage('')
    const writer = currentWriter()
    if (!writer?.backend) {
      setMessage('Connect the owner wallet on the recovery network to continue.')
      return
    }
    if (Array.from(secret.normalize('NFC')).length < 12 || /[\uD800-\uDFFF]/u.test(secret)) {
      setMessage('Choose a password with at least 12 characters. Try several words you can remember.')
      return
    }
    if (secret !== confirmation) {
      setMessage('Your passwords do not match. Enter the same password in both fields.')
      return
    }
    let selected: Address
    try {
      selected = nonzeroAddress(input.trim(), 'account')
    } catch {
      setMessage('Enter the smart account’s complete wallet address, then try again.')
      return
    }
    working.current = true
    setActivity('Checking your account…')
    try {
      const [owner, accountState] = await Promise.all([writer.backend.readOwner(selected), writer.backend.readState(selected)])
      if (!sameWriter(writer) || owner.toLowerCase() !== writer.walletAddress?.toLowerCase()) {
        setMessage('Connect the wallet that controls this smart account, then try again.')
        return
      }
      setAccount(selected)
      setState(accountState)
      password.current = secret
      setStep(1)
    } catch {
      setMessage('This smart account could not be read. Check the address and network, then try again.')
    } finally {
      working.current = false
      setActivity('')
    }
  }

  function editPassword() {
    password.current = ''
    setMessage('')
    setStep(0)
  }

  function startOver() {
    setPrepared(null)
    setTransaction(null)
    setConfirmed(false)
    editPassword()
  }

  async function submit() {
    if (working.current) return
    setMessage('')
    const writer = currentWriter()
    if (!writer?.backend || !account) {
      setMessage('Connect the owner wallet on the recovery network, then try again.')
      return
    }
    const backend = writer.backend
    const context = { ...backend.deployment, account }
    let setup = prepared
    let submitted = transaction
    working.current = true
    try {
      setActivity('Checking your protection…')
      const [before, currentOwner] = await Promise.all([backend.readState(account), backend.readOwner(account)])
      if (!sameWriter(writer) || currentOwner.toLowerCase() !== writer.walletAddress?.toLowerCase()) {
        setMessage('Connect the wallet that controls this smart account, then try again.')
        return
      }
      if (!setup && state && !sameProtection(state, before)) {
        setState(before)
        setMessage('The account’s protection has changed since you started. Review the updated setup before confirming.')
        return
      }
      if (!setup) {
        if (!password.current) {
          editPassword()
          setMessage('Enter your password again to secure the kit.')
          return
        }
        setActivity('Securing your password… this takes a few seconds.')
        const calculation = prepareSetup(context, friends, before.nonce, delay, password.current)
        password.current = ''
        setup = await calculation
        if (!live.current) return
        setPrepared(setup)
      }
      if (!sameWriter(writer) || setup.context.chainId !== context.chainId ||
          setup.context.recoveryContract !== context.recoveryContract) {
        setMessage('The wallet or network changed. Reconnect the owner wallet on the original network and retry.')
        return
      }
      if (before.nonce !== setup.setupNonce) {
        setMessage('This account has completed another recovery. Start a new setup with its current owner.')
        return
      }
      const alreadyActive = before.active?.publicHash === setup.publicHash
      const alreadyPending = before.pending?.publicHash === setup.publicHash
      if (alreadyActive || alreadyPending) {
        setConfirmed(true)
        setPendingChange(alreadyPending)
        setStep(3)
        return
      }
      if (!submitted) {
        setActivity('Confirm the setup in your wallet…')
        const current = await backend.readState(account)
        if (!sameWriter(writer) || current.nonce !== setup.setupNonce) {
          setMessage('The account or wallet changed. Check your connection before continuing.')
          return
        }
        if (!sameProtection(before, current)) {
          setState(current)
          setMessage('The account’s protection has changed. Review its new state before confirming again.')
          return
        }
        submitted = await backend.setup(context, setup.publicHash, setup.delay)
        if (!live.current) return
        setTransaction(submitted)
      }
      setActivity('Waiting for your setup transaction…')
      await backend.waitForSuccess(submitted)
      const after = await backend.readState(account)
      if (after.nonce !== setup.setupNonce ||
          (after.active?.publicHash !== setup.publicHash && after.pending?.publicHash !== setup.publicHash)) {
        setMessage('The account’s protection changed. Check its status before using this kit.')
        return
      }
      setConfirmed(true)
      setPendingChange(after.pending?.publicHash === setup.publicHash)
      setStep(3)
    } catch (error) {
      if (!live.current) return
      if (error instanceof TransactionNotAppliedError) {
        setTransaction(null)
        setMessage('Your setup transaction did not go through. Check the selected account, then try again.')
      } else if (submitted) {
        setMessage('Your setup could not be confirmed. Check the transaction in your wallet, then retry the status check.')
      } else if (setup) {
        setMessage('Your wallet could not complete setup. Check your account and balance, then try again.')
      } else {
        editPassword()
        setMessage('The kit could not be secured. Check your connection and enter your password again.')
      }
    } finally {
      working.current = false
      if (live.current) setActivity('')
    }
  }

  return { step, setStep, account: account ?? session.account, state, friends, setFriends, delay, setDelay,
    message, setMessage, activity, prepared, confirmed, pendingChange, transaction, chooseAccount, editPassword, submit, startOver }
}
