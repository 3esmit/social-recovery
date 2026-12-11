import { describe, expect, it, vi } from 'vitest'
import { getAddress, toHex } from 'viem'
import { leafHash, treeLeaf } from './encoding'
import {
  DEFAULT_KDF_PARAMS,
  deriveKitEncryptionKey,
  derivePrivateHash,
  deriveUserSecret,
  newKdf,
  parseKdf,
  testOnlyDeriveUserSecret,
} from './kdf'
import { decryptKit, encryptKit, importKitFile, kitFile, validateKit, type RecoveryKit } from './kit'
import { merkleRoot } from './merkle'

const floor = { memoryKiB: 19 * 1024, iterations: 2, parallelism: 1 }
const password = 'récovery test'
const salt = '0x000102030405060708090a0b0c0d0e0f'
const fixedKdf = { ...newKdf(floor), salt } as const

const kit: RecoveryKit = {
  v: 1,
  chainId: 31337,
  recoveryContract: '0x1111111111111111111111111111111111111111',
  account: '0x2222222222222222222222222222222222222222',
  guardians: [
    {
      kind: 'address',
      label: 'Fictional neighbour',
      address: '0xaABBaaBBAaBbaAbBaabBAaBBaAbBAabBAaBBaAbB',
      weight: '50000000000000000000',
    },
    {
      kind: 'ens',
      label: 'Fictional friend',
      ensNode: '0xe3a6b53d6803112ab111b8dd6a02bc89a802451dec3eaec120740e5ed87bd5cb',
      ensName: 'carol.eth',
      weight: '50000000000000000000',
    },
  ],
  merkleRoot: '0xd259fdeaa98d503345383631cb73235425178fe1d42c15ba3cd676e2e7c71cff',
  kdf: fixedKdf,
  createdAt: '2026-12-11T08:00:00.000Z',
  setupNonce: '9007199254740993',
}

function kitWithWeights(weights: bigint[]): RecoveryKit {
  const guardians = weights.map((weight, i) => ({
    kind: 'address' as const,
    address: getAddress(toHex(i + 1, { size: 20 })),
    label: `Test guardian ${i}`, weight: weight.toString(),
  }))
  const leaves = guardians.map((g, i) => treeLeaf(leafHash(g.address), weights[i]))
  return { ...kit, guardians, merkleRoot: merkleRoot(leaves) }
}

describe('Stage 1 password derivation', () => {
  it('matches the libargon2 v1.3 known answer for the NFC password', async () => {
    // argon2id_hash_raw(t=2, m=19456, p=1, UTF8("récovery test"), 00..0f, outlen=32).
    const expected = '0x731fb6b7afa8f40a1ac8677190b640d92d3cbae6902f533d4b1d79aeaea0f0a3'
    expect(toHex(await deriveUserSecret(password, fixedKdf))).toBe(expected)
    expect(toHex(await deriveUserSecret(password.normalize('NFD'), fixedKdf))).toBe(expected)
    expect(await derivePrivateHash(password, fixedKdf))
      .toBe('0x6c8a2d8bf93befb0eac749ef751445925339335155e8ae9ac60a678549aff029')
  })

  it('defaults to 64 MiB, three iterations and one lane with independent 16-byte salts', () => {
    expect(DEFAULT_KDF_PARAMS).toEqual({ memoryKiB: 65536, iterations: 3, parallelism: 1 })
    const first = newKdf()
    const second = newKdf()
    expect(first).toMatchObject({ ...DEFAULT_KDF_PARAMS, algorithm: 'argon2id', version: 19, outputBytes: 32 })
    expect(first.salt).toMatch(/^0x[0-9a-f]{32}$/)
    expect(second.salt).not.toBe(first.salt)
  })

  it('restricts reduced work factors to the explicit test hook', async () => {
    expect((await testOnlyDeriveUserSecret(password, salt)).length).toBe(32)
    await expect(deriveUserSecret(password, { ...fixedKdf, memoryKiB: 32, iterations: 1 })).rejects.toThrow()
    await expect(deriveUserSecret(password, { ...fixedKdf, memoryKiB: floor.memoryKiB - 1 })).rejects.toThrow()
    await expect(deriveUserSecret(password, { ...fixedKdf, iterations: 1 })).rejects.toThrow()
  })

  it('bounds unauthenticated KDF settings before use and rejects malformed passwords', async () => {
    for (const change of [
      { memoryKiB: 2 ** 32 }, { iterations: Number.MAX_SAFE_INTEGER }, { parallelism: 0 },
      { salt: '0x0102' }, { iterations: 1, testOnly: true },
    ]) {
      expect(() => parseKdf({ ...fixedKdf, ...change })).toThrow()
    }
    await expect(deriveUserSecret('', fixedKdf)).rejects.toThrow()
    await expect(deriveUserSecret('\ud800', fixedKdf)).rejects.toThrow()
  })

  it('derives a distinct nonextractable AES-256 key even with identical test salts', async () => {
    const kitKey = await deriveKitEncryptionKey(password, fixedKdf)
    expect(kitKey.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
    expect(kitKey.extractable).toBe(false)
    const secret = await deriveUserSecret(password, fixedKdf)
    const other = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'AES-GCM', false, ['decrypt'])
    secret.fill(0)
    const iv = new Uint8Array(12)
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, kitKey, new Uint8Array([1]))
    await expect(crypto.subtle.decrypt({ name: 'AES-GCM', iv }, other, ciphertext)).rejects.toThrow()
  })
})

describe('encrypted recovery kit', () => {
  it('restores the full kit from text and a file without exposing private fields', async () => {
    const text = await encryptKit(kit, password, floor)
    for (const value of [password, kit.account, kit.merkleRoot, kit.kdf.salt, 'Fictional friend', 'carol.eth']) {
      expect(text).not.toContain(value)
    }
    const envelope: { kdf: { salt: string }; iv: string } = JSON.parse(text)
    expect(envelope.kdf.salt).not.toBe(kit.kdf.salt)
    expect(envelope.iv).toMatch(/^0x[0-9a-f]{24}$/)
    expect(await decryptKit(text, password.normalize('NFD'))).toEqual(kit)
    const file = kitFile(text)
    expect(await file.text()).toBe(text)
    expect(await importKitFile(file, password)).toEqual(kit)
  })

  it('rejects the wrong password, an edited ciphertext, and a downgraded header', async () => {
    const text = await encryptKit(kit, password, floor)
    await expect(decryptKit(text, 'wrong password')).rejects.toThrow()
    const envelope: { kdf: typeof fixedKdf; ciphertext: string } = JSON.parse(text)
    const { ciphertext } = envelope
    const last = ciphertext.endsWith('0') ? '1' : '0'
    await expect(decryptKit(JSON.stringify({ ...envelope, ciphertext: ciphertext.slice(0, -1) + last }), password))
      .rejects.toThrow()
    await expect(decryptKit(JSON.stringify({ ...envelope, kdf: { ...envelope.kdf, iterations: 1 } }), password))
      .rejects.toThrow()
    await expect(decryptKit(JSON.stringify({ ...envelope, v: 999 }), password)).rejects.toThrow()
  })

  it('rejects a roster that no longer matches its committed Merkle root', async () => {
    await expect(encryptKit({ ...kit, guardians: [...kit.guardians].reverse() }, password, floor)).rejects.toThrow()
  })

  it('rejects a 257-guardian roster whose threshold requires all 257 disclosures', () => {
    // 256 × 0.39 < 100, while 257 × 0.39 > 100.
    const roster = kitWithWeights(Array<bigint>(257).fill(390_000_000_000_000_000n))
    expect(() => validateKit(roster)).toThrow()
  })

  it('counts proof nodes as well as disclosed leaves when assessing reachability', () => {
    // The even slots hold the exact threshold. Each opens against its own odd sibling.
    const weights = Array.from({ length: 512 }, (_, i) => i % 2 === 0 ? 390_625_000_000_000_000n : 0n)
    const roster = kitWithWeights(weights)
    expect(() => validateKit(roster)).toThrow()
  })

  it('accepts large rosters when a sufficiently weighted subtree fits in a proof', () => {
    // The first 128 leaves carry the exact threshold, with just two outside proof nodes.
    const weights = Array.from({ length: 512 }, (_, i) => i < 128 ? 781_250_000_000_000_000n : 0n)
    const roster = kitWithWeights(weights)
    expect(validateKit(roster)).toEqual(roster)
  })

  it('rejects unexpected secret fields and oversized imports before reading file contents', async () => {
    expect(() => validateKit({ ...kit, password })).toThrow()
    const tooLarge = ' '.repeat(2 * 1024 * 1024 + 1)
    const file = new Blob([tooLarge])
    const read = vi.spyOn(file, 'text')
    await expect(importKitFile(file, password)).rejects.toThrow(/size/)
    expect(read).not.toHaveBeenCalled()
    await expect(decryptKit(tooLarge, password)).rejects.toThrow(/oversized/)
  })
})
