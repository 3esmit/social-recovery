import { canProveThreshold } from '../../core/merkle'
import { formatPoints, minimumFriends, POINT, THRESHOLD } from '../../core/weights'

/** Convert exact decimal points to the singleton's unsigned 256-bit weight. */
export function weightFromPoints(points: string): bigint {
  const match = /^(0|[1-9]\d{0,59})(?:\.(\d{1,18}))?$/.exec(points.trim())
  if (!match) throw new Error('Enter a positive number of points with up to 18 decimal places.')
  const weight = BigInt(match[1]) * POINT + BigInt((match[2] ?? '').padEnd(18, '0'))
  if (weight <= 0n || weight >= 1n << 256n) throw new Error('Choose a positive number of points that fits this account.')
  return weight
}

export function summarizeWeights(weights: readonly bigint[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0n)
  const minimum = minimumFriends(weights, THRESHOLD)
  const reachable = minimum !== null && canProveThreshold(weights, THRESHOLD)
  // With >256 entries, a given group's proof may not fit. Only promise "any" for smaller books.
  const lightest = [...weights].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
  const any = minimum !== null && weights.length <= 256 &&
    lightest.slice(0, minimum).reduce((sum, weight) => sum + weight, 0n) >= THRESHOLD
  let description: string
  if (minimum === null) {
    description = `Add ${formatPoints(THRESHOLD - total)} more points to make recovery possible.`
  } else if (!reachable) {
    description = 'Too many friends would have to approve at once. Give more points to fewer friends.'
  } else if (minimum === weights.length) {
    description = minimum === 1 ? 'This friend can approve a recovery.' : `All ${minimum} friends must approve a recovery.`
  } else if (any) {
    description = `Any ${minimum} of these ${weights.length} friends can approve a recovery.`
  } else {
    description = `At least ${minimum} ${minimum === 1 ? 'friend' : 'friends'} must approve, depending on who helps.`
  }
  return { total, minimum, any, reachable, description }
}
