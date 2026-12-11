import { expect, it } from 'vitest'
import { summarizeWeights } from './weights'

it('distinguishes interchangeable approvals from unequal weights at a user-selected threshold', () => {
  expect(summarizeWeights([1, 1, 1], 2)).toMatchObject({ minimum: 2, total: 3, reachable: true, description: 'Any 2 of these 3 friends can approve a recovery.' })
  expect(summarizeWeights([4, 2, 1], 5).description).toMatch(/At least 2 friends/)
  expect(summarizeWeights([1, 3], 4).description).toMatch(/All 2 friends/)
  expect(summarizeWeights([4], 5).reachable).toBe(false)
  expect(summarizeWeights([4], 0).reachable).toBe(false)
})

it('requires the threshold to fit within the sixteen largest weights', () => {
  const weights = Array<number>(18).fill(1)
  expect(summarizeWeights(weights, 17)).toMatchObject({ reachable: false, total: 18 })
  expect(summarizeWeights(weights, 16).minimum).toBe(16)
})
