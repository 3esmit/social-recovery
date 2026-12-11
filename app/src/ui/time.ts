export function localDate(timestamp: number) {
  const date = new Date(timestamp * 1000)
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : `network time ${timestamp}`
}

export function duration(seconds: number) {
  if (seconds <= 0) return '0 seconds'
  for (const [name, size] of [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]] as const) {
    if (seconds >= size) {
      const count = Math.floor(seconds / size)
      return `${count} ${name}${count === 1 ? '' : 's'}`
    }
  }
  return '0 seconds'
}
