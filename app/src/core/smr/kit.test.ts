import { bytesToHex, getAddress, hexToBytes, sha256, stringToBytes } from 'viem'
import { describe, expect, it } from 'vitest'
import fixture from '../../../../test/vectors/smr-ui.json'
import { hexBytes } from '../validation'
import {
  createSuccessorKit, decodePlaintext, deriveMaster, encodePlaintext, parseKit, parseLocator,
  restoreKit, sealEnvelope, serializeKit, serializeLocator, type KitContext, type KitLocator,
} from './kit'
import { backupKey, witnessKey, type Guardian } from './model'

const hex = (value: string) => hexBytes(value, 'fixture field')
const active = { commitment: hex(fixture.commitment), salt: hex(fixture.salt) }
const context: KitContext = {
  chainId: fixture.chainId,
  module: getAddress(fixture.module),
  account: getAddress(fixture.account),
  epoch: BigInt(fixture.epoch),
  manifestDigest: sha256(stringToBytes('public test deployment manifest')),
}
const locator: KitLocator = { ...context, ...active, v: 2, kitDigest: hex(fixture.kit.envelopeSha256) }
const envelope = hexToBytes(hex(fixture.kit.envelope))
const guardians: Guardian[] = fixture.guardians.map(g => ({
  slot: g.slot, kind: g.kind === 0 ? 0 : 1, address: getAddress(g.address), weight: g.weight, blind: hex(g.blind),
}))

describe('EIP recovery kit', () => {
  it.each([
    { ...fixture, salt: fixture.salt },
    { ...fixture.nextPolicy, salt: fixture.request.nextSalt },
  ])('derives the published master, witness key and backup key for $scope', async policy => {
    const master = await deriveMaster(policy.password, hex(policy.salt))
    expect(bytesToHex(master)).toBe(policy.master)
    expect(witnessKey(master)).toBe(policy.key)
    expect(bytesToHex(backupKey(master, hex(policy.scope)))).toBe(policy.backupKey)
    master.fill(0)
  })

  it('preserves spaces and NFC-normalizes combining characters before Argon2id', async () => {
    expect(bytesToHex(stringToBytes(fixture.password.normalize('NFC')))).toBe(fixture.passwordNfcUtf8)
    const master = await deriveMaster(fixture.password.normalize('NFC'), active.salt)
    expect(bytesToHex(master)).toBe(fixture.master)
    master.fill(0)
  })

  it.each(['', '\ud800', 'wrong\udc00'])('rejects empty or ill-formed password text', async password => {
    await expect(deriveMaster(password, active.salt)).rejects.toThrow()
  })

  it('rejects KDF overrides, legacy versions and malformed kit identifiers before deriving a key', () => {
    const receipt = JSON.parse(serializeLocator(locator))
    const wrapped = { ...receipt, smr1: fixture.kit.envelope }
    for (const fields of [
      { kdf: { memoryKiB: 8, iterations: 1, parallelism: 1 } }, { v: 1 }, { epoch: '07' },
      { chainId: '1' }, { salt: '0x42' }, { commitment: '0x' + '00'.repeat(32) },
    ]) {
      expect(() => parseKit(JSON.stringify({ ...wrapped, ...fields }))).toThrow()
      expect(() => parseLocator(JSON.stringify({ ...receipt, ...fields }))).toThrow()
    }
    expect(() => parseKit(' '.repeat(2_097_153))).toThrow()
  })

  it('serializes and seals the Python SMR1 plaintext byte-for-byte', () => {
    const record = encodePlaintext(guardians, fixture.threshold, fixture.kit.hints, fixture.kit.paddingBytes)
    expect(bytesToHex(record)).toBe(fixture.kit.plaintext)
    expect(sha256(record)).toBe(fixture.kit.plaintextSha256)
    const scope = hex(fixture.scope)
    const backup = hexToBytes(hex(fixture.backupKey))
    const encrypted = sealEnvelope(record, backup, scope, active.commitment, hexToBytes(hex(fixture.kit.nonce)))
    expect(bytesToHex(encrypted)).toBe(fixture.kit.envelope)
    expect(bytesToHex(encrypted.slice(-16))).toBe(fixture.kit.tag)
    expect(sha256(encrypted)).toBe(fixture.kit.envelopeSha256)
  })

  it('restores the raw SMR1 file with its independent public locator and active chain policy', async () => {
    const receipt = parseLocator(serializeLocator(locator))
    const restored = await restoreKit(fixture.password, receipt, envelope, active, context)
    expect(restored).toMatchObject({ key: fixture.key, root: fixture.root, scope: fixture.scope, threshold: fixture.threshold })
    for (const guardian of guardians) {
      expect(restored.guardians.find(g => g.slot === guardian.slot)).toMatchObject(guardian)
    }
    expect(restored.guardians.find(g => g.slot === 17)?.label).toBe('work contact')
    const receiptText = serializeLocator(receipt)
    for (const secret of [fixture.password, fixture.master, fixture.backupKey, 'work contact', guardians[0].address]) {
      expect(receiptText).not.toContain(secret)
    }
  })

  it('accepts only the v2 receipt format and refuses user-controlled KDF parameters', () => {
    const json = JSON.parse(serializeLocator(locator))
    for (const changes of [
      { v: 1 }, { epoch: Number(context.epoch) }, { epoch: '0007' }, { epoch: (2n ** 64n).toString() },
      { salt: '0x00' }, { salt: '0x' + '00'.repeat(16) }, { chainId: '1' }, { kdf: { memoryKiB: 8 } },
    ]) {
      expect(() => parseLocator(JSON.stringify({ ...json, ...changes }))).toThrow()
    }
    const text = serializeKit({ locator, envelope })
    expect(() => parseKit(text.replace('"v":2', '"v":1,"v":2'))).toThrow()
    expect(() => parseKit(text.replace(locator.kitDigest, fixture.master))).toThrow()
  })

  it('rejects a stale policy or mismatched deployment before returning any roster', async () => {
    for (const expected of [
      { ...context, chainId: context.chainId + 1 },
      { ...context, module: context.account },
      { ...context, account: context.module },
      { ...context, epoch: context.epoch + 1n },
      { ...context, manifestDigest: sha256(stringToBytes('different pinned manifest')) },
    ]) {
      await expect(restoreKit(fixture.password, locator, envelope, active, expected)).rejects.toThrow()
    }
    const wrongCommitment = { ...active, commitment: hex(fixture.request.nextCommitment) }
    await expect(restoreKit(fixture.password, locator, envelope, wrongCommitment, context)).rejects.toThrow()
    const wrongSalt = { ...active, salt: hex(fixture.request.nextSalt) }
    await expect(restoreKit(fixture.password, locator, envelope, wrongSalt, context)).rejects.toThrow()
  })

  it('authenticates the full ciphertext, even if its public receipt is replaced', async () => {
    const changed = envelope.slice()
    changed[changed.length - 1] ^= 1
    await expect(restoreKit(fixture.password, { ...locator, kitDigest: sha256(changed) }, changed, active, context))
      .rejects.toThrow()
    await expect(restoreKit('incorrect password', locator, envelope, active, context)).rejects.toThrow()
  })

  it('rebuilds the policy commitment even when the altered threshold has a valid AEAD tag', async () => {
    const plaintext = encodePlaintext(guardians, fixture.threshold - 1, {}, 0)
    const nonce = Uint8Array.from({ length: 12 }, () => 0xf0)
    const altered = sealEnvelope(plaintext, hexToBytes(hex(fixture.backupKey)), hex(fixture.scope), active.commitment, nonce)
    await expect(restoreKit(fixture.password, { ...locator, kitDigest: sha256(altered) }, altered, active, context))
      .rejects.toThrow()
  })

  it('creates a freshly blinded successor and restores it from portable files at the next epoch', async () => {
    const original = await restoreKit(fixture.password, locator, envelope, active, context)
    const nextContext = { ...context, epoch: context.epoch + 1n }
    for (const wrong of [context, { ...nextContext, account: context.module }]) {
      await expect(async () => createSuccessorKit(fixture.nextPolicy.password, wrong, original)).rejects.toThrow()
    }
    const next = await createSuccessorKit(fixture.nextPolicy.password, nextContext, original)
    expect(next.policy.salt).not.toBe(active.salt)
    expect(next.policy.commitment).not.toBe(active.commitment)
    const saved = parseKit(serializeKit(next))
    const restored = await restoreKit(fixture.nextPolicy.password, saved.locator, saved.envelope, next.policy, nextContext)
    expect(restored.threshold).toBe(original.threshold)
    expect(restored.guardians).toHaveLength(original.guardians.length)
    for (const g of original.guardians) {
      const fresh = restored.guardians.find(candidate => candidate.address === g.address)
      expect(fresh).toBeDefined()
      expect(fresh?.kind).toBe(g.kind)
      expect(fresh?.weight).toBe(g.weight)
      expect(fresh?.label).toBe(g.label)
      expect(fresh?.blind).not.toBe(g.blind)
    }
    await expect(restoreKit(fixture.nextPolicy.password, saved.locator, saved.envelope, active, context)).rejects.toThrow()
  }, 15_000)
})

describe('authenticated SMR1 record validation', () => {
  // U32 threshold + 64 slots of 56 bytes. Hints follow the next 4-byte length.
  const hintLengthOffset = 4 + 64 * 56
  function recordWithHints(hints: string) {
    const prefix = hexToBytes(hex(fixture.kit.plaintext)).subarray(0, hintLengthOffset)
    const value = new TextEncoder().encode(hints)
    const record = new Uint8Array(hintLengthOffset + 4 + value.length)
    record.set(prefix)
    new DataView(record.buffer).setUint32(hintLengthOffset, value.length)
    record.set(value, hintLengthOffset + 4)
    return record
  }

  it.each([
    '{"17":"first","17":"second"}', '{"17":"first","\\u0031\\u0037":"second"}',
    '{"17":"\\ud800"}', '{"17":"\\udfff"}', '{"017":"leading zero"}',
    '{"18":"unoccupied slot"}', '{}', '[]', '{', '{"17":17}',
  ])('rejects invalid plaintext hints %s', hints => {
    expect(() => decodePlaintext(recordWithHints(hints))).toThrow()
  })

  it('rejects nonzero padding, truncated records, and lengths beyond the authenticated bytes', () => {
    const padded = hexToBytes(hex(fixture.kit.plaintext))
    padded[padded.length - 1] = 1
    expect(() => decodePlaintext(padded)).toThrow()
    expect(() => decodePlaintext(padded.slice(0, hintLengthOffset))).toThrow()
    const truncated = recordWithHints('{"17":"contact"}').slice(0, -1)
    expect(() => decodePlaintext(truncated)).toThrow()
  })
})
