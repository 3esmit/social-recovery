import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bytesToHex, getAddress, hexToBytes, isAddressEqual, type Address, type Hex } from 'viem'
import { TransactionNotAppliedError, type RecoveryBackend } from '../../backends/types'
import { derivePrivateHash } from '../../core/kdf'
import { decryptKit, importKitFile, type RecoveryKit } from '../../core/kit'
import { executeHash, partialReveal } from '../../core/encoding'
import {
  decodeResponseFragment, matchApprovalResponse, pastedFragment,
  type ApprovalRequest, type ApprovalResponse,
} from '../../core/payloads'
import { checkActive, guardianId, invite, mapBatches, proofFor, RecoveryNotice, requestFor, responseIndex, revealFromInvitation, unlockContext, type OpenKit } from './recovery'
import type { CollectionRow } from './CollectApprovals'

type Signed = Extract<ApprovalResponse, { method: 'signature' }>
type Book = { open: OpenKit; request: ApprovalRequest; ids: Hex[]; invitations: string[]; destination: Address }

export function useRecovery(backend: RecoveryBackend | null, active = true) {
  const [unlocked, setUnlocked] = useState<OpenKit | null>(null)
  const [olderKit, setOlderKit] = useState<RecoveryKit | null>(null)
  const [book, setBook] = useState<Book | null>(null)
  const [signed, setSigned] = useState<Record<number, Signed>>({})
  const [recorded, setRecorded] = useState<boolean[]>([])
  const [excluded, setExcluded] = useState<Record<number, boolean>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)
  const [replyNotice, setReplyNotice] = useState<string | null>(null)
  const [success, setSuccess] = useState<{ account: Address; destination: Address } | null>(null)
  const secret = useRef<Uint8Array | null>(null)
  const generation = useRef(0)
  const pendingTx = useRef(new Map<string, Hex>())
  const lock = useRef(false)
  const polling = useRef(false)
  const visible = useRef(active)
  useEffect(() => { visible.current = active }, [active])
  const currentBackend = useRef(backend)
  useEffect(() => { currentBackend.current = backend }, [backend])

  const clearReplies = useCallback(() => {
    generation.current++
    setBook(null)
    setSigned({})
    setRecorded([])
    setExcluded({})
    setError(null)
    setPollError(null)
    setReplyNotice(null)
    pendingTx.current.clear()
  }, [])
  const reset = useCallback(() => {
    clearReplies()
    secret.current?.fill(0)
    secret.current = null
    lock.current = false
    setBusy(null)
    setUnlocked(null)
    setOlderKit(null)
    setSuccess(null)
  }, [clearReplies])
  const deploymentKey = backend && backend.deployment.chainId + '/' + backend.deployment.recoveryContract.toLowerCase()
  useEffect(() => {
    reset()
    function forget() {
      generation.current += 1
      secret.current?.fill(0)
      secret.current = null
    }
    return forget
  }, [deploymentKey, reset])

  async function run(label: string, fallback: string, action: (backend: RecoveryBackend, current: () => boolean) => Promise<void>) {
    if (!backend || lock.current) return false
    const gen = generation.current
    const current = () => gen === generation.current
    lock.current = true
    setBusy(label)
    setError(null)
    setReplyNotice(null)
    try {
      await action(backend, current)
      return current()
    } catch (e) {
      if (current()) setError(e instanceof RecoveryNotice ? e.message : fallback)
      return false
    } finally {
      if (current()) { lock.current = false; setBusy(null) }
    }
  }

  const rows = useMemo((): CollectionRow[] => book ? book.open.kit.guardians.map((guardian, i) => ({
    guardian, invitation: book.invitations[i],
    status: recorded[i] ? 'onchain' : signed[i] ? 'signature' : 'waiting',
    selected: Boolean((recorded[i] || signed[i]) && !excluded[i]),
  })) : [], [book, signed, recorded, excluded])

  const refresh = useCallback(async () => {
    if (!backend || !book || polling.current || lock.current) return
    const gen = generation.current
    const current = () => gen === generation.current && currentBackend.current === backend
    polling.current = true
    try {
      const flags = await mapBatches(book.ids, id => backend.isApprovedForLeaf(book.request, id), current)
      if (current() && !lock.current) { setRecorded(flags); setPollError(null) }
    } catch {
      if (current()) setPollError('Approvals could not be refreshed. Check your connection and choose Refresh approvals.')
    } finally { polling.current = false }
  }, [backend, book])
  useEffect(() => {
    if (!active || !book) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [active, book, refresh])

  function unlock(input: string | Blob, password: string) {
    return run('Unlocking your kit…', 'The kit could not be opened. Check your password, encrypted kit and network connection.', async (b, current) => {
      const kit = typeof input === 'string' ? await decryptKit(input, password) : await importKitFile(input, password)
      const open = kit.partialReveal && unlockContext(kit, kit.partialReveal)
      if (open) await checkActive(b, open)
      if (!current()) return
      const key = hexToBytes(await derivePrivateHash(password, kit.kdf))
      if (!current()) { key.fill(0); return }
      secret.current?.fill(0)
      secret.current = key
      if (open) setUnlocked(open)
      else setOlderKit(kit)
    })
  }

  function restoreInvitation(input: string) {
    return run('Checking the earlier invitation…', 'Your active protection could not be checked. Check your network connection and try again.', async (b, current) => {
      if (!olderKit) throw new RecoveryNotice('Open your older recovery kit first, then paste an invitation sent for that kit.')
      const open = unlockContext(olderKit, revealFromInvitation(olderKit, input))
      await checkActive(b, open)
      if (current()) {
        setUnlocked(open)
        setOlderKit(null)
      }
    })
  }

  function start(destination: string, label?: string, message?: string) {
    return run('Preparing invitations…', 'Invitations could not be prepared. Check the wallet address and your connection, then try again.', async (b, current) => {
      if (!unlocked) throw new RecoveryNotice('Unlock your recovery kit before choosing a new owner.')
      const request = requestFor(unlocked, destination, label, message)
      await checkActive(b, unlocked)
      if (isAddressEqual(await b.readOwner(unlocked.kit.account), getAddress(destination))) {
        throw new RecoveryNotice('This wallet already controls the account. Choose the new wallet that should take over.')
      }
      const invitations = await mapBatches(unlocked.kit.guardians, g => invite(b, request, g), current)
      if (current()) setBook({ open: unlocked, request, invitations, ids: unlocked.kit.guardians.map(guardianId), destination: getAddress(destination) })
    })
  }

  function collect(text: string) {
    return run('Checking this response…', 'This reply could not be verified. Ask your friend to approve the current invitation and copy their response again.', async (b, current) => {
      if (!book) throw new Error('Request closed')
      const res = decodeResponseFragment(pastedFragment(text, 'response'), book.request.chainId)
      matchApprovalResponse(book.request, res)
      const i = responseIndex(book.open.kit, res)
      if (i < 0) throw new RecoveryNotice('This reply does not match a friend in your kit. Ask them to use their listed wallet or ENS name.')
      const guardian = book.open.kit.guardians[i]
      const name = guardian.label || (guardian.kind === 'ens' && guardian.ensName) || `Friend ${i + 1}`
      if (res.method === 'signature') {
        await b.verifyPreSigned(book.request, res)
        if (current()) setSigned(prev => ({ ...prev, [i]: res }))
      } else {
        if (!await b.isApprovedForLeaf(book.request, book.ids[i])) throw new RecoveryNotice('This approval is not confirmed yet. Wait for the transaction, then refresh approvals.')
        if (current()) setRecorded(prev => Object.assign([...prev], { [i]: true }))
      }
      if (current()) setReplyNotice(`Approval received from ${name}.`)
    })
  }

  // Keep only transaction hashes across ambiguous receipt failures. Retrying waits for that
  // transaction before another wallet prompt. A confirmed revert releases it for a new send.
  async function transact(b: RecoveryBackend, key: string, current: () => boolean, send?: () => Promise<Hex>) {
    if (!current() || b !== currentBackend.current) throw new RecoveryNotice('The wallet connection changed. Check the connected wallet and try again.')
    const ledger = pendingTx.current
    const knownHash = ledger.get(key)
    if (!knownHash && !visible.current) throw new RecoveryNotice('Return to this recovery page and confirm the next wallet action.')
    const hash = knownHash ?? await send?.()
    if (!hash) throw new RecoveryNotice('No submitted transaction was found. Refresh approvals and try again.')
    if (!current()) throw new Error('Request closed')
    ledger.set(key, hash)
    try {
      await b.waitForSuccess(hash)
      if (key !== 'execute') ledger.delete(key)
    } catch (e) {
      if (e instanceof TransactionNotAppliedError) {
        ledger.delete(key)
        throw new RecoveryNotice('The transaction did not complete. Check the selected approvals and try again.')
      }
      throw new RecoveryNotice('The transaction was sent but confirmation is unavailable. Check your network and select Recover now to resume.')
    }
  }

  function execute() {
    return run('Confirming your recovery…', 'Recovery did not complete. Check the connected wallet and your approvals, then try again.', async (b, current) => {
      if (!book || !secret.current) throw new RecoveryNotice('Unlock your kit again before recovering.')
      const { open, request, ids, destination } = book
      const { kit } = open
      if (!pendingTx.current.has('execute')) {
        await checkActive(b, open)
        const selected = rows.map(row => row.selected)
        const proof = proofFor(kit, selected)
        if (!current() || !secret.current) throw new Error('Request closed')
        for (let i = 0; i < selected.length; ++i) {
          if (!selected[i]) continue
          if (await b.isApprovedForLeaf(request, ids[i])) continue
          const response = signed[i]
          if (!response) throw new RecoveryNotice('A selected approval is missing. Refresh approvals and ask that friend to confirm.')
          setBusy('Confirming a friend’s approval…')
          await transact(b, String(i), current, () => b.approvePreSigned(request, response))
          if (current()) setRecorded(prev => Object.assign([...prev], { [i]: true }))
        }
        await checkActive(b, open)
        if (!current()) throw new Error('Request closed')
        setBusy('Confirming the account recovery…')
        await transact(b, 'execute', current, () => {
          if (!secret.current) throw new RecoveryNotice('Open your kit and confirm the selected approvals again.')
          const opening = executeHash(bytesToHex(secret.current), kit.recoveryContract, BigInt(kit.setupNonce))
          if (partialReveal(opening) !== request.partialReveal) {
            throw new RecoveryNotice('The kit cannot open this request. Import the correct kit and try again.')
          }
          const context = { account: kit.account, chainId: kit.chainId, recoveryContract: kit.recoveryContract }
          return b.execute(context, { executeHash: opening, calldata: request.calldata, merkleRoot: kit.merkleRoot, ...proof })
        })
      } else {
        await transact(b, 'execute', current)
      }
      if (!isAddressEqual(await b.readOwner(kit.account), destination)) {
        throw new RecoveryNotice('The transaction was confirmed, but the owner could not be verified. Check your account status.')
      }
      if (current()) {
        secret.current?.fill(0)
        secret.current = null
        setSuccess({ destination, account: kit.account })
        setBook(null)
        setUnlocked(null)
        setSigned({})
        setRecorded([])
        setExcluded({})
        setPollError(null)
        pendingTx.current.clear()
      }
    })
  }

  function editDestination() {
    if (!lock.current && !pendingTx.current.size) clearReplies()
    else setError('Finish confirming the previous transaction before changing the destination.')
  }
  function select(index: number, selected: boolean) {
    if (!lock.current) setExcluded(prev => ({ ...prev, [index]: !selected }))
  }
  return { needsInvitation: Boolean(olderKit), restoreInvitation, replyNotice, awaitingExecution: pendingTx.current.has('execute'), unlocked, request: book?.request ?? null, recoveredAccount: success?.account, newOwner: success?.destination ?? book?.destination ?? null, rows, busy,
    error: error ?? pollError, finished: Boolean(success), unlock, start, collect, select, refresh, execute, reset, editDestination }
}
