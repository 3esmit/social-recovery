import {
  encodeFunctionData, getAddress, isAddressEqual, parseAbi, toHex, zeroAddress, zeroHash,
  type Address, type Hex, type PublicClient, type WalletClient,
} from 'viem';
import { approveHash, ensNamehash, leafHash, signingHash } from '../../core/encoding';
import type {
  ApprovalCall, ApprovalIdentity, RecoveryBackend, RecoveryContext, RecoveryDeployment, RecoverySet,
} from '../types';
import { multisigRecoveryAbi } from './abi';

// Stage 1 keys setup and cancellation by msg.sender. These owner calls must originate from the host.
const hostAbi = parseAbi([
  'function RECOVERY() view returns (address)',
  'function setupRecovery(bytes32 publicHash, uint256 setupDelay)',
  'function cancelRecoverySetup()',
]);
const registryAbi = parseAbi(['function resolver(bytes32 node) view returns (address)']);
const resolverAbi = parseAbi(['function addr(bytes32 node) view returns (address)']);

function recoverySet([publicHash, setupDelay, timestamp]: readonly [Hex, bigint, bigint]): RecoverySet | null {
  return publicHash === zeroHash ? null : { publicHash, setupDelay, timestamp };
}

interface Options {
  deployment: RecoveryDeployment;
  publicClient: PublicClient;
  walletClient?: WalletClient;
}

export function createErc2429Backend({ deployment, publicClient, walletClient }: Options): RecoveryBackend {
  const { chainId } = deployment;
  const singleton = getAddress(deployment.recoveryContract);
  if (!Number.isSafeInteger(chainId) || chainId < 1 || singleton === zeroAddress) {
    throw new Error('Invalid recovery deployment.');
  }

  function checkChain(source: string, actual: number) {
    if (actual !== chainId) {
      throw new Error(`Chain mismatch: ${source} uses chain ${actual}; recovery deployment uses chain ${chainId}.`);
    }
  }

  function checkContext(context: RecoveryContext) {
    checkChain('Request or kit', context.chainId);
    if (!isAddressEqual(context.recoveryContract, singleton)) {
      throw new Error('Recovery contract mismatch: this request or kit belongs to a different deployment.');
    }
    if (isAddressEqual(context.account, zeroAddress)) throw new Error('Missing recovery account.');
  }

  async function checkRpc() {
    checkChain('RPC', await publicClient.getChainId());
  }

  function connectedWallet() {
    if (!walletClient?.account || !walletClient.chain) throw new Error('Connect a wallet on the recovery chain.');
    return { wallet: walletClient, account: walletClient.account, chain: walletClient.chain };
  }

  async function send(context: RecoveryContext, to: Address, data: Hex) {
    checkContext(context);
    const { wallet, account, chain } = connectedWallet();
    checkChain('Configured wallet', chain.id);
    const [walletChain, rpcChain] = await Promise.all([wallet.getChainId(), publicClient.getChainId()]);
    checkChain('Wallet', walletChain);
    checkChain('RPC', rpcChain);
    // Viem checks the live JSON-RPC wallet again at send time. Local signatures bind this chain ID.
    return wallet.sendTransaction({ account, chain, to, data });
  }

  async function hostWrite(context: RecoveryContext, data: Hex) {
    checkContext(context);
    await checkRpc();
    const hostRecovery = await publicClient.readContract({
      address: context.account, abi: hostAbi, functionName: 'RECOVERY',
    });
    if (!isAddressEqual(hostRecovery, singleton)) {
      throw new Error('The smart account is configured for a different recovery contract.');
    }
    return send(context, context.account, data);
  }

  function approval(request: ApprovalCall, guardian: ApprovalIdentity) {
    checkContext(request);
    if (!isAddressEqual(request.account, request.calldest)) {
      throw new Error('The approval destination must be the recovery account.');
    }
    const signer = getAddress(guardian.signer);
    if (signer === zeroAddress) throw new Error('Missing guardian signer.');
    const leaf = leafHash(guardian.ensNode === zeroHash ? signer : guardian.ensNode);
    const digest = approveHash(leaf, request.partialReveal, request.calldest, request.calldata);
    return { signer, ensNode: guardian.ensNode, leafHash: leaf, approveHash: digest,
      signingHash: signingHash(singleton, BigInt(chainId), digest, guardian.ensNode) };
  }

  return {
    deployment: Object.freeze({ chainId, recoveryContract: singleton }),
    capabilities: Object.freeze({ supportsOffchainSignature: true, supportsEns: true }),

    async readState(account) {
      await checkRpc();
      const block = await publicClient.getBlock({ blockTag: 'latest' });
      const atBlock = { address: singleton, abi: multisigRecoveryAbi, blockNumber: block.number } as const;
      const [current, next, nonce] = await Promise.all([
        publicClient.readContract({ ...atBlock, functionName: 'active', args: [account] }),
        publicClient.readContract({ ...atBlock, functionName: 'pending', args: [account] }),
        publicClient.readContract({ ...atBlock, functionName: 'nonce', args: [account] }),
      ]);
      const active = recoverySet(current);
      const pending = recoverySet(next);
      return { active, pending, nonce, blockTimestamp: block.timestamp,
        pendingActivatesAt: pending && active ? pending.timestamp + active.setupDelay : null };
    },

    async setup(context, publicHash, setupDelay) {
      return hostWrite(context, encodeFunctionData({
        abi: hostAbi, functionName: 'setupRecovery', args: [publicHash, setupDelay],
      }));
    },

    async activate(context) {
      return send(context, singleton, encodeFunctionData({
        abi: multisigRecoveryAbi, functionName: 'activate', args: [context.account],
      }));
    },

    async cancelSetup(context) {
      return hostWrite(context, encodeFunctionData({ abi: hostAbi, functionName: 'cancelRecoverySetup' }));
    },

    async resolveEns(name) {
      const node = ensNamehash(name);
      await checkRpc();
      const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
      const registry = await publicClient.readContract({
        address: singleton, abi: multisigRecoveryAbi, functionName: 'ens', blockNumber,
      });
      if (registry === zeroAddress) return { node, address: null };
      const resolver = await publicClient.readContract({
        address: registry, abi: registryAbi, functionName: 'resolver', args: [node], blockNumber,
      });
      if (resolver === zeroAddress) return { node, address: null };
      const address = await publicClient.readContract({
        address: resolver, abi: resolverAbi, functionName: 'addr', args: [node], blockNumber,
      });
      return { node, address: address === zeroAddress ? null : address };
    },

    async signingPayload(request, guardian) {
      const payload = approval(request, guardian);
      await checkRpc();
      if (walletClient) checkChain('Wallet', await walletClient.getChainId());
      return payload;
    },

    async isApproved(request, guardian) {
      const payload = approval(request, guardian);
      await checkRpc();
      return publicClient.readContract({
        address: singleton, abi: multisigRecoveryAbi, functionName: 'approved',
        args: [payload.leafHash, payload.approveHash],
      });
    },

    async approve(request, guardian) {
      const payload = approval(request, guardian);
      if (!isAddressEqual(connectedWallet().account.address, payload.signer)) {
        throw new Error('Direct approval requires the connected guardian wallet.');
      }
      return send(request, singleton, encodeFunctionData({
        abi: multisigRecoveryAbi, functionName: 'approve', args: [payload.approveHash, payload.ensNode],
      }));
    },

    async approvePreSigned(request, response) {
      checkContext(response);
      const payload = approval(request, response);
      if (!isAddressEqual(request.account, response.account) ||
          payload.approveHash.toLowerCase() !== response.approveHash.toLowerCase()) {
        throw new Error('The signed approval does not match this recovery request.');
      }
      return send(request, singleton, encodeFunctionData({
        abi: multisigRecoveryAbi, functionName: 'approvePreSigned',
        args: [payload.signer, payload.approveHash, payload.ensNode, response.signature],
      }));
    },

    async execute(context, execution) {
      const leaves = execution.guardians.flatMap(({ leafHash, weight }) => [leafHash, toHex(weight, { size: 32 })]);
      return send(context, singleton, encodeFunctionData({
        abi: multisigRecoveryAbi, functionName: 'execute',
        args: [execution.executeHash, execution.merkleRoot, context.account, execution.calldata,
          leaves, execution.proofs, execution.indexes],
      }));
    },
  };
}
