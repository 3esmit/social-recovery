// The text and file formats are identical. Only the authenticated envelope is suitable for storage.
import { bytesToHex, hexToBytes, zeroHash, type Address, type Hex } from 'viem'
import { ensNamehash, leafHash, treeLeaf } from './encoding'
import { DEFAULT_KDF_PARAMS, deriveKitEncryptionKey, newKdf, parseKdf, type KdfParams, type KdfSettings } from './kdf'
import { canProveThreshold, merkleRoot } from './merkle'
import { THRESHOLD } from './weights'
import { displayText, exactFields, hexBytes, nonzeroAddress, positiveChainId } from './validation'

export type KitGuardian =
  | { kind: 'address'; label: string; weight: string; address: Address }
  | { kind: 'ens'; label: string; weight: string; ensNode: Hex; ensName?: string }

/** Weights and the setup nonce are canonical decimal uint256 strings in JSON. */
export interface RecoveryKit {
  v: 1
  chainId: number
  recoveryContract: Address
  account: Address
  guardians: KitGuardian[]
  merkleRoot: Hex
  /** Invitation material computed at enrollment. Older Stage 3a kits omit this field. */
  partialReveal?: Hex
  kdf: KdfSettings
  createdAt: string
  setupNonce: string
}

const FORMAT = 'erc2429-recovery-kit'
const MAX_FILE_BYTES = 2 * 1024 * 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const MAX_UINT256 = (1n << 256n) - 1n

function uint256Text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,77})$/.test(value) || BigInt(value) > MAX_UINT256) {
    throw new Error(`Invalid unsigned integer for ${field}`)
  }
  return value
}

function guardian(value: unknown): KitGuardian {
  const obj = exactFields(value, ['kind', 'label', 'weight', 'address', 'ensNode', 'ensName'])
  const label = displayText(obj.label, 'Guardian label', 160)
  const weight = uint256Text(obj.weight, 'Guardian weight')
  if (obj.kind === 'address' && !('ensNode' in obj) && !('ensName' in obj)) {
    return { kind: 'address', label, weight, address: nonzeroAddress(obj.address, 'Guardian') }
  }
  if (obj.kind !== 'ens' || 'address' in obj) throw new Error('Invalid guardian kind or identifier')
  const ensNode = hexBytes(obj.ensNode, 'ENS node', 32)
  if (ensNode === zeroHash) throw new Error('ENS node must be nonzero')
  if (obj.ensName === undefined) return { kind: 'ens', label, weight, ensNode }
  if (typeof obj.ensName !== 'string' || !obj.ensName.length || obj.ensName.length > 255 ||
      ensNamehash(obj.ensName) !== ensNode) {
    throw new Error('ENS name does not match its node')
  }
  return { kind: 'ens', label, weight, ensNode, ensName: obj.ensName }
}

export function validateKit(value: unknown): RecoveryKit {
  const obj = exactFields(value, ['v', 'chainId', 'recoveryContract', 'account', 'guardians', 'merkleRoot', 'kdf',
    'createdAt', 'setupNonce', 'partialReveal'])
  if (obj.v !== 1) throw new Error('Unsupported ERC-2429 kit version')
  if (!Array.isArray(obj.guardians) || !obj.guardians.length) throw new Error('Empty guardian roster')
  // Even the shortest guardian identifier occupies 42 plaintext bytes, or 84 hex characters.
  if (obj.guardians.length > MAX_FILE_BYTES / 84) throw new Error('Guardian roster exceeds the kit size limit')
  const guardians = obj.guardians.map(guardian)
  const weights = guardians.map(g => BigInt(g.weight))
  if (!canProveThreshold(weights, THRESHOLD)) throw new Error('Guardian roster cannot prove the recovery threshold')
  const ids = new Set<Hex>()
  const leaves = guardians.map((g, index) => {
    const id = leafHash(g.kind === 'address' ? g.address : g.ensNode)
    if (ids.has(id)) throw new Error('Duplicate guardian identifier')
    ids.add(id)
    return treeLeaf(id, weights[index])
  })
  const root = hexBytes(obj.merkleRoot, 'Merkle root', 32)
  if (merkleRoot(leaves) !== root) throw new Error('Guardian roster does not match its Merkle root')
  if (typeof obj.createdAt !== 'string' || !Number.isFinite(Date.parse(obj.createdAt)) ||
      new Date(obj.createdAt).toISOString() !== obj.createdAt) throw new Error('Invalid kit creation time')
  return {
    v: 1, chainId: positiveChainId(obj.chainId), recoveryContract: nonzeroAddress(obj.recoveryContract, 'Recovery contract'),
    account: nonzeroAddress(obj.account, 'Account'), guardians, merkleRoot: root, kdf: parseKdf(obj.kdf),
    ...('partialReveal' in obj && { partialReveal: hexBytes(obj.partialReveal, 'Partial reveal', 32) }),
    createdAt: obj.createdAt, setupNonce: uint256Text(obj.setupNonce, 'Setup nonce'),
  }
}

function header(kdf: KdfSettings, iv: Hex) {
  return { format: FORMAT, v: 1, kdf, iv } as const
}

function parseEnvelope(text: string) {
  if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) throw new Error('Invalid or oversized encrypted kit')
  const obj = exactFields(JSON.parse(text) as unknown, ['format', 'v', 'kdf', 'iv', 'ciphertext'])
  if (obj.format !== FORMAT || obj.v !== 1) throw new Error('Unsupported encrypted kit format')
  const metadata = header(parseKdf(obj.kdf), hexBytes(obj.iv, 'AES-GCM IV', 12))
  const ciphertext = hexBytes(obj.ciphertext, 'Encrypted kit')
  if (ciphertext.length <= 2 + 16 * 2) throw new Error('Encrypted kit is truncated')
  return { metadata, ciphertext }
}

function aesParams(metadata: ReturnType<typeof header>) {
  return {
    name: 'AES-GCM', tagLength: 128,
    iv: Uint8Array.from(hexToBytes(metadata.iv)),
    additionalData: encoder.encode(JSON.stringify(metadata)),
  }
}

export function assertEncryptedKit(text: string): void {
  parseEnvelope(text)
}

export async function encryptKit(kit: RecoveryKit, password: string, wrappingParams: KdfParams = DEFAULT_KDF_PARAMS): Promise<string> {
  const validated = validateKit(kit)
  const kdf = newKdf(wrappingParams)
  if (kdf.salt === validated.kdf.salt) throw new Error('Wrapping salt collided with recovery salt. Retry export.')
  const metadata = header(kdf, bytesToHex(crypto.getRandomValues(new Uint8Array(12))))
  const plaintext = encoder.encode(JSON.stringify(validated))
  try {
    // JSON overhead and hex-encoded ciphertext (including the 16-byte GCM tag).
    const overhead = JSON.stringify({ ...metadata, ciphertext: '0x' }).length + 32
    if (overhead + 2 * plaintext.length > MAX_FILE_BYTES) throw new Error('Recovery kit exceeds the file size limit')
    const key = await deriveKitEncryptionKey(password, kdf)
    const sealed = await crypto.subtle.encrypt(aesParams(metadata), key, plaintext)
    return JSON.stringify({ ...metadata, ciphertext: bytesToHex(new Uint8Array(sealed)) })
  } finally {
    plaintext.fill(0)
  }
}

export async function decryptKit(text: string, password: string): Promise<RecoveryKit> {
  const { metadata, ciphertext } = parseEnvelope(text)
  const key = await deriveKitEncryptionKey(password, metadata.kdf)
  let plaintext: ArrayBuffer
  try {
    plaintext = await crypto.subtle.decrypt(aesParams(metadata), key, Uint8Array.from(hexToBytes(ciphertext)))
  } catch {
    throw new Error('Kit authentication failed. Check the password and encrypted file.')
  }
  const bytes = new Uint8Array(plaintext)
  try {
    const kit = validateKit(JSON.parse(decoder.decode(bytes)) as unknown)
    if (kit.kdf.salt === metadata.kdf.salt) throw new Error('Kit uses the same wrapping and recovery salt')
    return kit
  } finally {
    bytes.fill(0)
  }
}

export function kitFile(encryptedText: string): File {
  parseEnvelope(encryptedText)
  return new File([encryptedText], 'erc2429-recovery-kit.json', { type: 'application/json' })
}

export async function importKitFile(file: Blob, password: string): Promise<RecoveryKit> {
  if (file.size > MAX_FILE_BYTES) throw new Error('Recovery kit exceeds the file size limit')
  return decryptKit(await file.text(), password)
}
