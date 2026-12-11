import {
  encodeFunctionData, getAddress, isAddressEqual, parseAbi, toHex, zeroAddress, zeroHash,
  type Address, type Hex, type PublicClient, type WalletClient,
} from 'viem';
import { approveHash, ensNamehash, leafHash, signingHash } from '../../core/encoding';
import { TransactionNotAppliedError } from '../types';
import type {
  ApprovalCall, ApprovalIdentity, RecoveryBackend, RecoveryContext, RecoveryDeployment, RecoverySet, SignedApproval,
} from '../types';
import { multisigRecoveryAbi } from './abi';

// Stage 1 keys setup and cancellation by msg.sender. These owner calls must originate from the host.
const hostAbi = parseAbi([
  'function RECOVERY() view returns (address)',
  'function owner() view returns (address)',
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

  function digestForLeaf(request: ApprovalCall, leaf: Hex) {
    checkContext(request);
    if (!isAddressEqual(request.account, request.calldest)) {
      throw new Error('The approval destination must be the recovery account.');
    }
    return approveHash(leaf, request.partialReveal, request.calldest, request.calldata);
  }

  function approval(request: ApprovalCall, guardian: ApprovalIdentity) {
    const signer = getAddress(guardian.signer);
    if (signer === zeroAddress) throw new Error('Missing guardian signer.');
    const leaf = leafHash(guardian.ensNode === zeroHash ? signer : guardian.ensNode);
    const digest = digestForLeaf(request, leaf);
    return { signer, ensNode: guardian.ensNode, leafHash: leaf, approveHash: digest,
      signingHash: signingHash(singleton, BigInt(chainId), digest, guardian.ensNode) };
  }

  function signedArgs(request: ApprovalCall, response: SignedApproval) {
    checkContext(response);
    const payload = approval(request, response);
    if (!isAddressEqual(request.account, response.account) ||
        payload.approveHash.toLowerCase() !== response.approveHash.toLowerCase()) {
      throw new Error('The signed approval does not match this recovery request.');
    }
    return [payload.signer, payload.approveHash, payload.ensNode, response.signature] as const;
  }

  async function resolveEnsNode(node: Hex) {
    await checkRpc();
    const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
    const registry = await publicClient.readContract({
      address: singleton, abi: multisigRecoveryAbi, functionName: 'ens', blockNumber,
    });
    if (registry === zeroAddress) return null;
    const resolver = await publicClient.readContract({
      address: registry, abi: registryAbi, functionName: 'resolver', args: [node], blockNumber,
    });
    if (resolver === zeroAddress) return null;
    const address = await publicClient.readContract({
      address: resolver, abi: resolverAbi, functionName: 'addr', args: [node], blockNumber,
    });
    return address === zeroAddress ? null : address;
  }

  async function recorded(leaf: Hex, digest: Hex) {
    await checkRpc();
    return publicClient.readContract({
      address: singleton, abi: multisigRecoveryAbi, functionName: 'approved', args: [leaf, digest],
    });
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

    async readOwner(account) {
      await checkRpc();
      return publicClient.readContract({ address: account, abi: hostAbi, functionName: 'owner' });
    },

    async waitForSuccess(hash) {
      await checkRpc();
      let replaced = false;
      const receipt = await publicClient.waitForTransactionReceipt({
        hash, onReplaced: ({ reason }) => { replaced = reason !== 'repriced'; },
      });
      if (replaced) {
        throw new TransactionNotAppliedError('Your wallet replaced this action. Refresh the account before trying again.');
      }
      if (receipt.status !== 'success') {
        throw new TransactionNotAppliedError('The transaction failed. Refresh the account and try again.');
      }
      return receipt.transactionHash;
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
      return { node, address: await resolveEnsNode(node) };
    },
    resolveEnsNode,

    async signingPayload(request, guardian) {
      const payload = approval(request, guardian);
      await checkRpc();
      if (walletClient) checkChain('Wallet', await walletClient.getChainId());
      return payload;
    },

    async isApproved(request, guardian) {
      const payload = approval(request, guardian);
      return recorded(payload.leafHash, payload.approveHash);
    },

    async isApprovedForLeaf(request, leaf) {
      return recorded(leaf, digestForLeaf(request, leaf));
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
      return send(request, singleton, encodeFunctionData({
        abi: multisigRecoveryAbi, functionName: 'approvePreSigned',
        args: signedArgs(request, response),
      }));
    },

    async verifyPreSigned(request, response) {
      const args = signedArgs(request, response);
      await checkRpc();
      const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
      // A void method on an address without code can appear to simulate successfully.
      const code = await publicClient.getCode({ address: singleton, blockNumber });
      if (!code || code === '0x') throw new Error('Recovery is unavailable here. Check the network and deployment.');
      // eth_call discards the approval. The singleton checks current/legacy ERC-1271, ECDSA and ENS itself.
      await publicClient.simulateContract({
        address: singleton, abi: multisigRecoveryAbi, functionName: 'approvePreSigned',
        args, account: walletClient?.account?.address, blockNumber,
      });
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
