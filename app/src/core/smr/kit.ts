import { argon2id } from 'hash-wasm'
import { bytesToHex, hexToBytes, sha256, zeroHash, type Hex, type Address } from 'viem'
import { exactFields, hexBytes, nonzeroAddress, parseUniqueFields, positiveChainId, sanitizeDisplayText } from '../validation'
import { backupKey, buildTree, commitment, policyScope, witnessKey, type Context, type Guardian, type Policy } from './model'
import { decodePlaintext, encodePlaintext, openEnvelope, scalarText, sealEnvelope, validateEnvelope } from './kit-wire'

export { decodePlaintext, encodePlaintext, sealEnvelope } from './kit-wire'

export interface KitContext extends Context { epoch: bigint; manifestDigest: Hex }
export interface EnrollmentFriend { address: Address; kind: 0 | 1; weight: number; label?: string }
export interface KitGuardian extends Guardian { label?: string }
export interface KitLocator extends KitContext, Policy { v: 2; kitDigest: Hex }
export interface KitFile { locator: KitLocator; envelope: Uint8Array }
export interface CreatedKit extends KitFile { policy: Policy }
export interface RestoredKit { context: KitContext; key: Hex; scope: Hex; root: Hex; threshold: number; guardians: KitGuardian[] }

const MAX_EPOCH = (1n << 64n) - 1n
// Bound text pasted into the browser. Raw binary imports have no text encoding overhead.
const MAX_TEXT_LENGTH = 2_097_152
const locatorFields = ['v', 'chainId', 'account', 'module', 'epoch', 'manifestDigest', 'salt', 'commitment', 'kitDigest']
const mismatch = 'This kit does not match the protection on this account. Check the network and choose the current backup.'

function nonzeroHex(value: unknown, field: string, size: number) {
  const hex = hexBytes(value, field, size)
  if (/^0x0+$/u.test(hex)) throw new Error(`${field} is empty. Check the setup receipt.`)
  return hex
}

function readLocator(obj: Record<string, unknown>): KitLocator {
  if (obj.v !== 2) throw new Error('This kit version is unsupported. Choose a Secret Multisig Recovery backup.')
  if (typeof obj.epoch !== 'string' || !/^[1-9][0-9]{0,19}$/u.test(obj.epoch) || BigInt(obj.epoch) > MAX_EPOCH) {
    throw new Error('The policy version is invalid. Choose the original setup receipt.')
  }
  return {
    v: 2, chainId: positiveChainId(obj.chainId), account: nonzeroAddress(obj.account, 'Account'),
    module: nonzeroAddress(obj.module, 'Recovery module'), epoch: BigInt(obj.epoch),
    manifestDigest: nonzeroHex(obj.manifestDigest, 'Proof manifest digest', 32),
    commitment: nonzeroHex(obj.commitment, 'Policy commitment', 32), salt: nonzeroHex(obj.salt, 'Policy salt', 16),
    kitDigest: nonzeroHex(obj.kitDigest, 'Encrypted kit digest', 32),
  }
}

function publicReceipt(locator: KitLocator) {
  const { v, chainId, account, module, epoch, manifestDigest, salt, commitment, kitDigest } = locator
  return { v, chainId, account, module, epoch: epoch.toString(), manifestDigest, salt, commitment, kitDigest }
}

export function serializeLocator(locator: KitLocator): string {
  return JSON.stringify(publicReceipt(locator))
}

export function parseLocator(text: string): KitLocator {
  if (typeof text !== 'string' || text.length > 4096) throw new Error('This setup receipt is too large. Choose the receipt file.')
  return readLocator(exactFields(parseUniqueFields(text), locatorFields))
}

export function serializeKit({ locator, envelope }: KitFile): string {
  return JSON.stringify({ ...publicReceipt(locator), smr1: bytesToHex(envelope) })
}

export function parseKit(text: string): KitFile {
  if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH) throw new Error('This pasted kit is too large. Choose the original files.')
  const obj = exactFields(parseUniqueFields(text), [...locatorFields, 'smr1'])
  const locator = readLocator(obj)
  const envelope = hexToBytes(hexBytes(obj.smr1, 'Encrypted kit'))
  validateEnvelope(envelope)
  if (sha256(envelope) !== locator.kitDigest) throw new Error('This kit differs from the saved receipt. Choose the original backup.')
  return { locator, envelope }
}

/** Argon2id version 0x13. No profile fields come from a file, wallet or caller. */
export async function deriveMaster(password: string, salt: Hex): Promise<Uint8Array> {
  if (!scalarText(password) || !password.length) throw new Error('Enter a nonempty password with valid Unicode text.')
  const saltBytes = hexToBytes(nonzeroHex(salt, 'Policy salt', 16))
  const input = new TextEncoder().encode(password.normalize('NFC'))
  try {
    return await argon2id({
      password: input, salt: saltBytes, memorySize: 65536, iterations: 3, parallelism: 4,
      hashLength: 32, outputType: 'binary',
    })
  } finally {
    input.fill(0)
  }
}

async function derivePolicyKeys(password: string, salt: Hex, scope: Hex) {
  const master = await deriveMaster(password, salt)
  try {
    return { key: witnessKey(master), backup: backupKey(master, scope) }
  } finally {
    master.fill(0)
  }
}

function sameDeployment(a: KitContext, b: KitContext): boolean {
  return a.chainId === b.chainId && a.account.toLowerCase() === b.account.toLowerCase()
    && a.module.toLowerCase() === b.module.toLowerCase() && a.manifestDigest.toLowerCase() === b.manifestDigest.toLowerCase()
}

function matchPolicy(locator: KitLocator, active: Policy, context: KitContext) {
  if (!sameDeployment(locator, context) || locator.epoch !== context.epoch || active.commitment === zeroHash ||
      locator.salt.toLowerCase() !== active.salt.toLowerCase() || locator.commitment.toLowerCase() !== active.commitment.toLowerCase()) {
    throw new Error(mismatch)
  }
}

export async function restoreKit(password: string, locator: KitLocator, envelope: Uint8Array,
  trusted: Policy, expectedContext: KitContext): Promise<RestoredKit> {
  matchPolicy(locator, trusted, expectedContext)
  validateEnvelope(envelope)
  if (sha256(envelope) !== locator.kitDigest) throw new Error('The encrypted kit differs from the setup receipt. Try another backup.')
  const scope = policyScope(expectedContext, expectedContext.epoch, trusted.salt)
  const { key, backup } = await derivePolicyKeys(password, trusted.salt, scope)
  let plain: Uint8Array | undefined
  try {
    plain = openEnvelope(envelope, backup, scope, trusted.commitment)
    const { guardians, threshold, hints, root } = decodePlaintext(plain)
    if (commitment(scope, key, root, threshold) !== trusted.commitment.toLowerCase()) throw new Error(mismatch)
    return {
      context: { ...expectedContext }, scope, key, root, threshold,
      guardians: guardians.map(g => ({
        ...g, ...(hints[g.slot] !== undefined && { label: sanitizeDisplayText(hints[g.slot]) }),
      })),
    }
  } finally {
    plain?.fill(0)
    backup.fill(0)
  }
}

// Draw without replacement. Reject the incomplete final bucket before reducing modulo n.
function drawSlot(slots: number[]): number {
  const cutoff = 256 - 256 % slots.length
  const sample = new Uint8Array(1)
  do { crypto.getRandomValues(sample) } while (sample[0] >= cutoff)
  return slots.splice(sample[0] % slots.length, 1)[0]
}

function newSalt(): Hex {
  let salt: Uint8Array
  do { salt = crypto.getRandomValues(new Uint8Array(16)) } while (salt.every(b => b === 0))
  return bytesToHex(salt)
}

export async function createKit(password: string, context: KitContext, friends: readonly EnrollmentFriend[],
  threshold: number): Promise<CreatedKit> {
  if (context.epoch <= 0n || context.epoch > MAX_EPOCH) throw new Error('The policy version is out of range.')
  nonzeroHex(context.manifestDigest, 'Proof manifest digest', 32)
  if (!friends.length || friends.length > 64) throw new Error('Choose between one and 64 friends for this policy.')
  const salt = newSalt()
  const scope = policyScope(context, context.epoch, salt)
  const hints: Record<string, string> = {}
  const slots = Array.from({ length: 64 }, (_, index) => index)
  const guardians: Guardian[] = friends.map(friend => {
    const slot = drawSlot(slots)
    if (friend.label) hints[slot] = friend.label
    return {
      slot, kind: friend.kind, address: friend.address, weight: friend.weight,
      blind: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
    }
  })
  const { root } = buildTree(guardians, threshold)
  const { key, backup } = await derivePolicyKeys(password, salt, scope)
  const policy = { salt, commitment: commitment(scope, key, root, threshold) }
  let plain: Uint8Array | undefined
  let envelope: Uint8Array
  try {
    plain = encodePlaintext(guardians, threshold, hints)
    envelope = sealEnvelope(plain, backup, scope, policy.commitment, crypto.getRandomValues(new Uint8Array(12)))
  } finally {
    plain?.fill(0)
    backup.fill(0)
  }
  const locator: KitLocator = {
    v: 2, chainId: context.chainId, module: context.module, account: context.account,
    epoch: context.epoch, manifestDigest: context.manifestDigest, ...policy, kitDigest: sha256(envelope),
  }
  // Reopen the exported bytes with the password before enrolling a policy or asking for signatures.
  await restoreKit(password, parseLocator(serializeLocator(locator)), envelope, policy, context)
  return { policy, locator, envelope }
}

export async function createSuccessorKit(password: string, nextContext: KitContext, restored: RestoredKit): Promise<CreatedKit> {
  if (!sameDeployment(restored.context, nextContext) || nextContext.epoch !== restored.context.epoch + 1n) {
    throw new Error('The successor kit must belong to the same account and its next policy version. Refresh the recovery.')
  }
  return createKit(password, nextContext, restored.guardians, restored.threshold)
}
