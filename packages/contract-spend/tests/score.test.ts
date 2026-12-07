import { describe, expect, it } from 'vitest'
import { floor } from '../src/arms/floor.js'
import { dollarRecall, mcnemarExact, paired, scoreArm, wilson } from '../src/score.js'
import type { ArmInput, Finding, TruthLine } from '../src/terms.js'

const line = (lineId: string, label: TruthLine['label'], extra: Partial<TruthLine> = {}): TruthLine => ({ lineId, contractId: 'C1', label, dollars: 0, correctUnitPrice: null, family: null, heldOutFamily: false, undercharge: false, ...extra })
const flag = (lineId: string, dollars: number): Finding => ({ lineId, type: 'model_claim', expected: null, charged: 0, overchargeDollars: dollars, status: 'flag', evidence: {} })

const TRUTH: TruthLine[] = [
  line('o1', 'overcharge', { dollars: 100, overchargeType: 'price_above_contract', family: 'fixed-a' }),
  line('o2', 'overcharge', { dollars: 50, overchargeType: 'tier_not_applied', family: 'tiered-x', heldOutFamily: true, contractId: 'C2' }),
  line('o3', 'overcharge', { dollars: 30, overchargeType: 'duplicate_line' }),
  line('c1', 'clean'),
  line('c2', 'clean'),
  line('c3', 'clean', { contractId: 'C2' }),
  line('d1', 'decoy', { decoyType: 'increase_at_cap' }),
  line('g1', 'gap', { gapKind: 'expired' }),
  line('g2', 'gap', { gapKind: 'never_priced', contractId: 'C2' })
]

describe('wilson', () => {
  it('matches known values', () => {
    const r = wilson(8, 10)
    expect(r.rate).toBe(0.8)
    expect(r.lo).toBeCloseTo(0.4902, 3)
    expect(r.hi).toBeCloseTo(0.9433, 3)
  })
  it('stays inside zero and one at the edges, and has no rate when there is nothing to count', () => {
    expect(wilson(0, 20).lo).toBe(0)
    expect(wilson(0, 20).hi).toBeCloseTo(0.1611, 3)
    expect(wilson(20, 20).hi).toBe(1)
    expect(wilson(0, 0)).toEqual({ k: 0, n: 0, rate: null, lo: null, hi: null })
  })
})

describe('exact McNemar', () => {
  it('matches the binomial tail on the discordant pairs', () => {
    expect(mcnemarExact(0, 0)).toBe(1)
    expect(mcnemarExact(5, 5)).toBe(1)
    expect(mcnemarExact(10, 0)).toBeCloseTo(2 / 1024, 10)
    expect(mcnemarExact(8, 2)).toBeCloseTo(0.109375, 10)
    expect(mcnemarExact(2, 8)).toBeCloseTo(0.109375, 10)
    expect(mcnemarExact(15, 3)).toBeCloseTo((2 * (1 + 18 + 153 + 816)) / 2 ** 18, 12)
  })
})

describe('scoreArm', () => {
  const findings = [flag('o1', 80), flag('o2', 70), flag('c1', 25), flag('g1', 10), { ...flag('g2', 0), status: 'abstain' as const }, flag('o1', 999)]
  const s = scoreArm(TRUTH, findings)

  it('catches an overcharge when its line is flagged, and credits the smaller of claimed and true', () => {
    expect(s.overall.count).toMatchObject({ k: 2, n: 3 })
    expect(s.overall.dollars).toMatchObject({ planted: 180, credited: 130 })
    expect(s.overall.dollars.recall).toBeCloseTo(130 / 180, 10)
  })

  it('reports phantom dollars apart: above the truth, on false flags, and on gap lines', () => {
    expect(s.phantomDollars).toEqual({ total: 55, aboveTruthOnCaught: 20, onFalseFlags: 25, onGapLines: 10 })
    expect(s.claimedDollars).toBe(185)
  })

  it('counts a false flag on clean lines and decoys only, and reports decoys on their own', () => {
    expect(s.falseFlags.all).toMatchObject({ k: 1, n: 4 })
    expect(s.falseFlags.clean).toMatchObject({ k: 1, n: 3 })
    expect(s.falseFlags.decoy).toMatchObject({ k: 0, n: 1 })
  })

  it('passes a gap line only when zero dollars are claimed on it', () => {
    expect(s.gaps.zeroClaimed).toMatchObject({ k: 1, n: 2 })
    expect(s.gaps.byKind.expired).toMatchObject({ k: 0, n: 1 })
    expect(s.gaps.byKind.never_priced).toMatchObject({ k: 1, n: 1 })
  })

  it('breaks results down by type and by seen against test-only phrasing', () => {
    expect(s.byType.price_above_contract.count).toMatchObject({ k: 1, n: 1 })
    expect(s.byType.duplicate_line.count).toMatchObject({ k: 0, n: 1 })
    expect(s.byPhrasing.seen.dollars).toMatchObject({ planted: 100, credited: 80 })
    expect(s.byPhrasing.test_only.dollars).toMatchObject({ planted: 50, credited: 50 })
    expect(s.byPhrasing.no_clause.dollars).toMatchObject({ planted: 30, credited: 0 })
  })

  it('uses the first flag on a line and ignores a repeat', () => {
    expect(s.flags).toBe(4)
  })
})

describe('dollar recall interval', () => {
  it('is the same on every run, and brackets the point estimate', () => {
    const per = [{ planted: 100, credited: 100 }, { planted: 200, credited: 100 }, { planted: 50, credited: 0 }, { planted: 0, credited: 0 }]
    const a = dollarRecall(per)
    expect(dollarRecall(per)).toEqual(a)
    expect(a.recall).toBeCloseTo(200 / 350, 10)
    expect(a.lo as number).toBeLessThanOrEqual(a.recall as number)
    expect(a.hi as number).toBeGreaterThanOrEqual(a.recall as number)
  })
  it('has no recall when nothing was planted', () => {
    expect(dollarRecall([{ planted: 0, credited: 0 }]).recall).toBeNull()
  })
})

describe('paired comparison', () => {
  it('pairs two arms by planted overcharge', () => {
    expect(paired(TRUTH, [flag('o1', 1), flag('o2', 1), flag('c1', 1)], [flag('o2', 1)])).toMatchObject({ both: 1, firstOnly: 1, secondOnly: 0, neither: 1, p: 1 })
  })
})

describe('the floor arm', () => {
  it('flags a line priced above list and nothing else, and knows no contract', () => {
    const input: ArmInput = {
      contractId: 'C1',
      supplier: { id: 'S', name: 'S', location: '' },
      documents: [],
      invoices: [{ id: 'I', supplierId: 'S', date: '2026-01-01', lines: [
        { id: 'L1', itemId: 'A', description: 'a', quantity: 10, uom: 'each', unitPrice: 5.5, extended: 55 },
        { id: 'L2', itemId: 'A', description: 'a', quantity: 10, uom: 'each', unitPrice: 5, extended: 50 },
        { id: 'L3', itemId: 'FREIGHT', description: 'f', quantity: 1, uom: 'each', unitPrice: 500, extended: 500 }
      ] }]
    }
    expect(floor([input], [{ id: 'A', name: 'a', category: 'x', listPrice: 5 }]).map((f) => `${f.lineId} ${f.overchargeDollars}`)).toEqual(['L1 5'])
  })
})
