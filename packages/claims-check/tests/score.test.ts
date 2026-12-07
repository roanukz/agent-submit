import { describe, expect, it } from 'vitest'
import { mcnemarExact, paired, wilson } from '../src/score.js'

describe('scoring arithmetic', () => {
  it('gives the Wilson interval', () => {
    const r = wilson(95, 100)
    expect(r.rate).toBe(0.95)
    expect(r.low).toBeCloseTo(0.8882, 3)
    expect(r.high).toBeCloseTo(0.9785, 3)
    expect(wilson(0, 50).low).toBe(0)
    expect(wilson(0, 50).high).toBeCloseTo(0.0713, 3)
    expect(wilson(0, 0).rate).toBeNull()
  })

  it('gives the exact two-sided McNemar p value', () => {
    expect(mcnemarExact(0, 0)).toBe(1)
    expect(mcnemarExact(5, 5)).toBe(1)
    expect(mcnemarExact(0, 5)).toBeCloseTo(0.0625, 6)
    expect(mcnemarExact(1, 9)).toBeCloseTo(0.021484, 5)
    expect(mcnemarExact(9, 1)).toBeCloseTo(0.021484, 5)
    expect(mcnemarExact(0, 20)).toBeCloseTo(2 / 2 ** 20, 10)
  })

  it('pairs two arms on the ids they share', () => {
    const a = new Map([['x', true], ['y', true], ['z', false], ['only-a', true]])
    const b = new Map([['x', true], ['y', false], ['z', false]])
    expect(paired(a, b)).toMatchObject({ both: 1, firstOnly: 1, secondOnly: 0, neither: 1 })
  })
})
