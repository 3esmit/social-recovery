import { useEffect, useRef, useState } from 'react'
import { isAddress, zeroHash, type Address, type Hex } from 'viem'
import { TransactionNotAppliedError, type RecoveryBackend } from '../backends/types'
import type { ApprovalRequest, ApprovalResponse } from '../core/payloads'

interface GuardianSession {
  backend: RecoveryBackend | null
  walletAddress: Address | null
  walletChainId: number | null
  canWrite: boolean
  signDigest?: (digest: Hex) => Promise<Hex>
}

class IdentityError extends Error {}
type Method = ApprovalResponse['method']
type OnchainReply = Extract<ApprovalResponse, { method: 'onchain' }>

export function useGuardianApproval(request: ApprovalRequest, unknownCall: boolean, session: GuardianSession) {
  const { backend, walletAddress, walletChainId, canWrite, signDigest } = session
  const suggestedName = request.suggestedSigner && !isAddress(request.suggestedSigner) ? request.suggestedSigner : ''
  const [useEns, setUseEns] = useState(Boolean(suggestedName))
  const [ensName, setEnsName] = useState(suggestedName)
  const [confirmedNode, setConfirmedNode] = useState<Hex | null>(null)
  const [contactChecked, setContactChecked] = useState(false)
  const [acceptUnknown, setAcceptUnknown] = useState(false)
  const [progress, setProgress] = useState('')
  const [problem, setProblem] = useState('')
  const [response, setResponse] = useState<ApprovalResponse | null>(null)
  const [submitted, setSubmitted] = useState<OnchainReply | null>(null)
  const busy = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const identityOK = !useEns || Boolean(confirmedNode)
  const ready = Boolean(backend && walletAddress && canWrite && request.chainId === walletChainId &&
    identityOK && contactChecked && (!unknownCall || acceptUnknown) && !progress && !response)

  function selectIdentity(byName: boolean) {
    setUseEns(byName)
    setConfirmedNode(null)
    setProblem('')
  }

  function editName(name: string) {
    setEnsName(name)
    setConfirmedNode(null)
    setProblem('')
  }

  async function resolveIdentity() {
    if (!backend || !walletAddress || !backend.capabilities.supportsEns) {
      throw new IdentityError('Connect a wallet on the requested network to confirm your ENS name.')
    }
    const { node, address } = await backend.resolveEns(ensName.trim())
    if (!address || address.toLowerCase() !== walletAddress.toLowerCase() || node === zeroHash) {
      throw new IdentityError('This ENS name does not resolve to your connected wallet. Check the name or connect its wallet.')
    }
    return node
  }

  async function checkName() {
    if (busy.current || !canWrite || walletChainId !== request.chainId) return
    busy.current = true
    setConfirmedNode(null)
    setProblem('')
    setProgress('Checking your ENS name…')
    try {
      setConfirmedNode(await resolveIdentity())
    } catch (cause) {
      setProblem(cause instanceof IdentityError ? cause.message : 'Your ENS name could not be verified. Check the spelling and try again.')
    } finally {
      busy.current = false
      setProgress('')
    }
  }

  async function approve(method: Method) {
    if (!ready || busy.current || !backend || !walletAddress ||
        (method === 'signature' && (submitted || !signDigest || !backend.capabilities.supportsOffchainSignature))) return
    busy.current = true
    setProblem('')
    setProgress('Preparing your approval…')
    let receipt = submitted
    const confirm = async (sent: OnchainReply) => {
      setProgress('Waiting for the network to confirm your approval…')
      const txHash = await backend.waitForSuccess(sent.txHash)
      setResponse({ ...sent, txHash })
      setSubmitted(null)
    }
    try {
      if (receipt) {
        await confirm(receipt)
        return
      }
      const ensNode = useEns ? await resolveIdentity() : zeroHash
      if (useEns && ensNode !== confirmedNode) throw new IdentityError('Your ENS record changed. Confirm the name again.')
      const identity = { signer: walletAddress, ensNode }
      const { approveHash, signingHash } = await backend.signingPayload(request, identity)
      // The keyed review unmounts on a request, wallet or network change.
      if (!mounted.current) return
      const common = {
        v: 1 as const, chainId: request.chainId, recoveryContract: request.recoveryContract,
        account: request.account, approveHash, ...identity,
      }
      setProgress('Confirm the approval in your wallet…')
      if (method === 'signature' && signDigest) {
        const signature = await signDigest(signingHash)
        const signed = { ...common, method, signature }
        await backend.verifyPreSigned(request, signed)
        setResponse(signed)
      } else {
        const hash = await backend.approve(request, identity)
        receipt = { ...common, method: 'onchain', txHash: hash }
        setSubmitted(receipt)
        await confirm(receipt)
      }
    } catch (cause) {
      if (cause instanceof IdentityError) setConfirmedNode(null)
      if (cause instanceof TransactionNotAppliedError) setSubmitted(null)
      setProblem(cause instanceof IdentityError || cause instanceof TransactionNotAppliedError ? cause.message : receipt ?
        'Your approval was sent. Check its confirmation again when the network is available.' :
        'Your approval could not be confirmed. Check your wallet activity and network before trying again.')
    } finally {
      busy.current = false
      setProgress('')
    }
  }

  return { useEns, selectIdentity, ensName, editName, checkName, confirmedNode,
    contactChecked, setContactChecked, acceptUnknown, setAcceptUnknown, ready, approve, progress, problem, response, submitted }
}
