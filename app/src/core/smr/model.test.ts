import {
  bytesToHex, domainSeparator, encodeFunctionData, getAddress, hashStruct, hexToBytes, numberToHex, zeroAddress,
} from 'viem'
import { describe, expect, it } from 'vitest'
import fixture from '../../../../test/vectors/smr-ui.json'
import { smrAbi } from '../../backends/smr/abi'
import { hexBytes } from '../validation'
import {
  backupKey, buildTree, buildWitness, commitment, emptyLeaf, occupiedLeaf, parentHash,
  policyScope, recoveryDigest, signerHash, sortedApprovals, typedRecovery, witnessKey,
  type Approval, type Guardian, type Recovery,
} from './model'

const hex = (value: string) => hexBytes(value, 'test bytes')
function kind(value: number) {
  if (value !== 0 && value !== 1) throw new Error('Invalid fixture kind.')
  return value
}

const context = { chainId: fixture.chainId, account: getAddress(fixture.account), module: getAddress(fixture.module) }
const request: Recovery = {
  ...fixture.request, account: context.account, newOwner: getAddress(fixture.request.newOwner),
  epoch: BigInt(fixture.request.epoch), nonce: BigInt(fixture.request.nonce),
  nextSalt: hex(fixture.request.nextSalt), nextCommitment: hex(fixture.request.nextCommitment),
}
const scope = policyScope(context, request.epoch, hex(fixture.salt))
const digest = recoveryDigest(context.chainId, context.module, request)
const key = hex(fixture.key)
const mapGuardian = (g: typeof fixture.guardians[number]): Guardian => ({
  ...g, address: getAddress(g.address), blind: hex(g.blind), kind: kind(g.kind),
})
const guardians = fixture.guardians.map(mapGuardian)
const approvals: Approval[] = fixture.approvals.map(a => ({
  signer: getAddress(a.signer), kind: kind(a.kind), signature: hex(a.signature),
}))

describe('shared SMR UI vector', () => {
  it('opens both independent policy commitments, including every occupied leaf', () => {
    expect(emptyLeaf).toBe(fixture.emptyLeaf)
    for (const [policy, epoch, salt, expected] of [
      [fixture, request.epoch, hex(fixture.salt), fixture.commitment],
      [fixture.nextPolicy, request.epoch + 1n, request.nextSalt, request.nextCommitment],
    ] as const) {
      const scope = policyScope(context, epoch, salt)
      expect(scope).toBe(policy.scope)
      const master = hexToBytes(hex(policy.master))
      const key = witnessKey(master)
      expect(key).toBe(policy.key)
      expect(bytesToHex(backupKey(master, scope))).toBe(policy.backupKey)
      const guardians = policy.guardians.map(mapGuardian)
      expect(guardians.map(occupiedLeaf)).toEqual(policy.guardians.map(g => g.leaf))
      const { root } = buildTree(guardians, policy.threshold)
      expect(root).toBe(policy.root)
      expect(commitment(scope, key, root, policy.threshold)).toBe(expected)
    }
  })

  it('reconstructs both submitted slots from six leaf-first siblings using ordered children', () => {
    const tree = buildTree(guardians, fixture.threshold)
    fixture.signersInOrder.forEach((slot, i) => {
      const path = tree.path(slot)
      expect(path).toEqual(fixture.pathsLeafFirst[i])
      const leaf = occupiedLeaf(guardians.find(g => g.slot === slot)!)
      expect(path.reduce((node, sibling, depth) =>
        (slot >> depth) & 1 ? parentHash(sibling, node) : parentHash(node, sibling), leaf)).toBe(tree.root)
    })
  })

  it('binds the EIP-712 domain, recovery fields, effective epoch and nonce', () => {
    const { domain, message, primaryType, types } = typedRecovery(context.chainId, context.module, request)
    const withPrivateState = { ...request, key, password: fixture.password, guardians }
    expect(typedRecovery(context.chainId, context.module, withPrivateState).message).toEqual(message)
    expect(domainSeparator({ domain })).toBe(fixture.eip712.domainSeparator)
    expect(hashStruct({ data: message, primaryType, types })).toBe(fixture.eip712.structHash)
    expect(digest).toBe(fixture.eip712.digest)
    const replacement = fixture.replacementWithoutRecovery
    for (const [epoch, expected] of [[replacement.epochBefore, replacement.oldApprovalDigest],
      [replacement.epochAfter, replacement.epochOnlyDigestControl]] as const) {
      expect(recoveryDigest(context.chainId, context.module, { ...request, epoch: BigInt(epoch), nonce: 0n })).toBe(expected)
    }
  })

  it('matches the signer digest, proof tag, ten limbs and witness representation', () => {
    const ordered = sortedApprovals([...approvals].reverse())
    expect(ordered).toEqual(approvals)
    expect(signerHash(ordered)).toBe(fixture.signersHash)
    const { tag, limbs, witness } = buildWitness(scope, key, guardians, fixture.threshold, digest, ordered)
    expect(tag).toBe(fixture.tag)
    expect(limbs.map(String)).toEqual(fixture.publicInputsDecimal)
    expect(witness.limbs).toEqual(fixture.publicInputsDecimal)
    expect(witness.count).toBe(2)
    expect(witness.rows).toHaveLength(16)
    expect(witness.rows.slice(0, 2).map(row => row.slot)).toEqual(fixture.signersInOrder)
    expect(witness.rows.slice(0, 2).map(row => row.siblings.map(s => bytesToHex(new Uint8Array(s))))).toEqual(fixture.pathsLeafFirst)
    for (const row of witness.rows.slice(2)) {
      expect([row.slot, row.kind, row.weight, ...row.address, ...row.blind, ...row.siblings.flat()].every(v => v === 0)).toBe(true)
    }
  })

  it('matches the exact schedule and finalize calldata using the shipped module ABI', () => {
    expect(encodeFunctionData({ abi: smrAbi, functionName: 'schedule',
      args: [request, approvals, hex(fixture.tag), hex(fixture.proof)] })).toBe(fixture.calldata.schedule)
    expect(encodeFunctionData({ abi: smrAbi, functionName: 'finalize', args: [request] })).toBe(fixture.calldata.finalize)
  })
})

describe('enrollment and witness bounds', () => {
  it('rejects thresholds that would need a seventeenth approval', () => {
    const roster = Array.from({ length: 17 }, (_, slot) => ({
      ...guardians[0], slot, weight: 1, address: getAddress(numberToHex(slot + 1, { size: 20 })),
    }))
    expect(buildTree(roster, 16).root).toHaveLength(66)
    expect(() => buildTree(roster, 17)).toThrow(/threshold/)
  })

  it('rejects duplicate slots and addresses including across kinds', () => {
    const friend = guardians[0]
    expect(() => buildTree([friend, { ...friend, slot: 0, kind: 0 }], 1)).toThrow(/different/)
    expect(() => buildTree([friend, { ...guardians[1], slot: friend.slot }], 1)).toThrow(/different/)
    expect(() => buildTree([{ ...friend, slot: 64 }], 1)).toThrow(/slot/)
    expect(() => buildTree([{ ...friend, address: zeroAddress }], 1)).toThrow(/zero/)
  })

  it('rejects wrong lengths, unrepresentable integers and empty salts before ABI encoding', () => {
    expect(() => policyScope(context, 1n, numberToHex(0, { size: 16 }))).toThrow(/salt/)
    expect(() => policyScope(context, 1n, '0x01')).toThrow(/salt/)
    expect(() => typedRecovery(context.chainId, context.module, { ...request, epoch: 1n << 64n })).toThrow(/64-bit/)
    expect(() => typedRecovery(context.chainId, context.module, { ...request, validUntil: 2 ** 48 })).toThrow(/48-bit/)
    expect(() => occupiedLeaf({ ...guardians[0], weight: 65536 })).toThrow(/16-bit/)
    expect(() => occupiedLeaf({ ...guardians[0], blind: '0xab' })).toThrow(/blind/)
  })

  it('requires the exact selected addresses and kinds in order, with enough weight', () => {
    const prepare = (rows: Approval[]) => buildWitness(scope, key, guardians, fixture.threshold, digest, rows)
    expect(() => prepare([])).toThrow(/between/)
    expect(() => prepare([approvals[0]])).toThrow(/More approvals/)
    expect(() => prepare([...approvals].reverse())).toThrow(/ascending/)
    expect(() => prepare([approvals[0], { ...approvals[0], kind: 1 }])).toThrow(/unique/)
    expect(() => prepare([approvals[0], { ...approvals[1], kind: 0 }])).toThrow(/enrolled/)
    expect(() => prepare(Array<Approval>(17).fill(approvals[0]))).toThrow(/16 approvals/)
  })
})
