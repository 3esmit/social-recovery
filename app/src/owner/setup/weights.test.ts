import { expect, it } from 'vitest'
import { formatPoints, minimumFriends, POINT } from '../../core/weights'
import { summarizeWeights, weightFromPoints } from './weights'

it('converts whole and fractional points to exact uint256 weights', () => {
  expect(weightFromPoints('50')).toBe(50n * POINT)
  expect(weightFromPoints('0.000000000000000001')).toBe(1n)
  expect(formatPoints(weightFromPoints('12.5000'))).toBe('12.5')
  for (const bad of ['0', '-1', '1e20', '0.0000000000000000001', '9'.repeat(60)]) {
    expect(() => weightFromPoints(bad)).toThrow()
  }
})

it('identifies interchangeable sets and enough points exactly at threshold', () => {
  const summary = summarizeWeights([50n, 50n, 50n].map(p => p * POINT))
  expect(summary).toMatchObject({ minimum: 2, total: 150n * POINT, any: true, reachable: true })
  expect(summary.description).toContain('Any 2 of these 3')
})

it('distinguishes the smallest weighted set from any set of the same size', () => {
  const summary = summarizeWeights([80n, 30n, 20n].map(p => p * POINT))
  expect(summary).toMatchObject({ minimum: 2, any: false, reachable: true })
  expect(summary.description).toMatch(/At least 2/)
  expect(minimumFriends([20n, 100n, 50n], 51n)).toBe(1)
  expect(minimumFriends([], 0n)).toBe(0)
})

it('flags a missing quorum and recognizes when every friend is required', () => {
  expect(summarizeWeights([99n * POINT])).toMatchObject({ minimum: null, reachable: false })
  expect(summarizeWeights(new Array<bigint>(10).fill(10n * POINT)).description).toMatch(/All 10/)
  const nearThreshold = 100n * POINT / 257n
  expect(summarizeWeights(new Array<bigint>(257).fill(nearThreshold + 1n)).reachable).toBe(false)
})
