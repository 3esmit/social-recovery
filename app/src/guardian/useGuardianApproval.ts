import { useEffect, useRef, useState } from 'react'
import { isAddressEqual, type Address, type Hex } from 'viem'
import type { RecoveryBackend, RecoveryState } from '../backends/types'
import { recoveryDigest } from '../core/smr/model'
import { encodeResponseFragment, type ApprovalResponse, type Invitation } from '../core/smr/payloads'

interface GuardianSession {
  backend: RecoveryBackend | null
  walletAddress: Address | null
  walletChainId: number | null
  canWrite: boolean
}

function stateProblem(invitation: Invitation, state: RecoveryState): string {
  const request = invitation.request
  if (!state.installed || !state.active) return 'Recovery protection is inactive. Ask your friend to check their account.'
  if (state.queued) return 'A recovery is already waiting. Ask your friend to check its status.'
  if (state.epoch !== request.epoch || state.nonce !== request.nonce) {
    return 'The account has moved on from this request. Ask your friend for a fresh invitation.'
  }
  if (state.blockTimestamp > request.validUntil) return 'This invitation has expired. Ask your friend for a new one.'
  if (isAddressEqual(state.owner, request.newOwner) || isAddressEqual(request.account, request.newOwner) ||
      isAddressEqual(invitation.module, request.newOwner)) {
    return 'This destination cannot become the new owner. Ask your friend to check the destination wallet.'
  }
  if (request.nextCommitment.toLowerCase() === state.active.commitment.toLowerCase() ||
      request.nextSalt.toLowerCase() === state.active.salt.toLowerCase()) {
    return 'This request reuses the current protection. Ask your friend to prepare a fresh recovery kit.'
  }
  return ''
}

export function useGuardianApproval(invitation: Invitation, session: GuardianSession) {
  const { walletAddress, walletChainId, backend, canWrite } = session
  const [confirmed, setConfirmed] = useState(false)
  const [signature, setSignature] = useState('')
  const [refreshCount, setRefreshCount] = useState(0)
  const [read, setRead] = useState<{ delay?: number; problem: string }>()
  const [progress, setProgress] = useState('')
  const [problem, setProblem] = useState('')
  const [response, setResponse] = useState<ApprovalResponse | null>(null)
  const busy = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (!backend || response) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function check(client: RecoveryBackend) {
      try {
        const state = await client.readState(invitation.request.account)
        if (active) setRead({ delay: state.delay, problem: stateProblem(invitation, state) })
      } catch {
        if (active) setRead({ problem: 'The account could not be checked. Check the network connection and refresh.' })
      }
      if (active) timer = setTimeout(() => { void check(client) }, 10_000)
    }
    void check(backend)
    return () => { active = false; clearTimeout(timer) }
  }, [backend, invitation, refreshCount, response])

  const signingWalletMatches = Boolean(walletAddress && isAddressEqual(walletAddress, invitation.signer))
  const ready = Boolean(backend && confirmed && read && !read.problem && !progress && !response)
  const matchingConnection = canWrite && walletChainId === invitation.chainId
  // An ERC-1271 approval may be assembled outside the connected wallet. It is always
  // verified against the enrolled contract, including when pasted by a different account.
  const canImport = ready && invitation.kind === 1 && (!walletAddress || matchingConnection)
  const canSign = ready && matchingConnection && signingWalletMatches

  async function approve(imported: boolean) {
    if (!backend || busy.current || !(imported ? canImport : canSign)) return
    busy.current = true
    setProblem('')
    setProgress('Checking the account…')
    const { request, signer, kind, chainId, module } = invitation
    const context = { chainId, module, account: request.account }
    try {
      const state = await backend.readState(request.account)
      if (!mounted.current) return
      const issue = stateProblem(invitation, state)
      setRead({ delay: state.delay, problem: issue })
      if (issue) return
      let signed: Hex
      if (imported) {
        const input = signature.trim()
        if (input.length > 8192 || !/^0x(?:[a-fA-F0-9]{2})*$/u.test(input)) {
          setProblem('The wallet signature is incomplete or too large. Copy the signature bytes again from your smart wallet.')
          return
        }
        signed = input as Hex
      } else {
        setProgress('Review the recovery request in your wallet…')
        signed = await backend.signApproval(context, request)
      }
      if (!mounted.current) return
      setProgress('Checking your signature…')
      const approval = { kind, signer, signature: signed }
      await backend.verifyApproval(context, request, approval)
      if (!mounted.current) return
      const latest = await backend.readState(request.account)
      if (!mounted.current) return
      const changed = stateProblem(invitation, latest)
      setRead({ delay: latest.delay, problem: changed })
      if (changed) return
      const reply: ApprovalResponse = {
        v: 2, ...context, digest: recoveryDigest(chainId, module, request), ...approval,
      }
      // Reject responses larger than the portable fragment before opening the share screen.
      encodeResponseFragment(reply)
      setResponse(reply)
      setSignature('')
    } catch {
      if (mounted.current) setProblem(imported
        ? 'The enrolled smart wallet did not confirm this signature. Check the signing data and complete the wallet’s approval process, then try again.'
        : 'Your signature could not be confirmed. Check the wallet, network and signing request, then try again.')
    } finally {
      busy.current = false
      if (mounted.current) setProgress('')
    }
  }

  return {
    confirmed, setConfirmed, signature, setSignature, canImport, canSign, signingWalletMatches,
    approve, progress, problem, response, read, refresh: () => setRefreshCount(n => n + 1),
  }
}
