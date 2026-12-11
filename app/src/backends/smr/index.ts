import {
  concatHex,
  createClient,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  http,
  isAddressEqual,
  keccak256,
  namehash,
  parseAbi,
  rpcSchema,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem'
import { normalize } from 'viem/ens'
import { recoveryDigest, typedRecovery, type Context, type Recovery } from '../../core/smr/model'
import { hexBytes, nonzeroAddress, positiveChainId } from '../../core/validation'
import { TransactionNotAppliedError, type RecoveryBackend, type RecoveryDeployment } from '../types'
import { adapterAbi, hostAbi, smrAbi } from './abi'
import { validSignature } from './signature'

const executor = 2n
const ensAbi = parseAbi([
  'function resolver(bytes32) view returns (address)',
  'function addr(bytes32) view returns (address)',
])

export interface SmrBackendOptions {
  deployment: RecoveryDeployment
  publicClient: PublicClient
  walletClient?: WalletClient
  /** Explicit localhost endpoint for the opt-in Anvil clock helper. */
  localRpcUrl?: string
}

function localClock(chainId: number, rpc?: string) {
  if (!rpc || chainId !== 31337) return null
  const url = new URL(rpc)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    return null
  return createClient({
    transport: http(url.origin, { retryCount: 0, fetchOptions: { redirect: 'error', credentials: 'omit' } }),
    rpcSchema:
      rpcSchema<
        [
          { Method: 'eth_chainId'; Parameters: []; ReturnType: Hex },
          { Method: 'evm_increaseTime'; Parameters: [number]; ReturnType: number },
          { Method: 'evm_mine'; Parameters: []; ReturnType: unknown },
        ]
      >(),
  })
}

export function createSmrBackend({
  deployment: config,
  publicClient: rpc,
  walletClient: wallet,
  localRpcUrl,
}: SmrBackendOptions): RecoveryBackend {
  const deployment = Object.freeze({ ...config })
  const chainId = positiveChainId(deployment.chainId)
  const module = nonzeroAddress(deployment.module, 'module')
  const clock = localClock(chainId, localRpcUrl)

  function checkChain(id: number) {
    if (chainId !== id) throw new Error(`Switch to chain ${chainId} and reconnect to continue.`)
  }
  function checkAccount(account: Address) {
    if (!isAddressEqual(account, deployment.account))
      throw new Error('This account differs from the deployment receipt. Choose its matching deployment.')
  }
  function checkContext(ctx: Context, request?: Recovery) {
    checkChain(ctx.chainId)
    checkAccount(ctx.account)
    if (!isAddressEqual(module, ctx.module) || (request && !isAddressEqual(ctx.account, request.account))) {
      throw new Error('This request belongs to a different account or recovery module. Check its origin.')
    }
  }
  async function checkRpc() {
    checkChain(await rpc.getChainId())
  }

  async function connected(ctx: Context, request?: Recovery) {
    checkContext(ctx, request)
    if (!wallet?.account || !wallet.chain) throw new Error('Connect your wallet to continue.')
    checkChain(wallet.chain.id)
    const [rpcChain, walletChain] = await Promise.all([rpc.getChainId(), wallet.getChainId()])
    checkChain(rpcChain)
    checkChain(walletChain)
    return { client: wallet, account: wallet.account, chain: wallet.chain }
  }

  async function verifyDeployment(ctx: Context, trustedDigest: Hex) {
    checkContext(ctx)
    if (hexBytes(trustedDigest, 'manifest digest', 32) !== deployment.manifestDigest.toLowerCase()) {
      throw new Error('The proof manifest differs from your setup receipt. Restore the deployment you backed up.')
    }
    await checkRpc()
    const blockNumber = await rpc.getBlockNumber({ cacheTime: 0 })
    const reference = { abi: smrAbi, address: module, blockNumber } as const
    const verifier = { abi: adapterAbi, address: deployment.adapter, blockNumber } as const
    const host = { abi: hostAbi, address: ctx.account, blockNumber } as const
    const identities = [
      [module, deployment.moduleCodeHash],
      [ctx.account, deployment.hostCodeHash],
      [deployment.adapter, deployment.adapterCodeHash],
      [deployment.generatedVerifier, deployment.generatedVerifierCodeHash],
    ] as const
    await Promise.all(
      identities.map(async ([address, expected]) => {
        const code = await rpc.getCode({ address, blockNumber })
        if (!code || code === '0x' || keccak256(code) !== expected.toLowerCase()) {
          throw new Error(
            'The deployed recovery code differs from the authenticated manifest. Check your network and receipt.'
          )
        }
      })
    )
    const [adapter, key, generated, generatedHash, isExecutor, supportsExecutor, supportsCall, accountId] =
      await Promise.all([
        rpc.readContract({ ...reference, functionName: 'verifier' }),
        rpc.readContract({ ...reference, functionName: 'verificationKeyId' }),
        rpc.readContract({ ...verifier, functionName: 'generatedVerifier' }),
        rpc.readContract({ ...verifier, functionName: 'generatedVerifierCodeHash' }),
        rpc.readContract({ ...reference, functionName: 'isModuleType', args: [executor] }),
        rpc.readContract({ ...host, functionName: 'supportsModule', args: [executor] }),
        rpc.readContract({ ...host, functionName: 'supportsExecutionMode', args: [zeroHash] }),
        rpc.readContract({ ...host, functionName: 'accountId' }),
      ])
    if (
      !isAddressEqual(adapter, deployment.adapter) ||
      !isAddressEqual(generated, deployment.generatedVerifier) ||
      key !== deployment.verificationKeyId.toLowerCase() ||
      generatedHash !== deployment.generatedVerifierCodeHash.toLowerCase() ||
      !isExecutor ||
      !supportsExecutor ||
      !supportsCall ||
      accountId !== 'demo.smr.1.0.0'
    ) {
      throw new Error(
        'The account or proof verifier differs from the deployment receipt. Check your setup before continuing.'
      )
    }
  }

  async function send(ctx: Context, to: Address, data: Hex) {
    const { account } = await connected(ctx)
    await verifyDeployment(ctx, deployment.manifestDigest)
    // Simulate the exact call from the chosen wallet. This also checks the host's owner
    // authorization and the module's admission rules on the same calldata sent below.
    await rpc.call({ account: account.address, to, data })
    const current = await connected(ctx)
    return current.client.sendTransaction({ account: current.account, chain: current.chain, to, data })
  }

  function manage(ctx: Context, data: Hex) {
    return send(
      ctx,
      ctx.account,
      encodeFunctionData({
        abi: hostAbi,
        functionName: 'execute',
        args: [zeroHash, concatHex([module, zeroHash, data])],
      })
    )
  }

  async function readState(account: Address) {
    checkAccount(account)
    await checkRpc()
    const block = await rpc.getBlock({ blockTag: 'latest' })
    const reference = { abi: smrAbi, address: module, blockNumber: block.number } as const
    const host = { abi: hostAbi, address: account, blockNumber: block.number } as const
    const [
      [epoch, nonce, policy],
      [targetEpoch, candidate, activateAfter],
      [digest, executeAfter, executeUntil],
      delay,
      verifier,
      owner,
      installed,
    ] = await Promise.all([
      rpc.readContract({ ...reference, functionName: 'policyOf', args: [account] }),
      rpc.readContract({ ...reference, functionName: 'pendingPolicyOf', args: [account] }),
      rpc.readContract({ ...reference, functionName: 'pendingOf', args: [account] }),
      rpc.readContract({ ...reference, functionName: 'delay' }),
      rpc.readContract({ ...reference, functionName: 'verifier' }),
      rpc.readContract({ ...host, functionName: 'recoveryOwner' }),
      rpc.readContract({ ...host, functionName: 'isModuleInstalled', args: [executor, module, '0x'] }),
    ])
    return {
      epoch,
      nonce,
      installed,
      owner,
      active: policy.commitment === zeroHash ? null : policy,
      pendingPolicy: targetEpoch === 0n ? null : { targetEpoch, candidate, activateAfter },
      queued: digest === zeroHash ? null : { digest, executeAfter, executeUntil },
      delay,
      verifier,
      blockTimestamp: Number(block.timestamp),
    }
  }

  async function checkForConsent(ctx: Context, request: Recovery) {
    checkContext(ctx, request)
    const state = await readState(ctx.account)
    if (
      !state.installed ||
      !state.active ||
      state.queued ||
      state.nonce !== request.nonce ||
      state.epoch !== request.epoch ||
      request.validUntil < state.blockTimestamp
    ) {
      throw new Error('This invitation is no longer current. Ask the requester for a fresh invitation.')
    }
    if (
      [ctx.account, module, state.owner, zeroAddress].some((a) => isAddressEqual(a, request.newOwner)) ||
      request.nextCommitment === zeroHash ||
      /^0x0+$/.test(request.nextSalt) ||
      request.nextCommitment.toLowerCase() === state.active.commitment.toLowerCase() ||
      request.nextSalt.toLowerCase() === state.active.salt.toLowerCase()
    ) {
      throw new Error('The new owner or successor policy is unsuitable. Ask for a fresh recovery request.')
    }
  }

  return {
    deployment,
    canAdvanceLocalTime: Boolean(clock),
    verifyDeployment,
    readState,
    async readOwner(account) {
      checkAccount(account)
      await checkRpc()
      return rpc.readContract({ abi: hostAbi, address: account, functionName: 'recoveryOwner' })
    },
    async waitForSuccess(hash) {
      await checkRpc()
      let replaced = false
      const receipt = await rpc.waitForTransactionReceipt({
        hash,
        onReplaced: ({ reason }) => {
          if (reason !== 'repriced') replaced = true
        },
      })
      await checkRpc()
      if (replaced || receipt.status !== 'success') {
        throw new TransactionNotAppliedError('This action did not take effect. Refresh the account and try again.')
      }
      return receipt.transactionHash
    },
    install(ctx, policy) {
      const data = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes16' }], [policy.commitment, policy.salt])
      return send(
        ctx,
        ctx.account,
        encodeFunctionData({ abi: hostAbi, functionName: 'installModule', args: [executor, module, data] })
      )
    },
    uninstall(ctx) {
      return send(
        ctx,
        ctx.account,
        encodeFunctionData({ abi: hostAbi, functionName: 'uninstallModule', args: [executor, module, '0x01'] })
      )
    },
    replacePolicy(ctx, policy) {
      return manage(ctx, encodeFunctionData({ abi: smrAbi, functionName: 'replacePolicy', args: [policy] }))
    },
    activatePolicy(ctx, p) {
      return send(
        ctx,
        module,
        encodeFunctionData({
          abi: smrAbi,
          functionName: 'activatePolicy',
          args: [ctx.account, p.targetEpoch, p.candidate],
        })
      )
    },
    cancelPolicyChange(ctx, p) {
      return manage(
        ctx,
        encodeFunctionData({
          abi: smrAbi,
          functionName: 'cancelPolicyChange',
          args: [p.targetEpoch, p.candidate],
        })
      )
    },
    invalidateApprovals(ctx) {
      return manage(ctx, encodeFunctionData({ abi: smrAbi, functionName: 'invalidateApprovals' }))
    },
    veto(ctx, digest) {
      return manage(ctx, encodeFunctionData({ abi: smrAbi, functionName: 'cancel', args: [digest] }))
    },
    expire(ctx, digest) {
      return send(ctx, module, encodeFunctionData({ abi: smrAbi, functionName: 'expire', args: [ctx.account, digest] }))
    },
    async resolveEns(name) {
      const node = namehash(normalize(name))
      await checkRpc()
      const blockNumber = await rpc.getBlockNumber({ cacheTime: 0 })
      const resolver = await rpc.readContract({
        abi: ensAbi,
        address: deployment.ens,
        functionName: 'resolver',
        args: [node],
        blockNumber,
      })
      if (resolver === zeroAddress) return { node, address: null }
      const resolved = await rpc.readContract({
        abi: ensAbi,
        address: resolver,
        functionName: 'addr',
        args: [node],
        blockNumber,
      })
      return { node, address: resolved === zeroAddress ? null : getAddress(resolved) }
    },
    async verifyApproval(ctx, request, approval) {
      checkContext(ctx, request)
      await checkRpc()
      if (!(await validSignature(rpc, module, recoveryDigest(chainId, module, request), approval))) {
        throw new Error('The wallet signature does not approve this request. Ask the friend for a fresh reply.')
      }
    },
    async signApproval(ctx, request) {
      await connected(ctx, request)
      await verifyDeployment(ctx, deployment.manifestDigest)
      await checkForConsent(ctx, request)
      const { client, account } = await connected(ctx)
      const signature = await client.signTypedData({ account, ...typedRecovery(chainId, module, request) })
      await connected(ctx)
      return signature
    },
    async confirmNewOwner(ctx, request) {
      const { account } = await connected(ctx, request)
      if (!isAddressEqual(account.address, request.newOwner)) {
        throw new Error('Connect the wallet that will take control, then confirm it can sign.')
      }
      await checkForConsent(ctx, request)
      const typed = {
        domain: {
          name: 'Secret Multisig Recovery Owner Check',
          version: '1',
          chainId,
          verifyingContract: module,
        },
        types: {
          ConfirmOwner: [
            { name: 'account', type: 'address' },
            { name: 'requestDigest', type: 'bytes32' },
          ],
        },
        primaryType: 'ConfirmOwner',
        message: { account: ctx.account, requestDigest: recoveryDigest(chainId, module, request) },
      } as const
      const current = await connected(ctx, request)
      const signature = await current.client.signTypedData({ account: current.account, ...typed })
      await connected(ctx)
      const digest = hashTypedData(typed)
      if (await validSignature(rpc, module, digest, { kind: 0, signer: request.newOwner, signature })) return
      if (!(await validSignature(rpc, module, digest, { kind: 1, signer: request.newOwner, signature }))) {
        throw new Error('The proposed owner did not confirm control. Check that wallet and try again.')
      }
    },
    async schedule(ctx, request, approvals, tag, proof) {
      checkContext(ctx, request)
      if (
        !approvals.length ||
        approvals.length > 16 ||
        approvals.some((a, i) => BigInt(a.signer) <= (i ? BigInt(approvals[i - 1].signer) : 0n))
      ) {
        throw new Error('Choose up to sixteen distinct friends in signer order, then prepare the proof again.')
      }
      return send(
        ctx,
        module,
        encodeFunctionData({ abi: smrAbi, functionName: 'schedule', args: [request, approvals, tag, proof] })
      )
    },
    async finalize(ctx, request) {
      checkContext(ctx, request)
      return send(ctx, module, encodeFunctionData({ abi: smrAbi, functionName: 'finalize', args: [request] }))
    },
    async lookupQueuedRequest(ctx, digest) {
      checkContext(ctx)
      const state = await readState(ctx.account)
      if (state.queued?.digest.toLowerCase() !== digest.toLowerCase()) return null
      // The admission block is identified by its timestamp (executeAfter minus immutable delay).
      // This keeps the log query bounded on RPC services with range limits.
      const when = BigInt(state.queued.executeAfter - state.delay)
      const latest = await rpc.getBlockNumber({ cacheTime: 0 })
      async function lowerBound(timestamp: bigint) {
        let lo = 0n,
          hi = latest + 1n
        while (lo < hi) {
          const mid = (lo + hi) / 2n
          const block = await rpc.getBlock({ blockNumber: mid })
          if (block.timestamp < timestamp) lo = mid + 1n
          else hi = mid
        }
        return lo
      }
      const [fromBlock, next] = await Promise.all([lowerBound(when), lowerBound(when + 1n)])
      if (fromBlock >= next) return null
      const logs = await rpc.getContractEvents({
        abi: smrAbi,
        address: module,
        eventName: 'RecoveryScheduled',
        args: { account: ctx.account, digest },
        fromBlock,
        toBlock: next - 1n,
      })
      for (const log of logs) {
        const tx = await rpc.getTransaction({ hash: log.transactionHash })
        if (!tx.to || !isAddressEqual(tx.to, module)) continue
        const call = decodeFunctionData({ abi: smrAbi, data: tx.input })
        if (call.functionName !== 'schedule') continue
        const request = call.args[0]
        if (
          isAddressEqual(request.account, ctx.account) &&
          recoveryDigest(chainId, module, request) === digest.toLowerCase()
        )
          return request
      }
      return null
    },
    async advanceLocalTime(ctx, seconds) {
      if (!clock || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 366 * 86400) {
        throw new Error('Choose a time within one year on the local Anvil demo.')
      }
      await connected(ctx)
      const localChain = await clock.request({ method: 'eth_chainId', params: [] })
      checkChain(Number(BigInt(localChain)))
      await clock.request({ method: 'evm_increaseTime', params: [seconds] })
      await clock.request({ method: 'evm_mine', params: [] })
    },
  }
}
