/** Each approval contributes its whole-number weight once. A proof holds at most sixteen. */
export function summarizeWeights(weights: readonly number[], threshold: number) {
  const strongest = [...weights].sort((a, b) => b - a)
  const total = strongest.reduce((sum, weight) => sum + weight, 0)
  const maxQuorumWeight = strongest.slice(0, 16).reduce((sum, weight) => sum + weight, 0)
  let minimum = 0
  let sum = 0
  const reachable = Number.isInteger(threshold) && threshold >= 1 && threshold <= maxQuorumWeight
  if (reachable) {
    while (sum < threshold) sum += strongest[minimum++]
  }
  const any = reachable && strongest.slice(-minimum).reduce((sum, weight) => sum + weight, 0) >= threshold
  let description: string
  if (!Number.isInteger(threshold) || threshold < 1) description = 'Choose a whole number of points greater than zero.'
  else if (total < threshold) description = `Add ${threshold - total} more points or lower the number needed.`
  else if (!reachable) description = 'At most 16 friends can approve together. Lower the number needed or give some friends more points.'
  else if (minimum === weights.length) description = minimum === 1 ? 'This friend can approve a recovery.' : `All ${minimum} friends must approve a recovery.`
  else if (any) description = `Any ${minimum} of these ${weights.length} friends can approve a recovery.`
  else description = `At least ${minimum} ${minimum === 1 ? 'friend' : 'friends'} must approve, depending on who helps.`
  return { total, minimum, reachable, description }
}
