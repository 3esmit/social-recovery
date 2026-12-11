/** The Stage 1 contract requires 100e18 weight units for recovery. */
export const POINT = 10n ** 18n
export const THRESHOLD = 100n * POINT

export function formatPoints(weight: bigint): string {
  const whole = weight / POINT
  const fraction = (weight % POINT).toString().padStart(18, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : String(whole)
}

/** Fewest of these friends whose combined weight meets target, or null if all fall short. */
export function minimumFriends(weights: readonly bigint[], target: bigint): number | null {
  if (target <= 0n) return 0
  const heaviest = [...weights].sort((a, b) => a > b ? -1 : a < b ? 1 : 0)
  let sum = 0n
  for (let i = 0; i < heaviest.length; i++) {
    sum += heaviest[i]
    if (sum >= target) return i + 1
  }
  return null
}
