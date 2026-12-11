// ERC-2429 leaves user_secret_data to the client. This profile is specific to the Stage 1 kit.
import { argon2id } from 'hash-wasm'
import { bytesToHex, hexToBytes, type Hex } from 'viem'
import { privateHash } from './encoding'
import { exactFields, hexBytes } from './validation'

export interface KdfParams {
  memoryKiB: number
  iterations: number
  parallelism: number
}

export interface KdfSettings extends KdfParams {
  algorithm: 'argon2id'
  version: 19
  outputBytes: 32
  salt: Hex
}

export const DEFAULT_KDF_PARAMS: Readonly<KdfParams> = Object.freeze({
  memoryKiB: 64 * 1024, iterations: 3, parallelism: 1,
})

function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Argon2id ${field} must be an integer from ${min} to ${max}`)
  }
  return value
}

// Rebuild fields in a fixed order for the authenticated envelope header.
// Upper limits bound work before authenticating an imported file.
export function parseKdf(value: unknown): KdfSettings {
  const obj = exactFields(value, ['algorithm', 'version', 'outputBytes', 'salt', 'memoryKiB', 'iterations', 'parallelism'])
  if (obj.algorithm !== 'argon2id' || obj.version !== 19 || obj.outputBytes !== 32) {
    throw new Error('Unsupported recovery kit KDF')
  }
  return {
    algorithm: 'argon2id', version: 19, outputBytes: 32,
    salt: hexBytes(obj.salt, 'Argon2id salt', 16),
    memoryKiB: integer(obj.memoryKiB, 19 * 1024, 128 * 1024, 'memory in KiB'),
    iterations: integer(obj.iterations, 2, 6, 'iterations'),
    parallelism: integer(obj.parallelism, 1, 4, 'parallelism'),
  }
}

export function newKdf(params: KdfParams = DEFAULT_KDF_PARAMS): KdfSettings {
  return parseKdf({
    algorithm: 'argon2id', version: 19, outputBytes: 32,
    salt: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
    memoryKiB: params.memoryKiB, iterations: params.iterations, parallelism: params.parallelism,
  })
}

const encoder = new TextEncoder()
const wrappingDomain = encoder.encode('ERC-2429 recovery kit v1\0')

async function derive(password: string, salt: Hex, params: KdfParams, forKit: boolean) {
  // TextEncoder otherwise silently replaces lone surrogates with U+FFFD.
  if (typeof password !== 'string' || !password.length || /[\uD800-\uDFFF]/u.test(password)) {
    throw new Error('Enter a nonempty Unicode password')
  }
  const normalized = encoder.encode(password.normalize('NFC'))
  // Prefix only the wrapping password. The recovery secret is plain Argon2id(NFC(password), salt).
  const input = forKit ? new Uint8Array(wrappingDomain.length + normalized.length) : normalized
  if (forKit) {
    input.set(wrappingDomain)
    input.set(normalized, wrappingDomain.length)
  }
  try {
    return await argon2id({
      password: input, salt: hexToBytes(salt), memorySize: params.memoryKiB,
      iterations: params.iterations, parallelism: params.parallelism, hashLength: 32, outputType: 'binary',
    })
  } finally {
    input.fill(0)
    if (forKit) normalized.fill(0)
  }
}

/** Caller owns the recovery secret bytes. Wipe them after computing privateHash. */
export async function deriveUserSecret(password: string, kdf: KdfSettings): Promise<Uint8Array> {
  const settings = parseKdf(kdf)
  return derive(password, settings.salt, settings, false)
}

export async function derivePrivateHash(password: string, kdf: KdfSettings): Promise<Hex> {
  const secret = await deriveUserSecret(password, kdf)
  try {
    return privateHash(secret)
  } finally {
    secret.fill(0)
  }
}

export async function deriveKitEncryptionKey(password: string, kdf: KdfSettings): Promise<CryptoKey> {
  const settings = parseKdf(kdf)
  const bytes = await derive(password, settings.salt, settings, true)
  try {
    // hash-wasm returns a Uint8Array with an ArrayBuffer backing store.
    return await crypto.subtle.importKey('raw', bytes as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt'])
  } finally {
    bytes.fill(0)
  }
}

/** Fixed cheap fixture profile. The kit parser and the public derivations always enforce their floor. */
export async function testOnlyDeriveUserSecret(password: string, salt: Hex): Promise<Uint8Array> {
  if (import.meta.env.MODE !== 'test') throw new Error('KDF fixture hook is only available in tests')
  return derive(password, hexBytes(salt, 'Argon2id salt', 16), { memoryKiB: 32, iterations: 1, parallelism: 1 }, false)
}
