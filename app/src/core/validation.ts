import { getAddress, zeroAddress, type Address, type Hex } from 'viem'

export function exactFields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a JSON object.')
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) throw new Error('Expected plain JSON data.')
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error('Unexpected field in JSON data.')
  }
  return value as Record<string, unknown>
}

export function hexBytes(value: unknown, field: string, size?: number): Hex {
  if (typeof value !== 'string' || !value.startsWith('0x') || value.length % 2 !== 0 ||
      (size !== undefined && value.length !== 2 + size * 2) || /[^0-9a-fA-F]/.test(value.slice(2))) {
    throw new Error(`Invalid ${field}: expected ${size === undefined ? 'hex bytes' : size + ' hex bytes'}.`)
  }
  return value.toLowerCase() as Hex
}

export function nonzeroAddress(value: unknown, field: string): Address {
  const address = getAddress(hexBytes(value, field, 20))
  if (address === zeroAddress) throw new Error(`${field} cannot be the zero address.`)
  return address
}

export function positiveChainId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error('chainId must be a positive safe integer.')
  }
  return value
}

export function sanitizeDisplayText(value: string): string {
  return value.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '')
}

export function displayText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new Error(`${field} must be text of at most ${maxLength} characters.`)
  }
  return sanitizeDisplayText(value)
}

export function parseUniqueFields(json: string): unknown {
  const value: unknown = JSON.parse(json)
  // The schemas have disjoint member names at every level. Reject repeated names even when escaped.
  const names = new Set<string>()
  for (const token of json.matchAll(/("(?:\\.|[^"\\])*")\s*(:)?/g)) {
    if (!token[2]) continue
    const name: string = JSON.parse(token[1])
    if (names.has(name)) throw new Error('Duplicate field in recovery data.')
    names.add(name)
  }
  return value
}
