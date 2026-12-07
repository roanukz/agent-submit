/**
 * Scoring. One scorer reads every arm's findings against the truth.
 *
 * Definitions, fixed before the test run and repeated in eval/prereg.yaml:
 *  - A planted overcharge is caught when the arm flags its line id.
 *  - Dollars credited are the smaller of the claimed and the true overcharge.
 *    Anything claimed above the truth is phantom dollars, reported separately.
 *  - A false flag is a flag on a clean line or a decoy.
 *  - A gap line passes when the arm claims zero dollars on it.
 *  - Every rate carries a Wilson 95 percent interval. Dollar recall is a ratio
 *    of sums, not a rate, so its interval is a bootstrap over contracts.
 *  - Paired comparisons use the exact McNemar test, two-sided.
 */
import { DECOY_TYPES, GAP_KINDS, OVERCHARGE_TYPES, round2, type DecoyType, type Finding, type GapKind, type OverchargeType, type TruthLine } from './terms.js'
import { mulberry32 } from './world.js'

export interface Rate {
  k: number
  n: number
  /** k over n, or null when n is zero. */
  rate: number | null
  lo: number | null
  hi: number | null
}

const Z95 = 1.959963984540054

/** Wilson score interval for k successes in n trials. */
export function wilson(k: number, n: number, z = Z95): Rate {
  if (n === 0) return { k, n, rate: null, lo: null, hi: null }
  const p = k / n
  const z2 = z * z
  const center = (p + z2 / (2 * n)) / (1 + z2 / n)
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n)
  return { k, n, rate: p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) }
}

/** Exact two-sided McNemar test on the discordant pairs: b where only the first caught, c where only the second did. */
export function mcnemarExact(b: number, c: number): number {
  const n = b + c
  if (n === 0) return 1
  let tail = 0
  let term = Math.pow(0.5, n)
  for (let i = 0; i <= Math.min(b, c); i++) {
    tail += term
    term = (term * (n - i)) / (i + 1)
  }
  return Math.min(1, 2 * tail)
}

export interface DollarRecall {
  planted: number
  credited: number
  /** credited over planted, or null when nothing was planted. */
  recall: number | null
  /** 95 percent percentile interval from resampling contracts with replacement. */
  lo: number | null
  hi: number | null
}

export const BOOTSTRAP_SEED = 20261201
export const BOOTSTRAP_DRAWS = 2000

/** Dollar recall with a cluster bootstrap: contracts are resampled, because one reading governs every line of a contract. */
export function dollarRecall(perContract: { planted: number; credited: number }[]): DollarRecall {
  const planted = round2(perContract.reduce((n, c) => n + c.planted, 0))
  const credited = round2(perContract.reduce((n, c) => n + c.credited, 0))
  if (planted === 0) return { planted, credited, recall: null, lo: null, hi: null }
  const next = mulberry32(BOOTSTRAP_SEED)
  const draws: number[] = []
  for (let d = 0; d < BOOTSTRAP_DRAWS; d++) {
    let p = 0
    let c = 0
    for (let i = 0; i < perContract.length; i++) {
      const pick = perContract[Math.floor(next() * perContract.length)] as { planted: number; credited: number }
      p += pick.planted
      c += pick.credited
    }
    if (p > 0) draws.push(c / p)
  }
  draws.sort((x, y) => x - y)
  const at = (q: number) => draws[Math.min(draws.length - 1, Math.max(0, Math.round(q * (draws.length - 1))))] as number
  return { planted, credited, recall: credited / planted, lo: at(0.025), hi: at(0.975) }
}

export interface Slice {
  count: Rate
  dollars: DollarRecall
}

export type Phrasing = 'seen' | 'test_only' | 'no_clause'

export interface ArmScore {
  lines: number
  flags: number
  abstains: number
  reviews: number
  /** All planted overcharges: how many caught, and how many of their dollars credited. */
  overall: Slice
  byType: Record<OverchargeType, Slice>
  byPhrasing: Record<Phrasing, Slice>
  falseFlags: { all: Rate; clean: Rate; decoy: Rate; byDecoyType: Record<DecoyType, Rate> }
  gaps: { zeroClaimed: Rate; byKind: Record<GapKind, Rate> }
  /** Dollars claimed in total, and the part of them the truth does not support. */
  claimedDollars: number
  phantomDollars: { total: number; aboveTruthOnCaught: number; onFalseFlags: number; onGapLines: number }
}

/** One flag per line at most: the first flag an arm raised on a line is the one that counts. */
export function flagsByLine(findings: Finding[]): Map<string, Finding> {
  const out = new Map<string, Finding>()
  for (const f of findings) if (f.status === 'flag' && !out.has(f.lineId)) out.set(f.lineId, f)
  return out
}

function phrasingOf(t: TruthLine): Phrasing {
  if (t.family === null) return 'no_clause'
  return t.heldOutFamily ? 'test_only' : 'seen'
}

function slice(planted: TruthLine[], flags: Map<string, Finding>, contracts: string[]): Slice {
  const caught = planted.filter((t) => flags.has(t.lineId))
  const credit = (t: TruthLine) => Math.min(Math.max(0, flags.get(t.lineId)?.overchargeDollars ?? 0), t.dollars)
  const perContract = contracts.map((id) => {
    const mine = planted.filter((t) => t.contractId === id)
    return { planted: mine.reduce((n, t) => n + t.dollars, 0), credited: mine.reduce((n, t) => n + credit(t), 0) }
  })
  return { count: wilson(caught.length, planted.length), dollars: dollarRecall(perContract) }
}

export function scoreArm(truth: TruthLine[], findings: Finding[]): ArmScore {
  const flags = flagsByLine(findings)
  const contracts = [...new Set(truth.map((t) => t.contractId))].sort()
  const of = (label: TruthLine['label']) => truth.filter((t) => t.label === label)
  const planted = of('overcharge')
  const flagged = (lines: TruthLine[]) => lines.filter((t) => flags.has(t.lineId)).length
  const claimed = (t: TruthLine) => Math.max(0, flags.get(t.lineId)?.overchargeDollars ?? 0)
  const sum = (lines: TruthLine[], f: (t: TruthLine) => number) => round2(lines.reduce((n, t) => n + f(t), 0))

  const clean = of('clean')
  const decoy = of('decoy')
  const gap = of('gap')
  const aboveTruth = sum(planted, (t) => Math.max(0, claimed(t) - t.dollars))
  const onFalseFlags = sum([...clean, ...decoy], claimed)
  const onGapLines = sum(gap, claimed)

  return {
    lines: truth.length,
    flags: flags.size,
    abstains: findings.filter((f) => f.status === 'abstain').length,
    reviews: findings.filter((f) => f.status === 'review').length,
    overall: slice(planted, flags, contracts),
    byType: Object.fromEntries(OVERCHARGE_TYPES.map((type) => [type, slice(planted.filter((t) => t.overchargeType === type), flags, contracts)])) as Record<OverchargeType, Slice>,
    byPhrasing: Object.fromEntries((['seen', 'test_only', 'no_clause'] as Phrasing[]).map((p) => [p, slice(planted.filter((t) => phrasingOf(t) === p), flags, contracts)])) as Record<Phrasing, Slice>,
    falseFlags: {
      all: wilson(flagged([...clean, ...decoy]), clean.length + decoy.length),
      clean: wilson(flagged(clean), clean.length),
      decoy: wilson(flagged(decoy), decoy.length),
      byDecoyType: Object.fromEntries(DECOY_TYPES.map((type) => [type, wilson(flagged(decoy.filter((t) => t.decoyType === type)), decoy.filter((t) => t.decoyType === type).length)])) as Record<DecoyType, Rate>
    },
    gaps: {
      zeroClaimed: wilson(gap.filter((t) => claimed(t) === 0).length, gap.length),
      byKind: Object.fromEntries(GAP_KINDS.map((kind) => [kind, wilson(gap.filter((t) => t.gapKind === kind && claimed(t) === 0).length, gap.filter((t) => t.gapKind === kind).length)])) as Record<GapKind, Rate>
    },
    claimedDollars: round2([...flags.values()].reduce((n, f) => n + Math.max(0, f.overchargeDollars), 0)),
    phantomDollars: { total: round2(aboveTruth + onFalseFlags + onGapLines), aboveTruthOnCaught: aboveTruth, onFalseFlags, onGapLines }
  }
}

export interface Paired {
  /** Planted overcharges caught by both, by the first only, by the second only, by neither. */
  both: number
  firstOnly: number
  secondOnly: number
  neither: number
  /** Exact McNemar, two-sided. */
  p: number
}

/** Pair two arms by planted overcharge and test whether one catches more than the other. */
export function paired(truth: TruthLine[], first: Finding[], second: Finding[]): Paired {
  const a = flagsByLine(first)
  const b = flagsByLine(second)
  const out = { both: 0, firstOnly: 0, secondOnly: 0, neither: 0 }
  for (const t of truth.filter((x) => x.label === 'overcharge')) {
    const inA = a.has(t.lineId)
    const inB = b.has(t.lineId)
    if (inA && inB) out.both++
    else if (inA) out.firstOnly++
    else if (inB) out.secondOnly++
    else out.neither++
  }
  return { ...out, p: mcnemarExact(out.firstOnly, out.secondOnly) }
}
