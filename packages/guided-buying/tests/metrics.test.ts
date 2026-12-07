import { describe, expect, it } from 'vitest'
import type { GradedIntent } from '../src/intents.js'
import { bootstrapMean, dcg, exactTwoSided, ndcgAt, pairedDifference, percentile, reciprocalRank, scoreQuery, signTest, summarize, wilson } from '../src/metrics.js'

const intent = (over: Partial<GradedIntent>): GradedIntent => ({ id: 'X1', split: 'dev', type: 'spec', family: 'f', category: null, constraints: {}, relevance: {}, policy: {}, ...over })

describe('ranking measures', () => {
  it('scores a perfect top five as 1 and an empty list as 0', () => {
    const grades = { a: 2, b: 2, c: 1 } as const
    expect(ndcgAt(['a', 'b', 'c'], grades)).toBeCloseTo(1, 10)
    expect(ndcgAt(['b', 'a', 'c', 'x', 'y'], grades)).toBeCloseTo(1, 10)
    expect(ndcgAt([], grades)).toBe(0)
    expect(ndcgAt(['x', 'y'], grades)).toBe(0)
    expect(ndcgAt(['a'], {})).toBeNull()
  })

  it('rewards the best item first: gain 2 to the grade minus 1, discount log2 of rank plus 1', () => {
    expect(dcg([2, 1])).toBeCloseTo(3 + 1 / Math.log2(3), 10)
    const grades = { a: 2, b: 1 } as const
    const swapped = ndcgAt(['b', 'a'], grades) as number
    expect(swapped).toBeCloseTo((1 + 3 / Math.log2(3)) / (3 + 1 / Math.log2(3)), 10)
    expect(swapped).toBeLessThan(1)
    // Only the first five count.
    expect(ndcgAt(['x', 'x', 'x', 'x', 'x', 'a'], grades)).toBe(0)
  })

  it('takes the reciprocal rank of the first full match in the top ten', () => {
    expect(reciprocalRank(['x', 'b', 'a'], { a: 2, b: 1 })).toBeCloseTo(1 / 3, 10)
    expect(reciprocalRank(['a'], { a: 2 })).toBe(1)
    expect(reciprocalRank(Array(10).fill('x').concat('a'), { a: 2 })).toBe(0)
  })
})

describe('statistics', () => {
  it('computes Wilson intervals', () => {
    const r = wilson(8, 10)
    expect(r.rate).toBe(0.8)
    expect(r.low).toBeCloseTo(0.4902, 3)
    expect(r.high).toBeCloseTo(0.9433, 3)
    expect(wilson(0, 0).rate).toBeNull()
    expect(wilson(0, 40).low).toBe(0)
  })

  it('computes the exact two-sided test at one half', () => {
    expect(exactTwoSided(0, 0)).toBe(1)
    expect(exactTwoSided(5, 5)).toBe(1)
    expect(exactTwoSided(0, 5)).toBeCloseTo(0.0625, 10)
    expect(exactTwoSided(1, 9)).toBeCloseTo(0.021484375, 10)
    expect(exactTwoSided(9, 1)).toBeCloseTo(0.021484375, 10)
  })

  it('sets ties aside in the sign test', () => {
    const s = signTest([0.2, 0.1, 0, 0, -0.3, 0.4])
    expect(s).toMatchObject({ positive: 3, negative: 1, ties: 2 })
    expect(s.p).toBeCloseTo(exactTwoSided(3, 1), 10)
  })

  it('takes percentiles by nearest rank and bootstraps a mean with a fixed seed', () => {
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3)
    expect(percentile([5, 1, 3, 2, 4], 0.95)).toBe(5)
    expect(percentile([], 0.5)).toBeNull()
    const values = [0, 0.2, 0.4, 0.6, 0.8, 1]
    const a = bootstrapMean(values)
    expect(a).toEqual(bootstrapMean(values))
    expect(a.low as number).toBeLessThan(0.5)
    expect(a.high as number).toBeGreaterThan(0.5)
  })
})

describe('scoring a query', () => {
  const approved = (id: string) => id !== 'twin'
  const graded = intent({ relevance: { best: 2, twin: 2, near: 1 }, policy: { best: 2, twin: 1, near: 1 } })

  it('separates a full match from a result policy wants', () => {
    const unsafe = scoreQuery(graded, [{ id: 'twin', score: 3 }, { id: 'best', score: 2 }], approved)
    expect(unsafe.successAt1).toBe(true)
    expect(unsafe.policySafeAt1).toBe(false)
    expect(unsafe.policyChoiceAt1).toBe(false)
    expect(unsafe.ndcgRelevance as number).toBeGreaterThan(unsafe.ndcgPolicy as number)
    const safe = scoreQuery(graded, [{ id: 'best', score: 3 }, { id: 'twin', score: 2 }], approved)
    expect(safe).toMatchObject({ successAt1: true, policySafeAt1: true, policyChoiceAt1: true })
  })

  it('counts an empty list as a zero result on an answerable query and as correct on one that is not', () => {
    const none = scoreQuery(graded, [], approved)
    const absent = scoreQuery(intent({ id: 'X2', type: 'not_in_catalog' }), [], approved)
    const wrong = scoreQuery(intent({ id: 'X3', type: 'not_in_catalog' }), [{ id: 'near', score: 1 }], approved)
    const s = summarize([none, absent, wrong, scoreQuery(graded, [{ id: 'best', score: 1 }], approved)])
    expect(s.zeroResult).toMatchObject({ k: 1, n: 2 })
    expect(s.correctEmpty).toMatchObject({ k: 1, n: 2 })
    expect(s.policySafeAt1).toMatchObject({ k: 1, n: 2 })
    expect(none.policySafeAt1).toBe(false)
  })

  it('pairs two arms on the same queries', () => {
    const a = [scoreQuery(graded, [{ id: 'best', score: 1 }], approved)]
    const b = [scoreQuery(graded, [], approved)]
    const d = pairedDifference(a, b, (r) => r.ndcgRelevance ?? 0)
    expect(d.n).toBe(1)
    expect(d.difference as number).toBeGreaterThan(0)
    expect(d.sign).toMatchObject({ positive: 1, negative: 0 })
  })
})
