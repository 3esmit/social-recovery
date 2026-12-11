import { encodeFunctionData, getAddress, recoverAddress, zeroHash } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { expect, it } from 'vitest'
import fixture from '../../../test/vectors/erc2429-ui.json'
import { recoveryCallsAbi } from './calldata'
import {
  approveHash, ensNamehash, executeHash, leafHash, partialReveal,
  privateHash, publicHash, signingHash, treeLeaf,
} from './encoding'
import { merkleRoot, multiProof, verifyMultiProof } from './merkle'
import { hexBytes } from './validation'

it('reproduces the Foundry fixture from the secret through the guardian signature and indexed proof', async () => {
  const account = getAddress(fixture.account)
  const recovery = getAddress(fixture.recoveryContract)
  const calldata = encodeFunctionData({
    abi: recoveryCallsAbi, functionName: 'recover', args: [getAddress(fixture.newOwner)],
  })
  const secretHash = privateHash(hexBytes(fixture.userSecretData, 'test secret'))
  const opening = executeHash(secretHash, recovery, BigInt(fixture.setupNonce))
  const reveal = partialReveal(opening)
  expect(calldata).toBe(fixture.calldata)
  expect(secretHash).toBe(fixture.privateHash)
  expect(opening).toBe(fixture.executeHash)
  expect(reveal).toBe(fixture.partialReveal)

  const rows = fixture.guardians.map((guardian) => {
    expect(guardian.kind).toBe(guardian.ensName ? 'ens' : 'address')
    const node = guardian.ensName ? ensNamehash(guardian.ensName) : zeroHash
    const id = leafHash(guardian.ensName ? node : getAddress(guardian.address))
    const leaf = treeLeaf(id, BigInt(guardian.weight))
    const approval = approveHash(id, reveal, account, calldata)
    const digest = signingHash(recovery, BigInt(fixture.chainId), approval, node)
    expect(node).toBe(guardian.ensNode)
    expect(id).toBe(guardian.leafHash)
    expect(leaf).toBe(guardian.treeLeaf)
    expect(approval).toBe(guardian.approveHash)
    expect(digest).toBe(guardian.signingHash)
    return { leaf, digest, address: getAddress(guardian.address) }
  })

  const leaves = rows.map((row) => row.leaf)
  const root = merkleRoot(leaves)
  expect(root).toBe(fixture.merkleRoot)
  expect(publicHash(reveal, root)).toBe(fixture.publicHash)
  const { selected, proofs, indexes } = fixture.multiproof
  const proof = multiProof(leaves, selected)
  expect(proof.proofs).toEqual(proofs)
  expect(proof.indexes).toEqual(indexes.map(BigInt))
  expect(verifyMultiProof(root, leaves.filter((_, i) => selected[i]), proof.proofs, proof.indexes)).toBe(true)

  // Public Anvil account #3. Sign the version-0 digest directly.
  const signer = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 3 })
  const signed = rows[fixture.signature.guardianIndex]
  expect(signer.address).toBe(signed.address)
  const signature = await signer.sign({ hash: signed.digest })
  expect(signature).toBe(fixture.signature.bytes)
  expect(await recoverAddress({ hash: signed.digest, signature })).toBe(signed.address)
})
