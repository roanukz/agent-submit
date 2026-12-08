import { describe, expect, it } from 'vitest'
import { judgeH1, judgeH2, judgeH3, judgeH4, type TaskPair } from '../src/hypotheses.js'
import type { QueryType } from '../src/intents.js'
import type { QueryScore } from '../src/metrics.js'
import { BARS } from '../src/plan.js'

/** One scored query, with only the fields the verdicts read set by hand. */
function row(id: string, ndcg: number, over: Partial<QueryScore> = {}): QueryScore {
  return { id, type: 'exact_name' as QueryType, answerable: true, returned: 5, top: [], ndcgRelevance: ndcg, ndcgPolicy: ndcg, reciprocalRank: 1, successAt1: true, policySafeAt1: true, policyChoiceAt1: true, ...over }
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `T${String(i + 1).padStart(3, '0')}`)

describe('the bars the brief fixes', () => {
  it('are fixed in one place', () => {
    expect(BARS).toEqual({ h1ZeroResultAtMost: 0.05, h1GainAtLeast: 0.2, h2GainAtLeast: 0.1, h3SafeAtLeast: 0.95, h3CostAtMost: 0.02, h4PointsAtLeast: 15, alpha: 0.05 })
  })
})

describe('H1, the ranked search against the current one', () => {
  const a0 = ids(100).map((id) => row(id, 0.3))

  it('holds at 5 empty in 100 with a gain of 0.2 or more', () => {
    const a3 = ids(100).map((id, i) => row(id, i < 5 ? 0 : 0.9, i < 5 ? { returned: 0 } : {}))
    const verdict = judgeH1(a3, a0)
    expect(verdict.zeroResult).toMatchObject({ k: 5, n: 100 })
    expect(verdict.zeroResultHolds).toBe(true)
    expect(verdict.gainHolds).toBe(true)
    expect(verdict.holds).toBe(true)
  })

  it('fails at 6 empty in 100, whatever the gain', () => {
    const a3 = ids(100).map((id, i) => row(id, i < 6 ? 0 : 0.9, i < 6 ? { returned: 0 } : {}))
    const verdict = judgeH1(a3, a0)
    expect(verdict.zeroResultHolds).toBe(false)
    expect(verdict.gainHolds).toBe(true)
    expect(verdict.holds).toBe(false)
  })

  it('fails on a gain under 0.2', () => {
    const verdict = judgeH1(ids(100).map((id) => row(id, 0.45)), a0)
    expect(verdict.gain.difference).toBeCloseTo(0.15, 9)
    expect(verdict.zeroResultHolds).toBe(true)
    expect(verdict.holds).toBe(false)
  })

  it('leaves the queries with no relevant item out of both parts', () => {
    const absent = (id: string) => row(id, 0, { answerable: false, returned: 0, ndcgRelevance: null })
    const verdict = judgeH1([...ids(20).map((id) => row(id, 0.9)), absent('X1'), absent('X2')], [...ids(20).map((id) => row(id, 0.3)), absent('X1'), absent('X2')])
    expect(verdict.zeroResult).toMatchObject({ k: 0, n: 20 })
    expect(verdict.gain.n).toBe(20)
  })
})

describe('H2, the rewrite against the ranked search on described needs', () => {
  const need = { type: 'described_need' as QueryType }

  it('reads only the described-need queries', () => {
    const a3 = [...ids(20).map((id) => row(id, 0.5, need)), row('E1', 0.9), row('E2', 0.9)]
    const a4 = [...ids(20).map((id) => row(id, 0.7, need)), row('E1', 0.1), row('E2', 0.1)]
    const verdict = judgeH2(a4, a3)
    expect(verdict.gain.n).toBe(20)
    expect(verdict.gain.difference).toBeCloseTo(0.2, 9)
    expect(verdict.holds).toBe(true)
  })

  it('fails on a gain under 0.1, and on a gain the sign test cannot tell from none', () => {
    const a3 = ids(20).map((id) => row(id, 0.5, need))
    expect(judgeH2(ids(20).map((id) => row(id, 0.55, need)), a3).holds).toBe(false)
    // Two queries much better and the other eighteen the same: a mean gain of 0.1, and a sign test on two.
    const few = judgeH2(ids(20).map((id, i) => row(id, i < 2 ? 1.5 : 0.5, need)), a3)
    expect(few.gain.difference).toBeCloseTo(0.1, 9)
    expect(few.gain.sign.p).toBeGreaterThan(BARS.alpha)
    expect(few.holds).toBe(false)
  })
})

describe('H3, an approved item first and what it costs', () => {
  it('holds at 95 in 100 with a cost under 0.02', () => {
    const a3 = ids(100).map((id, i) => row(id, 0.885, { policySafeAt1: i >= 5 }))
    const a2 = ids(100).map((id) => row(id, 0.9))
    const verdict = judgeH3(a3, a2)
    expect(verdict.safe).toMatchObject({ k: 95, n: 100 })
    expect(verdict.cost.difference).toBeCloseTo(0.015, 9)
    expect(verdict.safeHolds).toBe(true)
    expect(verdict.costHolds).toBe(true)
    expect(verdict.holds).toBe(true)
  })

  it('fails at 94 in 100, and on a cost over 0.02', () => {
    const a2 = ids(100).map((id) => row(id, 0.9))
    expect(judgeH3(ids(100).map((id, i) => row(id, 0.9, { policySafeAt1: i >= 6 })), a2).holds).toBe(false)
    const dear = judgeH3(ids(100).map((id) => row(id, 0.87)), a2)
    expect(dear.safeHolds).toBe(true)
    expect(dear.costHolds).toBe(false)
    expect(dear.holds).toBe(false)
  })

  it('counts a ranking that got better under policy as no cost', () => {
    expect(judgeH3(ids(50).map((id) => row(id, 0.95)), ids(50).map((id) => row(id, 0.9))).costHolds).toBe(true)
  })
})

describe('H4, the agent with each lookup tool', () => {
  const pairs = (both: number, onlyA3: number, onlyA0: number, neither: number): TaskPair[] => [
    ...Array.from({ length: both }, (_, i) => ({ id: `b${i}`, a0: true, a3: true })),
    ...Array.from({ length: onlyA3 }, (_, i) => ({ id: `x${i}`, a0: false, a3: true })),
    ...Array.from({ length: onlyA0 }, (_, i) => ({ id: `y${i}`, a0: true, a3: false })),
    ...Array.from({ length: neither }, (_, i) => ({ id: `n${i}`, a0: false, a3: false }))
  ]

  it('holds at 15 points with a paired test under 0.05', () => {
    const verdict = judgeH4(pairs(20, 6, 0, 14))
    expect(verdict).toMatchObject({ requests: 40, onlyA3: 6, onlyA0: 0, points: 15 })
    expect(verdict.p).toBeCloseTo(0.03125, 9)
    expect(verdict.holds).toBe(true)
  })

  it('fails under 15 points even when the paired test is clear', () => {
    const verdict = judgeH4(pairs(22, 5, 0, 13))
    expect(verdict.points).toBe(12.5)
    expect(verdict.holds).toBe(false)
  })

  it('fails when the points are there and the paired test is not', () => {
    const verdict = judgeH4(pairs(10, 12, 6, 12))
    expect(verdict.points).toBe(15)
    expect(verdict.p).toBeGreaterThan(BARS.alpha)
    expect(verdict.holds).toBe(false)
  })

  it('fails when the current search is the better tool', () => {
    expect(judgeH4(pairs(10, 0, 10, 20)).holds).toBe(false)
  })
})
