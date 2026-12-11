import {
  concatHex, createPublicClient, createWalletClient, custom, encodeAbiParameters, encodeFunctionData,
  hashTypedData, keccak256, padHex, parseAbi, toFunctionSelector, toHex, zeroHash, type Address, type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { foundry } from 'viem/chains'
import { describe, expect, it } from 'vitest'
import type { Context } from '../../core/smr/model'
import { createSmrBackend } from './index'

// Deliberately independent RPC responses: malformed ERC-1271 return bytes must survive test setup.
const guardian = privateKeyToAccount(toHex(1, { size: 32 }))
const account: Address = '0x1111111111111111111111111111111111111111'
const module: Address = '0x2222222222222222222222222222222222222222'
const adapter: Address = '0x3333333333333333333333333333333333333333'
const generatedVerifier: Address = '0x4444444444444444444444444444444444444444'
const originalOwner: Address = '0x7777777777777777777777777777777777777777'
const contractSigner: Address = '0x5555555555555555555555555555555555555555'
const ens: Address = '0x6666666666666666666666666666666666666666'
const deployment = {
  chainId: foundry.id, module, account, ens, adapter, generatedVerifier,
  moduleCodeHash: keccak256('0x60'), hostCodeHash: keccak256('0x60'),
  adapterCodeHash: keccak256('0x6060'), generatedVerifierCodeHash: keccak256('0x6061'),
  manifestDigest: toHex(123, { size: 32 }), verificationKeyId: toHex(234, { size: 32 }),
}
const policy = { salt: toHex(123, { size: 16 }), commitment: toHex(456, { size: 32 }) }
const request = {
  account, newOwner: guardian.address, epoch: 2n, nonce: 4n, validUntil: 2_000_000_000,
  nextCommitment: toHex(789, { size: 32 }), nextSalt: toHex(359, { size: 16 }),
}
const context: Context = { chainId: foundry.id, account, module }
const magic = padHex('0x1626ba7e', { size: 32, dir: 'right' })
const digest = toHex(713, { size: 32 })
const publicKeyTypes = {
  Recovery: [
    { name: 'account', type: 'address' }, { name: 'epoch', type: 'uint64' },
    { name: 'nonce', type: 'uint64' }, { name: 'newOwner', type: 'address' },
    { name: 'nextCommitment', type: 'bytes32' }, { name: 'nextSalt', type: 'bytes16' },
    { name: 'validUntil', type: 'uint48' },
  ],
} as const
const signConsent = () => guardian.signTypedData({
  domain: { name: 'Secret Multisig Recovery', version: '1', chainId: foundry.id, verifyingContract: module },
  types: publicKeyTypes, primaryType: 'Recovery', message: request,
})

type RpcArgs = { method: string; params?: unknown[] }
function fixture(rpcUrl = 'http://127.0.0.1:8545') {
  const state = {
    rpcChain: 31337, walletChain: 31337, walletResult: magic as Hex, walletCode: '0x60' as Hex,
    wrongPossessionResponse: false, blockNumber: 4, owner: originalOwner, epoch: request.epoch, nonce: request.nonce, queued: zeroHash as Hex,
    adapterCode: '0x6060' as Hex, calls: [] as { to: Address; data: Hex; block?: unknown; from?: Address }[],
    sends: [] as unknown[], timeCalls: [] as string[],
  }
  const pub = createPublicClient({ cacheTime: 0, chain: foundry, transport: custom({ request: async ({ method, params = [] }: RpcArgs) => {
    if (method === 'eth_chainId') return toHex(state.rpcChain)
    if (method === 'eth_getBlockByNumber') return { number: toHex(state.blockNumber), timestamp: '0x100', transactions: [] }
    if (method === 'eth_blockNumber') return toHex(state.blockNumber)
    if (method === 'eth_getCode') {
      const address = String(params[0]).toLowerCase()
      if (address === adapter) return state.adapterCode
      if (address === generatedVerifier) return '0x6061'
      if (address === contractSigner) return state.walletCode
      return '0x60'
    }
    if (method === 'evm_increaseTime' || method === 'evm_mine') {
      state.timeCalls.push(method)
      return '0x1'
    }
    if (method === 'eth_call') {
      const { to, data, from } = params[0] as { to: Address; data: Hex; from?: Address }
      state.calls.push({ to, data, from, block: params[1] })
      const sel = (sig: string) => data.startsWith(toFunctionSelector(sig))
      if (to === contractSigner && sel('isValidSignature(bytes32,bytes)')) return state.walletResult
      if (sel('policyOf(address)')) return encodeAbiParameters(
        [{ type: 'uint64' }, { type: 'uint64' }, { type: 'bytes32' }, { type: 'bytes16' }],
        [state.epoch, state.nonce, policy.commitment, policy.salt],
      )
      if (sel('pendingOf(address)')) return concatHex([state.queued, zeroHash, zeroHash])
      if (sel('pendingPolicyOf(address)')) return concatHex([zeroHash, zeroHash, zeroHash, zeroHash])
      if (sel('isModuleInstalled(uint256,address,bytes)') || sel('isModuleType(uint256)') ||
        sel('supportsModule(uint256)') || sel('supportsExecutionMode(bytes32)')) return toHex(1, { size: 32 })
      if (sel('accountId()')) return encodeAbiParameters([{ type: 'string' }], ['demo.smr.1.0.0'])
      if (sel('recoveryOwner()')) return padHex(state.owner, { size: 32 })
      if (sel('verifier()')) return padHex(adapter, { size: 32 })
      if (sel('verificationKeyId()')) return deployment.verificationKeyId
      if (sel('generatedVerifier()')) return padHex(generatedVerifier, { size: 32 })
      if (sel('generatedVerifierCodeHash()')) return deployment.generatedVerifierCodeHash
      if (sel('delay()')) return toHex(86400, { size: 32 })
      return '0x'
    }
    throw new Error(`Unexpected public RPC method ${method}`)
  } }, { retryCount: 0 }) })
  const walletClient = createWalletClient({ chain: foundry, account: guardian.address, transport: custom({
    request: async ({ method, params = [] }: RpcArgs) => {
      if (method === 'eth_chainId') return toHex(state.walletChain)
      if (method === 'eth_sendTransaction' || method === 'eth_signTypedData_v4') {
        state.sends.push({ method, params })
        if (method === 'eth_sendTransaction') return digest
        const typed = JSON.parse(String(params[1])) as { primaryType: string }
        if (typed.primaryType === 'ConfirmOwner' && !state.wrongPossessionResponse) {
          const requestDigest = hashTypedData({
            domain: { name: 'Secret Multisig Recovery', version: '1', chainId: foundry.id, verifyingContract: module },
            types: publicKeyTypes, primaryType: 'Recovery', message: request,
          })
          return guardian.signTypedData({
            domain: { name: 'Secret Multisig Recovery Owner Check', version: '1', chainId: foundry.id, verifyingContract: module },
            types: { ConfirmOwner: [{ name: 'account', type: 'address' }, { name: 'requestDigest', type: 'bytes32' }] },
            primaryType: 'ConfirmOwner', message: { account, requestDigest },
          })
        }
        return signConsent()
      }
      throw new Error(`Unexpected wallet RPC method ${method}`)
    },
  }, { retryCount: 0 }) })
  return { backend: createSmrBackend({ publicClient: pub, walletClient, deployment, localRpcUrl: rpcUrl }), state }
}

describe('successor backend', () => {
  it('reads policy, nonce, install status and both queues from the same block', async () => {
    const { backend, state } = fixture()
    const snapshot = await backend.readState(account)
    expect(snapshot).toMatchObject({
      active: policy, nonce: request.nonce, epoch: request.epoch, installed: true, owner: originalOwner,
      pendingPolicy: null, queued: null,
    })
    expect(state.calls.every(({ block }) => block === '0x4')).toBe(true)
  })

  it('rejects a mismatched kit, RPC, or live wallet before sending or signing', async () => {
    const { backend, state } = fixture()
    const proposal = { targetEpoch: 3n, candidate: policy, activateAfter: 1 }
    const approval = { kind: 0 as const, signer: guardian.address, signature: await signConsent() }
    const operations = (ctx: Context) => [
      () => backend.install(ctx, policy), () => backend.replacePolicy(ctx, policy),
      () => backend.invalidateApprovals(ctx), () => backend.veto(ctx, digest),
      () => backend.expire(ctx, digest), () => backend.finalize(ctx, request),
      () => backend.uninstall(ctx), () => backend.activatePolicy(ctx, proposal),
      () => backend.cancelPolicyChange(ctx, proposal),
      () => backend.schedule(ctx, request, [approval], zeroHash, '0xab'),
      () => backend.signApproval(ctx, request), () => backend.confirmNewOwner(ctx, request),
    ]
    for (const operation of operations({ ...context, chainId: 1 })) await expect(operation()).rejects.toThrow()
    for (const operation of operations({ ...context, module: adapter })) await expect(operation()).rejects.toThrow()
    state.rpcChain = 1
    for (const operation of operations(context)) await expect(operation()).rejects.toThrow()
    state.rpcChain = 31337
    state.walletChain = 1
    for (const operation of operations(context)) await expect(operation()).rejects.toThrow()
    expect(state.sends).toEqual([])
  })

  it('asks the wallet for EIP-712 approval only while the request matches the active admission state', async () => {
    const { backend, state } = fixture()
    const signature = await backend.signApproval(context, request)
    expect(signature).toBe(await signConsent())
    expect(state.sends).toEqual([{ method: 'eth_signTypedData_v4', params: [
      expect.stringMatching(new RegExp(guardian.address, 'i')),
      expect.stringContaining('"primaryType":"Recovery"'),
    ] }])
    state.blockNumber++
    state.epoch++
    await expect(backend.signApproval(context, request)).rejects.toThrow()
    state.blockNumber++
    state.epoch--
    state.nonce++
    await expect(backend.signApproval(context, request)).rejects.toThrow()
    state.blockNumber++
    state.nonce--
    state.queued = digest
    await expect(backend.signApproval(context, request)).rejects.toThrow()
    state.blockNumber++
    state.queued = zeroHash
    await expect(backend.signApproval(context, { ...request, validUntil: 255 })).rejects.toThrow()
    expect(state.sends).toHaveLength(1)
  })

  it('verifies only a 65-byte canonical EOA signature for the exact typed request', async () => {
    const { backend } = fixture()
    const signature = await signConsent()
    const approval = { signer: guardian.address, kind: 0 as const, signature }
    await backend.verifyApproval(context, request, approval)
    const malformed = [
      concatHex([signature.slice(0, 130) as Hex, '0x01']),
      signature.slice(0, 130) as Hex,
      concatHex([zeroHash, `0x${signature.slice(66)}`]),
      concatHex([signature.slice(0, 66) as Hex, toHex((1n << 256n) - 1n, { size: 32 }), '0x1b']),
    ]
    for (const invalid of malformed) {
      await expect(backend.verifyApproval(context, request, { ...approval, signature: invalid })).rejects.toThrow()
    }
    await expect(backend.verifyApproval(context, { ...request, nonce: request.nonce + 1n }, approval)).rejects.toThrow()
  })

  it('requires contract code and exactly one canonically padded ERC-1271 word', async () => {
    const { backend, state } = fixture()
    const approval = { kind: 1 as const, signer: contractSigner, signature: '0xabcd' as Hex }
    await backend.verifyApproval(context, request, approval)
    expect(state.calls.find(c => c.to === contractSigner)?.from?.toLowerCase()).toBe(module)
    for (const invalid of ['0x', '0x1626ba7e', concatHex([magic, '0x00']), padHex('0x20c13b0b', { size: 32, dir: 'right' }),
      concatHex([magic.slice(0, -2) as Hex, '0x01'])] as const) {
      state.walletResult = invalid
      await expect(backend.verifyApproval(context, request, approval)).rejects.toThrow()
    }
    state.walletResult = magic
    state.walletCode = '0x'
    await expect(backend.verifyApproval(context, request, approval)).rejects.toThrow()
  })

  it('checks new owner control with a separate challenge that cannot use a guardian consent signature', async () => {
    const { backend, state } = fixture()
    await backend.confirmNewOwner(context, request)
    expect(state.sends).toEqual([{ method: 'eth_signTypedData_v4', params: [
      expect.any(String), expect.stringContaining('"primaryType":"ConfirmOwner"'),
    ] }])
    state.wrongPossessionResponse = true
    await expect(backend.confirmNewOwner(context, request)).rejects.toThrow()
    await expect(backend.confirmNewOwner(context, { ...request, newOwner: contractSigner })).rejects.toThrow()
    expect(state.sends).toHaveLength(2)
  })

  it('requires a sorted, unique quorum before simulating the exact batch sent to the module', async () => {
    const { backend, state } = fixture()
    const a = { kind: 1 as const, signer: contractSigner, signature: '0xac' as Hex }
    const b = { kind: 0 as const, signer: guardian.address, signature: await signConsent() }
    for (const batch of [[], [b, a], [a, a], Array.from({ length: 17 }, () => a)]) {
      await expect(backend.schedule(context, request, batch, digest, '0x0f')).rejects.toThrow()
    }
    expect(state.sends).toEqual([])
    await backend.schedule(context, request, [a, b], digest, '0x0f')
    const schedule = 'schedule((address,uint64,uint64,address,bytes32,bytes16,uint48),(uint8,address,bytes)[],bytes32,bytes)'
    const simulated = state.calls.find(c => c.to === module && c.data.startsWith(toFunctionSelector(schedule)))
    expect(simulated?.from?.toLowerCase()).toBe(guardian.address.toLowerCase())
    expect(state.sends).toEqual([{ method: 'eth_sendTransaction', params: [expect.objectContaining({ to: module, data: simulated?.data })] }])
  })

  it('checks the enrollment manifest digest and deployed verifier runtime before proving', async () => {
    const { backend, state } = fixture()
    await backend.verifyDeployment(context, deployment.manifestDigest)
    await expect(backend.verifyDeployment(context, digest)).rejects.toThrow()
    state.blockNumber++
    state.adapterCode = '0x6062'
    await expect(backend.verifyDeployment(context, deployment.manifestDigest)).rejects.toThrow()
  })

  it('blocks time travel on a non-loopback RPC even with local chain ID', async () => {
    const { backend, state } = fixture('https://chain.example')
    expect(backend.canAdvanceLocalTime).toBe(false)
    await expect(backend.advanceLocalTime(context, 86400)).rejects.toThrow()
    expect(state.timeCalls).toEqual([])
  })

  it('calls the account to invalidate consent and calls the module to expire a request', async () => {
    const { backend, state } = fixture()
    state.owner = guardian.address
    await backend.invalidateApprovals(context)
    await backend.expire(context, digest)
    const invalidate = encodeFunctionData({ abi: parseAbi(['function invalidateApprovals()']), functionName: 'invalidateApprovals' })
    const hostCall = encodeFunctionData({ abi: parseAbi(['function execute(bytes32,bytes)']),
      functionName: 'execute', args: [zeroHash, concatHex([module, zeroHash, invalidate])] })
    const expire = encodeFunctionData({ abi: parseAbi(['function expire(address,bytes32)']),
      functionName: 'expire', args: [account, digest] })
    expect(state.sends).toEqual([
      { method: 'eth_sendTransaction', params: [expect.objectContaining({ to: account, data: hostCall })] },
      { method: 'eth_sendTransaction', params: [expect.objectContaining({ to: module, data: expire })] },
    ])
  })
})
