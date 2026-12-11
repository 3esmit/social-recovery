import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicClient, createWalletClient, getAddress, http, zeroHash, type Address } from 'viem'
import { foundry } from 'viem/chains'
import { createErc2429Backend } from '../src/backends/erc2429'
import { executeHash, partialReveal, publicHash, treeLeaf } from '../src/core/encoding'
import { derivePrivateHash, newKdf } from '../src/core/kdf'
import { decryptKit, encryptKit, type KitGuardian } from '../src/core/kit'
import { merkleRoot } from '../src/core/merkle'
import { POINT } from '../src/core/weights'
import { checkActive, guardianId, proofFor, requestFor, unlockContext } from '../src/owner/recover/recovery'
import { demoAccounts } from '../src/wallet/anvil-accounts'

export async function runRecovery() {
  const manifest = JSON.parse(await readFile(new URL('../public/deployments/31337.json', import.meta.url), 'utf8'))
  const transport = http('http://127.0.0.1:8545', { retryCount: 0, fetchOptions: { redirect: 'error' } })
  const client = createPublicClient({ chain: foundry, transport, cacheTime: 0, pollingInterval: 100 })
  assert.equal(manifest.chainId, foundry.id, 'Use the manifest written by DeployDemo for chain 31337.')
  assert.equal(await client.getChainId(), foundry.id, 'Start local Anvil on chain 31337.')
  const context = { chainId: foundry.id, account: getAddress(manifest.account), recoveryContract: getAddress(manifest.recoveryContract) }
  function backendFor(address: Address) {
    const walletClient = createWalletClient({ account: address, chain: foundry, transport })
    return createErc2429Backend({ publicClient: client, deployment: context, walletClient })
  }
  const [owner, alice, bob, carol, newOwner] = demoAccounts
  const setup = backendFor(owner.address)
  const direct = backendFor(alice.address)
  const requester = backendFor(newOwner.address)
  const initial = await setup.readState(context.account)
  assert.equal(await setup.readOwner(context.account), owner.address, 'Restart the demo. A fresh account must belong to Anvil #0.')
  assert(initial.nonce === 0n && !initial.active && !initial.pending, 'Restart the demo with a fresh, unprotected account.')
  const ens = await setup.resolveEns('carol.eth')
  assert.equal(ens.address, carol.address, 'DeployDemo must register carol.eth to Anvil #3.')

  const weight = String(50n * POINT)
  const guardians: KitGuardian[] = [
    { kind: 'address', label: 'Alice', address: alice.address, weight },
    { kind: 'address', label: 'Bob', address: bob.address, weight },
    { kind: 'ens', label: 'Carol', ensName: 'carol.eth', ensNode: ens.node, weight },
  ]
  const root = merkleRoot(guardians.map(g => treeLeaf(guardianId(g), BigInt(g.weight))))
  const password = 'correct horse battery staple' // Public local test fixture.
  const kdf = newKdf()
  const secret = await derivePrivateHash(password, kdf)
  const reveal = partialReveal(executeHash(secret, context.recoveryContract, initial.nonce))
  const backup = await encryptKit({
    v: 1, ...context, guardians, merkleRoot: root, partialReveal: reveal, kdf,
    createdAt: new Date().toISOString(), setupNonce: String(initial.nonce),
  }, password)
  await setup.waitForSuccess(await setup.setup(context, publicHash(reveal, root), 0n))

  const kit = await decryptKit(backup, password)
  assert(kit.partialReveal)
  const open = unlockContext(kit, kit.partialReveal)
  await checkActive(requester, open)
  const request = requestFor(open, newOwner.address)
  console.log('Setup confirmed. Encrypted kit reopened and matched active protection.')

  const aliceId = { signer: alice.address, ensNode: zeroHash }
  await direct.waitForSuccess(await direct.approve(request, aliceId))
  assert(await requester.isApproved(request, aliceId))
  const carolId = { signer: carol.address, ensNode: ens.node }
  const { approveHash, signingHash } = await requester.signingPayload(request, carolId)
  const signature = await carol.sign({ hash: signingHash })
  const response = { ...context, ...carolId, approveHash, signature }
  await requester.verifyPreSigned(request, response)
  await requester.waitForSuccess(await requester.approvePreSigned(request, response))
  assert(await requester.isApproved(request, carolId))
  console.log('Approvals confirmed. Anvil #1 approved directly and #4 relayed the carol.eth signature from #3.')

  const proof = proofFor(kit, [true, false, true])
  const opening = executeHash(await derivePrivateHash(password, kit.kdf), kit.recoveryContract, BigInt(kit.setupNonce))
  await requester.waitForSuccess(await requester.execute(context, {
    executeHash: opening, calldata: request.calldata, merkleRoot: kit.merkleRoot, ...proof,
  }))
  assert.equal(await requester.readOwner(context.account), newOwner.address)
  const final = await requester.readState(context.account)
  assert.equal(final.nonce, initial.nonce + 1n)
  assert.equal(final.active, null)
  assert.equal(final.pending, null)
  assert.equal(await requester.isApproved(request, aliceId), false)
  assert.equal(await requester.isApproved(request, carolId), false)
  console.log(`PASS. Owner is Anvil #4 (${newOwner.address}), nonce is ${final.nonce}, and both approvals were consumed.`)
}
