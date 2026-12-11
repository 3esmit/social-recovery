import { concatHex, keccak256, numberToHex, stringToHex, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { merkleRoot, multiProof, verifyMultiProof } from './merkle'

const a = keccak256(stringToHex('A'))
const b = keccak256(stringToHex('B'))
const c = keccak256(stringToHex('C'))
const d = keccak256(stringToHex('D'))
const e = keccak256(stringToHex('E'))

function parent(left: Hex, right: Hex): Hex {
  return keccak256(concatHex([left, right]))
}

describe('ERC-2429 ordered multiproofs', () => {
  it('numbers disclosed leaves first and permits a different topological order', () => {
    const root = parent(parent(a, b), parent(c, d))
    const proof = multiProof([a, b, c, d], [true, false, true, false])
    expect(proof).toEqual({ proofs: [b, d], indexes: [0n, 2n, 1n, 3n, 4n, 5n] })
    expect(verifyMultiProof(root, [a, c], proof.proofs, proof.indexes)).toBe(true)
    expect(verifyMultiProof(root, [a, c], [b, d], [1n, 3n, 0n, 2n, 5n, 4n])).toBe(true)
  })

  it('promotes an unpaired node unchanged across multiple levels', () => {
    const left = parent(parent(a, b), parent(c, d))
    const root = parent(left, e)
    expect(merkleRoot([a, b, c, d, e])).toBe(root)
    const proof = multiProof([a, b, c, d, e], [false, false, false, false, true])
    expect(proof).toEqual({ proofs: [left], indexes: [1n, 0n] })
    expect(verifyMultiProof(root, [e], [left], [0n, 1n])).toBe(false)
    expect(verifyMultiProof(a, [e], [left], proof.indexes)).toBe(false)
  })

  it('rejects empty trees, missing participants and mismatched selections', () => {
    expect(() => merkleRoot([])).toThrow()
    expect(() => multiProof([a], [false])).toThrow()
    expect(() => multiProof([a, b], [true])).toThrow()
    expect(verifyMultiProof(a, [], [a], [])).toBe(false)
  })

  it('matches single-leaf and computed roots by their bytes', () => {
    const uppercase = (hash: Hex): Hex => `0x${hash.slice(2).toUpperCase()}`
    expect(multiProof([a], [true])).toEqual({ proofs: [], indexes: [] })
    expect(verifyMultiProof(uppercase(a), [a], [], [])).toBe(true)
    expect(verifyMultiProof(uppercase(parent(a, b)), [a], [b], [0n, 1n])).toBe(true)
  })

  it('requires exactly the necessary pairs and already-available indices', () => {
    const root = parent(a, b)
    for (const indexes of [[], [0n], [0n, 1n, 2n], [0n, 2n], [-1n, 1n], [1n << 255n, 1n]]) {
      expect(verifyMultiProof(root, [a], [b], indexes)).toBe(false)
    }
  })

  it('consumes each index at most once even when hashes match', () => {
    const siblingRoot = parent(a, a)
    expect(verifyMultiProof(siblingRoot, [a, a], [], [0n, 1n])).toBe(true)
    expect(verifyMultiProof(siblingRoot, [a, a], [], [0n, 0n])).toBe(false)

    const root = parent(parent(a, b), parent(a, d))
    expect(verifyMultiProof(root, [a, b, a, d], [], [0n, 1n, 0n, 3n, 4n, 5n])).toBe(false)
  })

  it('bounds submitted leaves plus proof nodes, independently of the full tree size', () => {
    const leaves = Array.from({ length: 256 }, (_, i) => numberToHex(i, { size: 32 }))
    const root = merkleRoot(leaves)
    const proof = multiProof(leaves, leaves.map(() => true))
    expect(proof.indexes).toHaveLength(510)
    expect(verifyMultiProof(root, leaves, [], proof.indexes)).toBe(true)

    const larger = [...leaves, e]
    const largerRoot = parent(root, e)
    const compact = multiProof(larger, larger.map((_, i) => i === 256))
    expect(compact).toEqual({ proofs: [root], indexes: [1n, 0n] })
    expect(verifyMultiProof(largerRoot, [e], compact.proofs, compact.indexes)).toBe(true)
    expect(() => multiProof(larger, larger.map((_, i) => i < 256))).toThrow()
    const shifted = proof.indexes.map(index => index >= 256n ? index + 1n : index)
    expect(verifyMultiProof(largerRoot, leaves, [e], [...shifted, 511n, 256n])).toBe(false)
  })
})
