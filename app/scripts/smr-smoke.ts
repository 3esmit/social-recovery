// Public development identities only. Run against a fresh DeploySMR deployment.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicClient, createWalletClient, http, size, type Address } from 'viem'
import { foundry } from 'viem/chains'
import { createSmrBackend } from '../src/backends/smr'
import { parseDeployment } from '../src/local-deployment'
import {
  createKit, createSuccessorKit, parseKit, parseLocator, restoreKit, serializeKit, serializeLocator,
  type CreatedKit,
} from '../src/core/smr/kit'
import { buildWitness, recoveryDigest, sortedApprovals, type Approval, type Recovery } from '../src/core/smr/model'
import {
  decodeFinalizeFragment, decodeRequestFragment, decodeResponseFragment, encodeFinalizeFragment,
  encodeRequestFragment, encodeResponseFragment, matchApprovalResponse,
} from '../src/core/smr/payloads'
import { proveWithAssets, type ProverAsset } from '../src/core/smr/proverEngine'
import { readProofAsset } from './prover-assets'
import { demoAccounts } from '../src/wallet/anvil-accounts'

const manifestPath = 'app/public/deployments/31337.manifest.json'

function readRepoFile(path: string) {
  return readFile(new URL(`../../${path}`, import.meta.url))
}

function reopenExport(kit: CreatedKit) {
  const receipt = parseLocator(serializeLocator(kit.locator))
  const backup = parseKit(serializeKit(kit))
  assert.deepEqual(backup.locator, receipt)
  return { receipt, envelope: backup.envelope }
}

export async function runSmrSmoke(rpcUrl: string) {
  const rpc = new URL(rpcUrl)
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(rpc.hostname) && rpc.protocol === 'http:' &&
    !rpc.username && !rpc.password && rpc.pathname === '/' && !rpc.search && !rpc.hash,
  'Use a loopback Anvil RPC.')
  const transport = http(rpc.origin, { retryCount: 0, fetchOptions: { redirect: 'error' } })
  const client = createPublicClient({ chain: foundry, transport, cacheTime: 0, pollingInterval: 100 })
  assert.equal(await client.getChainId(), foundry.id, 'Anvil must use chain ID 31337.')
  const config: unknown = JSON.parse((await readRepoFile('app/public/deployments/31337.json')).toString('utf8'))
  const manifest = await readRepoFile(manifestPath)
  const deployment = parseDeployment(config, manifest, foundry.id)
  // Download and authenticate the public proof files before changing the demo account.
  const [artifact, vk, g1, g2] = await Promise.all(['recovery.json', 'vk', 'g1.dat', 'g2.dat'].map(readProofAsset))
  const proofAssets = { manifest, artifact, vk, g1, g2 } satisfies Record<ProverAsset, Uint8Array>
  const { account, module, chainId, manifestDigest } = deployment
  const context = { account, module, chainId }
  function backendFor(address: Address) {
    return createSmrBackend({
      publicClient: client, deployment, localRpcUrl: rpc.origin,
      walletClient: createWalletClient({ account: address, chain: foundry, transport }),
    })
  }
  const [owner, alice, bob, carol, newOwner] = demoAccounts
  const manager = backendFor(owner.address)
  const requester = backendFor(newOwner.address)
  const relayer = backendFor(bob.address)
  await manager.verifyDeployment(context, manifestDigest)
  const initial = await manager.readState(account)
  assert.equal(initial.owner, owner.address, 'Restart Anvil and deploy a fresh host controlled by Anvil #0.')
  assert(!initial.installed && !initial.active && !initial.pendingPolicy && !initial.queued, 'Use a fresh host.')
  const pinned = await manager.resolveEns('carol.eth')
  assert.equal(pinned.address, carol.address)
  const friends = [
    { kind: 0 as const, weight: 1, address: alice.address, label: 'Alice' },
    { kind: 0 as const, weight: 1, address: bob.address, label: 'Bob' },
    { kind: 0 as const, weight: 1, address: pinned.address, label: 'carol.eth' },
  ]
  const password = 'public local smoke fixture password'
  const enrollment = { ...context, epoch: initial.epoch + 1n, manifestDigest }
  const first = await createKit(password, enrollment, friends, 2)
  const saved = reopenExport(first)
  await manager.waitForSuccess(await manager.install(context, first.policy))
  const pending = await manager.readState(account)
  assert(pending.pendingPolicy && !pending.active)
  await manager.advanceLocalTime(context, pending.pendingPolicy.activateAfter - pending.blockTimestamp)
  await relayer.waitForSuccess(await relayer.activatePolicy(context, pending.pendingPolicy))
  const active = await requester.readState(account)
  assert.deepEqual(active.active, first.policy)
  assert.equal(active.epoch, enrollment.epoch)
  assert.equal(active.nonce, 0n)
  const restored = await restoreKit(password, saved.receipt, saved.envelope, active.active, enrollment)
  console.log('Policy installed and activated. Restored kit matches the active commitment.')

  const nextEnrollment = { ...enrollment, epoch: active.epoch + 1n }
  const successor = await createSuccessorKit(password, nextEnrollment, restored)
  // Reopen the actual exported bytes before inviting either signer.
  const verifiedBackup = reopenExport(successor)
  await restoreKit(password, verifiedBackup.receipt, verifiedBackup.envelope, successor.policy, nextEnrollment)
  const request: Recovery = {
    account, epoch: active.epoch, nonce: active.nonce, newOwner: newOwner.address,
    nextCommitment: successor.policy.commitment, nextSalt: successor.policy.salt,
    validUntil: active.blockTimestamp + 3600,
  }
  await requester.confirmNewOwner(context, request)
  const digest = recoveryDigest(chainId, module, request)
  const signed: Approval[] = []
  for (const friend of [alice, carol]) {
    const invitation = decodeRequestFragment(encodeRequestFragment({
      v: 2, chainId, module, request, signer: friend.address, kind: 0,
    }), chainId)
    const signature = await backendFor(friend.address).signApproval(context, invitation.request)
    const response = decodeResponseFragment(encodeResponseFragment({
      v: 2, chainId, module, account, digest, signer: friend.address, kind: invitation.kind, signature,
    }), chainId)
    matchApprovalResponse(invitation, response)
    await requester.verifyApproval(context, request, response)
    signed.push(response)
  }
  const approvals = sortedApprovals(signed)
  const { witness, tag } = buildWitness(restored.scope, restored.key, restored.guardians, restored.threshold, digest, approvals)
  await requester.verifyDeployment(context, manifestDigest)
  const { proof, witnessMs, provingMs } = await proveWithAssets(
    witness, manifestDigest, async name => proofAssets[name],
  )
  console.log(`Genuine two-signer WASM proof: witness ${witnessMs.toFixed(0)} ms, prove ${provingMs.toFixed(0)} ms, ${size(proof)} bytes.`)
  await relayer.waitForSuccess(await relayer.schedule(context, request, approvals, tag, proof))
  const scheduled = await requester.readState(account)
  assert.equal(scheduled.nonce, active.nonce + 1n)
  assert(scheduled.queued && scheduled.queued.digest === digest)
  assert.equal(scheduled.owner, owner.address)
  await requester.advanceLocalTime(context, scheduled.queued.executeAfter - scheduled.blockTimestamp)
  const publicRequest = decodeFinalizeFragment(encodeFinalizeFragment({ v: 2, chainId, module, request }), chainId)
  await relayer.waitForSuccess(await relayer.finalize(context, publicRequest.request))
  const final = await requester.readState(account)
  assert.equal(await requester.readOwner(account), newOwner.address)
  assert.equal(final.epoch, nextEnrollment.epoch)
  assert.equal(final.nonce, 0n)
  assert.equal(final.pendingPolicy, null)
  assert.equal(final.queued, null)
  assert.deepEqual(final.active, successor.policy)
  await restoreKit(password, verifiedBackup.receipt, verifiedBackup.envelope, final.active, nextEnrollment)
  console.log(`PASS. Anvil #4 controls the host. Successor kit restored at epoch ${final.epoch}, nonce ${final.nonce}.`)
}
