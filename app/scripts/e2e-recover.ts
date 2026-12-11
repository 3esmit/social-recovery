// Public development identities only. Run against a fresh DeploySMR deployment.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, http, size, type Address } from 'viem'
import { foundry } from 'viem/chains'
import { createSmrBackend } from '../src/backends/smr'
import { parseDeployment } from '../src/local-deployment'
import {
  createKit, createSuccessorKit, parseLocator, restoreKit, serializeLocator,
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

function backupPaths(directory: string, epoch: bigint) {
  return {
    envelope: join(directory, `recovery-kit-epoch-${epoch}.smr`),
    receipt: join(directory, `recovery-receipt-epoch-${epoch}.json`),
  }
}

async function saveBackup(directory: string, kit: CreatedKit) {
  const files = backupPaths(directory, kit.locator.epoch)
  await writeFile(files.envelope, kit.envelope, { flag: 'wx' })
  await writeFile(files.receipt, serializeLocator(kit.locator), { flag: 'wx' })
}

async function readBackup(directory: string, epoch: bigint) {
  const files = backupPaths(directory, epoch)
  const [envelope, receipt] = await Promise.all([readFile(files.envelope), readFile(files.receipt, 'utf8')])
  assert.equal(envelope.toString('ascii', 0, 4), 'SMR1', 'The portable kit must have the canonical binary header.')
  return { envelope, receipt: parseLocator(receipt) }
}

export async function runRecovery(rpcUrl: string) {
  const directory = await mkdtemp(join(tmpdir(), 'smr-recovery-e2e-'))
  try {
    await recoverOnAnvil(rpcUrl, directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function recoverOnAnvil(rpcUrl: string, directory: string) {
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
  assert.equal(initial.epoch, 0n)
  const pinned = await manager.resolveEns('carol.eth')
  assert.equal(pinned.address, carol.address)
  const friends = [
    { kind: 0 as const, weight: 50, address: alice.address, label: 'Alice' },
    { kind: 0 as const, weight: 50, address: bob.address, label: 'Bob' },
    { kind: 0 as const, weight: 50, address: pinned.address, label: 'carol.eth' },
  ]
  // Public test passphrases used only on this disposable chain.
  const password = 'correct horse battery staple'
  const successorPassword = 'next chapter of this public demo'
  const enrollment = { ...context, epoch: initial.epoch + 1n, manifestDigest }
  const first = await createKit(password, enrollment, friends, 100)
  await saveBackup(directory, first)
  await manager.waitForSuccess(await manager.install(context, first.policy))
  const pending = await manager.readState(account)
  assert(pending.pendingPolicy && !pending.active)
  await manager.advanceLocalTime(context, pending.pendingPolicy.activateAfter - pending.blockTimestamp)
  await relayer.waitForSuccess(await relayer.activatePolicy(context, pending.pendingPolicy))
  const active = await requester.readState(account)
  assert.deepEqual(active.active, first.policy)
  assert.equal(active.epoch, enrollment.epoch)
  assert.equal(active.nonce, 0n)
  const saved = await readBackup(directory, active.epoch)
  const restored = await restoreKit(password, saved.receipt, saved.envelope, active.active, enrollment)
  assert.equal(restored.threshold, 100)
  assert.deepEqual(restored.guardians.map(g => g.weight), [50, 50, 50])
  console.log('Policy installed and activated. Restored kit matches the active commitment.')

  const nextEnrollment = { ...enrollment, epoch: active.epoch + 1n }
  const successor = await createSuccessorKit(successorPassword, nextEnrollment, restored)
  // Reopen the actual exported bytes before inviting either signer.
  await saveBackup(directory, successor)
  const prospective = await readBackup(directory, nextEnrollment.epoch)
  await restoreKit(successorPassword, prospective.receipt, prospective.envelope, successor.policy, nextEnrollment)
  const request: Recovery = {
    account, epoch: active.epoch, nonce: active.nonce, newOwner: newOwner.address,
    nextCommitment: successor.policy.commitment, nextSalt: successor.policy.salt,
    validUntil: active.blockTimestamp + 3600,
  }
  await requester.confirmNewOwner(context, request)
  const digest = recoveryDigest(chainId, module, request)
  const signed: Approval[] = []
  for (const friend of [alice, carol]) {
    const enrolled = restored.guardians.find(g => g.address === friend.address)
    assert(enrolled)
    if (friend === carol) assert.equal(enrolled.label, 'carol.eth')
    const invitation = decodeRequestFragment(encodeRequestFragment({
      v: 2, chainId, module, request, signer: enrolled.address, kind: enrolled.kind,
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
  assert.equal(final.epoch, 2n)
  assert.equal(final.nonce, 0n)
  assert.equal(final.pendingPolicy, null)
  assert.equal(final.queued, null)
  assert.deepEqual(final.active, successor.policy)
  const replacement = await readBackup(directory, final.epoch)
  await restoreKit(successorPassword, replacement.receipt, replacement.envelope, final.active,
    { ...context, epoch: final.epoch, manifestDigest })
  console.log(`PASS. Anvil #4 controls the host. Successor kit restored at epoch ${final.epoch}, nonce ${final.nonce}.`)
}
