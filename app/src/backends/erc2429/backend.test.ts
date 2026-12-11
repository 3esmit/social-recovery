import {
  createPublicClient, createWalletClient, custom, decodeFunctionData, encodeAbiParameters,
  parseAbi, toHex, zeroAddress, zeroHash, type Address, type Hex,
} from 'viem';
import { foundry } from 'viem/chains';
import { expect, it } from 'vitest';
import { ensNamehash } from '../../core/encoding';
import { createErc2429Backend } from './index';
import { multisigRecoveryAbi } from './abi';

const contract: Address = '0x0000000000000000000000000000000000000001';
const account: Address = '0x0000000000000000000000000000000000000002';
const signer: Address = '0x0000000000000000000000000000000000000003';
const registry: Address = '0x0000000000000000000000000000000000000004';
const resolver: Address = '0x0000000000000000000000000000000000000005';
const context = { chainId: 31337, recoveryContract: contract, account };
const request = { ...context, calldest: account, calldata: '0xaabb', partialReveal: toHex(12n, { size: 32 }) } as const;
const guardian = { signer, ensNode: zeroHash };
const hostAbi = parseAbi([
  'function setupRecovery(bytes32,uint256)', 'function cancelRecoverySetup()', 'function RECOVERY() view returns (address)',
]);

function fixture() {
  const state = { rpcChain: 31337, walletChain: 31337, hostRecovery: contract };
  const writes: { to: Address; data: Hex; from: Address }[] = [];
  const reads: { functionName: string; address: Address; block: unknown }[] = [];
  const transport = custom({ request: async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    if (method === 'eth_chainId') return toHex(state.rpcChain);
    if (method === 'eth_getBlockByNumber') return { number: '0x9', timestamp: '0x90', transactions: [] };
    if (method === 'eth_blockNumber') return '0x9';
    if (method === 'eth_call') {
      const { to, data } = params[0] as { to: Address; data: Hex };
      const abi = to === contract ? multisigRecoveryAbi : to === account ? hostAbi :
        parseAbi(['function resolver(bytes32) view returns (address)', 'function addr(bytes32) view returns (address)']);
      const { functionName } = decodeFunctionData({ abi, data });
      reads.push({ functionName, address: to, block: params[1] });
      const addressResult = (value: Address) => encodeAbiParameters([{ type: 'address' }], [value]);
      switch (functionName) {
        case 'RECOVERY': return addressResult(state.hostRecovery);
        case 'ens': return addressResult(registry);
        case 'resolver': return addressResult(resolver);
        case 'addr': return addressResult(signer);
        case 'approved': return encodeAbiParameters([{ type: 'bool' }], [true]);
        case 'active': case 'pending':
          return encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }],
            [request.partialReveal, functionName === 'active' ? 150n : 10n, functionName === 'active' ? 1n : 125n]);
        case 'nonce': return toHex(8n, { size: 32 });
      }
    }
    throw new Error(`Unexpected public RPC method ${method}.`);
  } }, { retryCount: 0 });
  const walletTransport = custom({ request: async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    if (method === 'eth_chainId') return toHex(state.walletChain);
    if (method === 'eth_sendTransaction') {
      writes.push(params[0] as typeof writes[number]);
      return toHex(1, { size: 32 });
    }
    throw new Error(`Unexpected wallet RPC method ${method}.`);
  } }, { retryCount: 0 });
  const publicClient = createPublicClient({ chain: foundry, transport });
  const walletClient = createWalletClient({ account: signer, chain: foundry, transport: walletTransport });
  return { backend: createErc2429Backend({ publicClient, walletClient, deployment: context }), reads, writes, state };
}

it('reads a coherent snapshot and uses the active delay for pending activation', async () => {
  const { backend, reads } = fixture();
  const state = await backend.readState(account);
  expect(state.blockTimestamp).toBe(144n);
  expect(state.nonce).toBe(8n);
  expect(state.pendingActivatesAt).toBe(275n);
  expect(reads).toHaveLength(3);
  expect(reads.every((read) => read.block === '0x9')).toBe(true);
});

it('uses the singleton’s ENS registry and the resolver that approve will query', async () => {
  const { backend, reads } = fixture();
  expect(await backend.resolveEns('carol.eth')).toEqual({ node: ensNamehash('carol.eth'), address: signer });
  expect(reads.map(({ address, functionName, block }) => [address, functionName, block])).toEqual([
    [contract, 'ens', '0x9'], [registry, 'resolver', '0x9'], [resolver, 'addr', '0x9'],
  ]);
});

it('routes owner-only writes through the account and checks its configured singleton', async () => {
  const { backend, writes, state } = fixture();
  await backend.setup(context, request.partialReveal, 48n);
  await backend.cancelSetup(context);
  expect(writes.map(({ to }) => to)).toEqual([account, account]);
  expect(writes.map(({ data }) => decodeFunctionData({ abi: hostAbi, data }).functionName))
    .toEqual(['setupRecovery', 'cancelRecoverySetup']);
  state.hostRecovery = zeroAddress;
  await expect(backend.setup(context, request.partialReveal, 48n)).rejects.toThrow(/different recovery contract/);
  expect(writes).toHaveLength(2);
});

it('encodes singleton writes and binds relayed approvals to the original request', async () => {
  const { backend, writes } = fixture();
  const payload = await backend.signingPayload(request, guardian);
  const response = { ...context, ...guardian, approveHash: payload.approveHash, signature: '0xab' as Hex };
  await backend.activate(context);
  await backend.approve(request, guardian);
  await backend.approvePreSigned(request, response);
  await expect(backend.approvePreSigned({ ...request, calldata: '0xbeef' }, response)).rejects.toThrow(/does not match/);
  expect(await backend.isApproved(request, guardian)).toBe(true);
  await backend.execute(context, {
    executeHash: request.partialReveal, merkleRoot: request.partialReveal, calldata: request.calldata,
    guardians: [{ leafHash: payload.leafHash, weight: 100n }], proofs: [], indexes: [],
  });
  expect(writes.map(({ to }) => to)).toEqual([contract, contract, contract, contract]);
  const calls = writes.map(({ data }) => decodeFunctionData({ abi: multisigRecoveryAbi, data }));
  expect(calls.map(({ functionName }) => functionName)).toEqual(['activate', 'approve', 'approvePreSigned', 'execute']);
  expect(calls[1].args).toEqual([payload.approveHash, zeroHash]);
  expect(calls[2].args).toEqual([signer, payload.approveHash, zeroHash, '0xab']);
  expect(calls[3].args).toEqual([request.partialReveal, request.partialReveal, account, request.calldata,
    [payload.leafHash, toHex(100n, { size: 32 })], [], []]);
});

it('checks the request, live public RPC, and live wallet network on each write', async () => {
  const { backend, writes, state } = fixture();
  const payload = await backend.signingPayload(request, guardian);
  const response = { ...context, ...guardian, approveHash: payload.approveHash, signature: '0x' as Hex };
  const execution = { executeHash: zeroHash, merkleRoot: zeroHash, calldata: '0x' as Hex, guardians: [], proofs: [], indexes: [] };
  function operations(ctx: typeof context) {
    return [
      () => backend.setup(ctx, request.partialReveal, 0n), () => backend.cancelSetup(ctx), () => backend.activate(ctx),
      () => backend.approve({ ...request, ...ctx }, guardian),
      () => backend.approvePreSigned({ ...request, ...ctx }, response), () => backend.execute(ctx, execution),
    ];
  }
  for (const write of operations({ ...context, chainId: 1 })) await expect(write()).rejects.toThrow(/Chain mismatch/);
  for (const write of operations({ ...context, recoveryContract: signer })) await expect(write()).rejects.toThrow(/contract mismatch/);
  state.rpcChain = 1;
  for (const write of operations(context)) await expect(write()).rejects.toThrow(/RPC uses chain 1/);
  state.rpcChain = 31337;
  state.walletChain = 1;
  for (const write of operations(context)) await expect(write()).rejects.toThrow(/Wallet uses chain 1/);
  expect(writes).toHaveLength(0);
});
