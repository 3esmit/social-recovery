import { expect, it } from 'vitest'
import { duration } from './time'

it.each([
  [0, '0 seconds'],
  [-5, '0 seconds'],
  [NaN, '0 seconds'],
  [Infinity, '0 seconds'],
  [1.9, '1 second'],
  [59, '59 seconds'],
  [60, '1 minute'],
  [61, '1 minute 1 second'],
  [3_721, '1 hour 2 minutes 1 second'],
  [86_405, '1 day 5 seconds'],
  [176_522, '2 days 1 hour 2 minutes 2 seconds'],
])('formats %s seconds consistently for timers and policy details', (seconds, label) => {
  expect(duration(seconds)).toBe(label)
})
