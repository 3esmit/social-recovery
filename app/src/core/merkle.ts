import { concatHex, keccak256, type Hex } from 'viem'
import { isBytes32 } from './encoding'

const MAX_INPUTS = 256

function parent(left: Hex, right: Hex): Hex {
  return keccak256(concatHex([left, right]))
}

function validateLeaves(leaves: readonly Hex[]): void {
  if (leaves.length === 0) throw new Error('Expected a nonempty Merkle tree.')
  for (const leaf of leaves) {
    if (!isBytes32(leaf)) throw new Error('Expected 32-byte tree leaves.')
  }
}

// Pairing neighbors and promoting an odd last node leaves the largest power of two
// strictly below the range width on the left. This also defines the proof traversal.
function split(start: number, end: number): number {
  let width = 1
  while (2 * width < end - start) width *= 2
  return start + width
}

/** Can any quorum fit in a proof, counting both disclosed leaves and opaque siblings? */
export function canProveThreshold(weights: readonly bigint[], threshold: bigint): boolean {
  if (threshold <= 0n || weights.some(w => w < 0n)) throw new Error('Invalid guardian weights or threshold.')
  if (weights.reduce((total, weight) => total + weight, 0n) < threshold) return false
  if (weights.length <= MAX_INPUTS) return true // Disclosing the whole tree fits.

  // best[c] is the greatest weight represented by exactly c inputs covering this subtree.
  // At cost one, a leaf can be disclosed; an unopened internal node contributes zero.
  function frontier(start: number, end: number): bigint[] {
    if (end - start === 1) return [0n, weights[start] < threshold ? weights[start] : threshold]
    const middle = split(start, end)
    const left = frontier(start, middle)
    const right = frontier(middle, end)
    const best = Array<bigint>(Math.min(MAX_INPUTS, end - start) + 1).fill(0n)
    for (let l = 1; l < left.length; l++) {
      for (let r = 1; r < right.length && l + r <= MAX_INPUTS; r++) {
        const weight = left[l] + right[r]
        if (weight > best[l + r]) best[l + r] = weight < threshold ? weight : threshold
      }
    }
    return best
  }
  return frontier(0, weights.length).includes(threshold)
}

function subtreeRoot(leaves: readonly Hex[], start: number, end: number): Hex {
  if (end - start === 1) return leaves[start]
  const middle = split(start, end)
  return parent(subtreeRoot(leaves, start, middle), subtreeRoot(leaves, middle, end))
}

export function merkleRoot(leaves: readonly Hex[]): Hex {
  validateLeaves(leaves)
  return subtreeRoot(leaves, 0, leaves.length)
}

type ProofNode = number | { left: ProofNode; right: ProofNode }

/** Disclose selected leaves in original order. Indexes name disclosed leaves, proofs, then hashed pairs. */
export function multiProof(leaves: readonly Hex[], selected: readonly boolean[]): { proofs: Hex[]; indexes: bigint[] } {
  validateLeaves(leaves)
  if (selected.length !== leaves.length) throw new Error('Expected one selection per leaf.')
  const prefix = [0]
  for (const include of selected) {
    if (typeof include !== 'boolean') throw new Error('Expected a boolean leaf selection.')
    prefix.push(prefix[prefix.length - 1] + Number(include))
  }
  const disclosed = prefix[leaves.length]
  if (disclosed === 0 || disclosed > MAX_INPUTS) throw new Error('Disclose between 1 and 256 leaves.')
  const proofs: Hex[] = []
  function collect(start: number, end: number): ProofNode {
    if (prefix[start] === prefix[end]) {
      const index = disclosed + proofs.length
      if (index >= MAX_INPUTS) throw new Error('Proof exceeds 256 inputs.')
      proofs.push(subtreeRoot(leaves, start, end))
      return index
    }
    if (end - start === 1) return prefix[start]
    const middle = split(start, end)
    return { left: collect(start, middle), right: collect(middle, end) }
  }

  const tree = collect(0, leaves.length)
  const inputs = disclosed + proofs.length
  const indexes: bigint[] = []
  function emit(node: ProofNode): number {
    if (typeof node === 'number') return node
    const left = emit(node.left)
    const right = emit(node.right)
    const index = inputs + indexes.length / 2
    indexes.push(BigInt(left), BigInt(right))
    return index
  }
  emit(tree)
  return { proofs, indexes }
}

export function verifyMultiProof(
  root: Hex, leaves: readonly Hex[], proofs: readonly Hex[], indexes: readonly bigint[],
): boolean {
  const inputs = leaves.length + proofs.length
  if (!leaves.length || inputs > MAX_INPUTS || indexes.length !== 2 * (inputs - 1)) return false
  const values = [...leaves, ...proofs]
  if (!isBytes32(root) || !values.every(isBytes32)) return false
  const consumed = new Set<number>()
  for (let i = 0; i < indexes.length; i += 2) {
    const a = indexes[i]
    const b = indexes[i + 1]
    if (typeof a !== 'bigint' || a < 0n || a >= values.length ||
        typeof b !== 'bigint' || b < 0n || b >= values.length) return false
    const left = Number(a)
    const right = Number(b)
    if (left === right || consumed.has(left) || consumed.has(right)) return false
    consumed.add(left)
    consumed.add(right)
    values.push(parent(values[left], values[right]))
  }
  return values[values.length - 1].toLowerCase() === root.toLowerCase()
}
