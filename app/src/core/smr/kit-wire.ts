// Portable SMR1 file. The scope and commitment come from the active or proposed policy.
import { chacha20poly1305 } from '@noble/ciphers/chacha'
import { bytesToHex, concatBytes, hexToBytes, zeroHash, type Hex } from 'viem'
import { exactFields, hexBytes, nonzeroAddress, parseUniqueFields } from '../validation'
import { buildTree, type Guardian } from './model'

export const MAGIC = Uint8Array.of(0x53, 0x4d, 0x52, 0x31)
const SLOT_BYTES = 56
const HINT_LENGTH_AT = 4 + 64 * SLOT_BYTES
const PREFIX = HINT_LENGTH_AT + 4
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function scalarText(text: unknown): text is string {
  return typeof text === 'string' && !/[\uD800-\uDFFF]/u.test(text)
}

function validHints(value: unknown, guardians: readonly Guardian[]): Record<string, string> {
  const obj = exactFields(value, guardians.map(g => String(g.slot)))
  const entries: [string, string][] = []
  for (const [slot, hint] of Object.entries(obj)) {
    if (!scalarText(hint)) throw new Error('A contact hint is invalid. Use an original backup.')
    entries.push([slot, hint])
  }
  return Object.fromEntries(entries)
}

export function encodePlaintext(guardians: readonly Guardian[], threshold: number, hints: Record<string, string>, padBytes?: number) {
  buildTree(guardians, threshold) // Validate all enrollment constraints before saving a file.
  const entries = Object.entries(validHints(hints, guardians))
  // Whitespace is valid JSON and matches the reference export. Length counts UTF-8 bytes.
  const contacts = entries.length
    ? encoder.encode('{' + entries.map(([k, v]) => JSON.stringify(k) + ': ' + JSON.stringify(v)).join(', ') + '}')
    : new Uint8Array()
  try {
    const size = PREFIX + contacts.length
    const padding = padBytes ?? ((4096 - size % 4096) % 4096)
    if (!Number.isSafeInteger(padding) || padding < 0 || contacts.length > 0xffffffff) {
      throw new Error('This contact directory is too large to save.')
    }
    const plain = new Uint8Array(size + padding)
    const view = new DataView(plain.buffer)
    view.setUint32(0, threshold)
    for (const guardian of guardians) {
      const i = 4 + guardian.slot * SLOT_BYTES
      plain[i] = 1
      plain[i + 1] = guardian.kind
      plain.set(hexToBytes(guardian.address), i + 2)
      view.setUint16(i + 22, guardian.weight)
      plain.set(hexToBytes(guardian.blind), i + 24)
    }
    view.setUint32(HINT_LENGTH_AT, contacts.length)
    plain.set(contacts, PREFIX)
    return plain
  } finally {
    contacts.fill(0)
  }
}

export function decodePlaintext(plain: Uint8Array) {
  if (plain.length < PREFIX) throw new Error('This kit is incomplete. Try another backup.')
  const view = new DataView(plain.buffer, plain.byteOffset, plain.byteLength)
  const threshold = view.getUint32(0)
  const guardians: Guardian[] = []
  for (let slot = 0; slot < 64; slot++) {
    const i = 4 + slot * SLOT_BYTES
    const record = plain.subarray(i, i + SLOT_BYTES)
    if (record.every(byte => byte === 0)) continue
    const kind = record[1]
    if (record[0] !== 1 || (kind !== 0 && kind !== 1)) throw new Error('Invalid guardian record. Try another backup.')
    guardians.push({
      slot, kind, address: nonzeroAddress(bytesToHex(record.subarray(2, 22)), 'Friend address'),
      weight: view.getUint16(i + 22), blind: bytesToHex(record.subarray(24)),
    })
  }
  const end = PREFIX + view.getUint32(HINT_LENGTH_AT)
  if (end > plain.length || plain.subarray(end).some(x => x !== 0)) throw new Error('Invalid contact directory or padding. Try another backup.')
  const hints = end === PREFIX ? {} : validHints(parseUniqueFields(decoder.decode(plain.subarray(PREFIX, end))), guardians)
  if (end !== PREFIX && !Object.keys(hints).length) throw new Error('An empty contact directory must have zero length.')
  const { root } = buildTree(guardians, threshold)
  return { guardians, threshold, hints, root }
}

function associatedData(scope: Hex, commitment: Hex) {
  if (hexBytes(commitment, 'Policy commitment', 32) === zeroHash) throw new Error('This account has no active policy.')
  return concatBytes([MAGIC, hexToBytes(hexBytes(scope, 'Policy scope', 32)), hexToBytes(commitment)])
}

export function validateEnvelope(file: Uint8Array) {
  if (file.length < 4 + 12 + PREFIX + 16 || !MAGIC.every((x, i) => file[i] === x)) {
    throw new Error('This file is not a complete SMR1 kit. Choose the encrypted backup.')
  }
}

/** Low-level RFC 8439 encoding. The enrollment path seals exactly once under a fresh policy key. */
export function sealEnvelope(plain: Uint8Array, backup: Uint8Array, scope: Hex, commitment: Hex, nonce: Uint8Array) {
  const sealed = chacha20poly1305(backup, nonce, associatedData(scope, commitment)).encrypt(plain)
  return concatBytes([MAGIC, nonce, sealed])
}

export function openEnvelope(file: Uint8Array, backup: Uint8Array, scope: Hex, commitment: Hex) {
  validateEnvelope(file)
  try {
    return chacha20poly1305(backup, file.subarray(4, 16), associatedData(scope, commitment)).decrypt(file.subarray(16))
  } catch {
    throw new Error('The kit could not be unlocked. Check the password and choose the matching backup.')
  }
}
