export function localDate(timestamp: number, includeZone = false) {
  const date = new Date(timestamp * 1000)
  return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, includeZone ? { timeZoneName: 'short' } : undefined) : `network time ${timestamp}`
}

const durationUnits = [['day', 86_400], ['hour', 3_600], ['minute', 60], ['second', 1]] as const

export function duration(seconds: number) {
  let remaining = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const parts: string[] = []
  for (const [unit, size] of durationUnits) {
    const count = Math.floor(remaining / size)
    if (count > 0) parts.push(`${count} ${unit}${count === 1 ? '' : 's'}`)
    remaining %= size
  }
  return parts.join(' ') || '0 seconds'
}
