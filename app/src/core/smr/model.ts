import {
  bytesToHex, concatBytes, concatHex, hashTypedData, hexToBytes, numberToHex,
  sha256, type Address, type Hex,
} from 'viem'
import { hexBytes, nonzeroAddress, positiveChainId } from '../validation'

export type Context = { chainId: number; module: Address; account: Address }
export type Policy = { commitment: Hex; salt: Hex }
export type Guardian = { slot: number; kind: 0 | 1; address: Address; weight: number; blind: Hex }
export type Approval = { kind: 0 | 1; signer: Address; signature: Hex }
type Signer = Pick<Approval, 'kind' | 'signer'>
export type Recovery = {
  account: Address
  epoch: bigint
  nonce: bigint
  newOwner: Address
  nextCommitment: Hex
  nextSalt: Hex
  validUntil: number
}
export type RecoveryRequest = Recovery

function uint(value: number | bigint, bytes: number): Hex {
  if ((typeof value === 'number' && !Number.isSafeInteger(value)) ||
      (typeof value !== 'bigint' && typeof value !== 'number') ||
      value < 0 || BigInt(value) >= 1n << BigInt(8 * bytes)) {
    throw new Error(`Value must fit in an unsigned ${8 * bytes}-bit integer.`)
  }
  return numberToHex(value, { size: bytes })
}

function word(value: Hex): Hex {
  return hexBytes(value, 'digest', 32)
}

function hash(tag: number, ...fields: Hex[]): Hex {
  return sha256(concatHex([uint(tag, 1), ...fields]))
}

export function policyScope(context: Context, epoch: bigint, salt: Hex): Hex {
  const saltBytes = hexBytes(salt, 'policy salt', 16)
  if (BigInt(saltBytes) === 0n) throw new Error('Use a fresh nonzero policy salt.')
  return hash(0, uint(positiveChainId(context.chainId), 32), nonzeroAddress(context.account, 'account'),
    nonzeroAddress(context.module, 'recovery module'), uint(epoch, 8), saltBytes)
}

function keyHash(tag: number, master: Uint8Array, suffix: Uint8Array): Uint8Array {
  if (master.length !== 32) throw new Error('The password derivation must produce 32 bytes.')
  const input = concatBytes([new Uint8Array([tag]), master, suffix])
  try {
    return sha256(input, 'bytes')
  } finally {
    input.fill(0)
  }
}

export function witnessKey(master: Uint8Array): Hex {
  const key = keyHash(8, master, new Uint8Array())
  try {
    return bytesToHex(key)
  } finally {
    key.fill(0)
  }
}

export function backupKey(master: Uint8Array, scope: Hex): Uint8Array {
  return keyHash(7, master, hexToBytes(word(scope)))
}

function guardianKind(kind: number): Hex {
  if (kind !== 0 && kind !== 1) throw new Error('Choose a signing key or a contract wallet.')
  return uint(kind, 1)
}

export function occupiedLeaf(guardian: Guardian): Hex {
  if (guardian.weight < 1) throw new Error('Each friend needs a positive weight.')
  return hash(1, guardianKind(guardian.kind), nonzeroAddress(guardian.address, 'guardian address'),
    uint(guardian.weight, 2), hexBytes(guardian.blind, 'guardian blind', 32))
}

export const emptyLeaf = hash(2)
export function parentHash(left: Hex, right: Hex): Hex {
  return hash(3, word(left), word(right))
}

function checkSlot(slot: number) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= 64) throw new Error('A guardian slot must be between 0 and 63.')
}

export function buildTree(guardians: readonly Guardian[], threshold: number) {
  if (guardians.length < 1 || guardians.length > 64) throw new Error('Choose between 1 and 64 friends.')
  const addresses = new Set<string>()
  const slots = new Set<number>()
  const leaves = Array<Hex>(64).fill(emptyLeaf)
  for (const guardian of guardians) {
    checkSlot(guardian.slot)
    const leaf = occupiedLeaf(guardian)
    const address = guardian.address.toLowerCase()
    if (addresses.has(address) || slots.has(guardian.slot)) throw new Error('Each friend needs a different address and slot.')
    addresses.add(address)
    slots.add(guardian.slot)
    leaves[guardian.slot] = leaf
  }
  const maxWeight = guardians.map(g => g.weight).sort((a, b) => b - a)
    .slice(0, 16).reduce((a, b) => a + b, 0)
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > maxWeight) {
    throw new Error('Choose a positive threshold that at most 16 friends can reach.')
  }
  const levels = [leaves]
  let level = leaves
  while (level.length > 1) {
    const parents: Hex[] = []
    for (let i = 0; i < level.length; i += 2) parents.push(parentHash(level[i], level[i + 1]))
    levels.push(parents)
    level = parents
  }
  return {
    root: level[0],
    path(slot: number): Hex[] {
      checkSlot(slot)
      return levels.slice(0, 6).map((nodes, depth) => nodes[(slot >> depth) ^ 1])
    },
  }
}

export function commitment(scope: Hex, key: Hex, root: Hex, threshold: number): Hex {
  return hash(4, word(scope), word(key), word(root), uint(threshold, 4))
}

export const recoveryTypes = {
  Recovery: [
    { name: 'account', type: 'address' },
    { name: 'epoch', type: 'uint64' },
    { name: 'nonce', type: 'uint64' },
    { name: 'newOwner', type: 'address' },
    { name: 'nextCommitment', type: 'bytes32' },
    { name: 'nextSalt', type: 'bytes16' },
    { name: 'validUntil', type: 'uint48' },
  ],
} as const

export function typedRecovery(chainId: number, module: Address, request: Recovery) {
  const domain = {
    name: 'Secret Multisig Recovery', version: '1', chainId: positiveChainId(chainId),
    verifyingContract: nonzeroAddress(module, 'recovery module'),
  }
  uint(request.epoch, 8)
  uint(request.nonce, 8)
  uint(request.validUntil, 6)
  // Only these public fields may reach a signing wallet, even when a caller holds richer local state.
  const message: Recovery = {
    account: nonzeroAddress(request.account, 'account'), epoch: request.epoch, nonce: request.nonce,
    newOwner: nonzeroAddress(request.newOwner, 'new owner'),
    nextCommitment: hexBytes(request.nextCommitment, 'successor commitment', 32),
    nextSalt: hexBytes(request.nextSalt, 'successor salt', 16), validUntil: request.validUntil,
  }
  return { domain, types: recoveryTypes, primaryType: 'Recovery', message } as const
}

export function recoveryDigest(chainId: number, module: Address, request: Recovery): Hex {
  return hashTypedData(typedRecovery(chainId, module, request))
}

export function signerHash(ordered: readonly Signer[]): Hex {
  if (ordered.length < 1 || ordered.length > 16) throw new Error('Select between 1 and 16 approvals.')
  const fields = [uint(ordered.length, 1)]
  let previous = 0n
  for (const { signer, kind } of ordered) {
    const address = nonzeroAddress(signer, 'signer')
    const numeric = BigInt(address)
    if (numeric <= previous) throw new Error('Signer addresses must be unique and in ascending order.')
    previous = numeric
    fields.push(guardianKind(kind), address)
  }
  return hash(5, ...fields)
}

export function sortedApprovals(approvals: readonly Approval[]): Approval[] {
  const sorted = [...approvals].sort((a, b) => {
    const left = BigInt(a.signer)
    const right = BigInt(b.signer)
    return left < right ? -1 : left > right ? 1 : 0
  })
  signerHash(sorted)
  return sorted
}

export function requestTag(scope: Hex, key: Hex, root: Hex, digest: Hex, signers: Hex): Hex {
  return hash(6, word(scope), word(key), word(root), word(digest), word(signers))
}

export function publicLimbs(scope: Hex, policyCommitment: Hex, digest: Hex, signers: Hex, tag: Hex): bigint[] {
  return [scope, policyCommitment, digest, signers, tag].flatMap(value => {
    const bytes = word(value)
    return [BigInt(bytes.slice(0, 34)), BigInt('0x' + bytes.slice(34))]
  })
}

type WitnessRow = {
  slot: number; kind: number; address: number[]; weight: number; blind: number[]; siblings: number[][]
}
export type RecoveryWitness = {
  limbs: string[]; key: number[]; root: number[]; threshold: number; count: number; rows: WitnessRow[]
}

function inactiveRow(): WitnessRow {
  const zeros = (n: number): number[] => Array<number>(n).fill(0)
  return { slot: 0, kind: 0, address: zeros(20), weight: 0, blind: zeros(32),
    siblings: Array.from({ length: 6 }, () => zeros(32)) }
}

/** Prepare only in local memory. The zero-knowledge witness contains the policy key and openings. */
export function buildWitness(scope: Hex, key: Hex, guardians: readonly Guardian[], threshold: number,
  digest: Hex, ordered: readonly Signer[]) {
  const signers = signerHash(ordered)
  const tree = buildTree(guardians, threshold)
  const tag = requestTag(scope, key, tree.root, digest, signers)
  const limbs = publicLimbs(scope, commitment(scope, key, tree.root, threshold), digest, signers, tag)
  const bytes = (value: Hex) => Array.from(hexToBytes(value))
  const rows = ordered.map(({ signer, kind }) => {
    const guardian = guardians.find(g => g.address.toLowerCase() === signer.toLowerCase() && g.kind === kind)
    if (!guardian) throw new Error('An approval does not match an enrolled guardian and signing method.')
    return { slot: guardian.slot, kind, address: bytes(signer), weight: guardian.weight,
      blind: bytes(guardian.blind), siblings: tree.path(guardian.slot).map(bytes) }
  })
  if (rows.reduce((weight, row) => weight + row.weight, 0) < threshold) {
    throw new Error('More approvals are needed to reach your recovery threshold.')
  }
  const witness: RecoveryWitness = {
    limbs: limbs.map(String), key: bytes(key), root: bytes(tree.root), threshold, count: rows.length,
    rows: [...rows, ...Array.from({ length: 16 - rows.length }, inactiveRow)],
  }
  return { witness, tag, limbs }
}
