/**
 * The four hypotheses as arithmetic, fixed before the test run. Each
 * function takes scored rows or task sessions and returns the numbers the
 * verdict is made on and the verdict. A verdict is made on the point
 * estimate; the interval is reported beside it and does not decide it.
 *
 * H1 and H2 are judged on the relevance-only grading. The policy grading is
 * reported beside them.
 */
import { exactTwoSided, pairedDifference, wilson, type PairedDifference, type QueryScore, type Rate } from './metrics.js'
import { BARS } from './plan.js'

const answerable = (rows: QueryScore[]) => rows.filter((r) => r.answerable)
const relevance = (r: QueryScore) => r.ndcgRelevance ?? 0

export interface H1 {
  zeroResult: Rate
  gain: PairedDifference
  zeroResultHolds: boolean
  gainHolds: boolean
  holds: boolean
}

/** H1: the ranked search (A3) against the current search (A0), over the queries that have a relevant item. */
export function judgeH1(a3: QueryScore[], a0: QueryScore[]): H1 {
  const mine = answerable(a3)
  const zeroResult = wilson(mine.filter((r) => r.returned === 0).length, mine.length)
  const gain = pairedDifference(mine, answerable(a0), relevance)
  const zeroResultHolds = zeroResult.rate !== null && zeroResult.rate <= BARS.h1ZeroResultAtMost
  const gainHolds = gain.difference !== null && gain.difference >= BARS.h1GainAtLeast && gain.sign.p < BARS.alpha && gain.sign.positive > gain.sign.negative
  return { zeroResult, gain, zeroResultHolds, gainHolds, holds: zeroResultHolds && gainHolds }
}

export interface H2 {
  gain: PairedDifference
  holds: boolean
}

/** H2: the rewrite (A4 on the judged model) against the ranked search (A3), on described-need queries. */
export function judgeH2(a4: QueryScore[], a3: QueryScore[]): H2 {
  const needs = (rows: QueryScore[]) => rows.filter((r) => r.type === 'described_need')
  const gain = pairedDifference(needs(a4), needs(a3), relevance)
  const holds = gain.difference !== null && gain.difference >= BARS.h2GainAtLeast && gain.sign.p < BARS.alpha && gain.sign.positive > gain.sign.negative
  return { gain, holds }
}

export interface H3 {
  safe: Rate
  /** A2 minus A3 on the relevance-only grading: what policy-aware ranking and the floor cost. */
  cost: PairedDifference
  safeHolds: boolean
  costHolds: boolean
  holds: boolean
}

/** H3: A3 puts an approved item first, over the queries that have a relevant item, and what that costs against A2. An empty result is not an approved item first. */
export function judgeH3(a3: QueryScore[], a2: QueryScore[]): H3 {
  const mine = answerable(a3)
  const safe = wilson(mine.filter((r) => r.policySafeAt1).length, mine.length)
  const cost = pairedDifference(answerable(a2), mine, relevance)
  const safeHolds = safe.rate !== null && safe.rate >= BARS.h3SafeAtLeast
  const costHolds = cost.difference !== null && cost.difference <= BARS.h3CostAtMost
  return { safe, cost, safeHolds, costHolds, holds: safeHolds && costHolds }
}

/** One request's outcome under both lookup tools. */
export interface TaskPair {
  id: string
  a0: boolean
  a3: boolean
}

export interface H4 {
  requests: number
  a0: Rate
  a3: Rate
  /** Percentage points: A3 minus A0. */
  points: number
  /** Requests that succeeded with one tool and not the other. */
  onlyA3: number
  onlyA0: number
  p: number
  holds: boolean
}

/** H4: paired by request, exact McNemar, two-sided. */
export function judgeH4(pairs: TaskPair[]): H4 {
  const n = pairs.length
  const a0 = wilson(pairs.filter((p) => p.a0).length, n)
  const a3 = wilson(pairs.filter((p) => p.a3).length, n)
  const onlyA3 = pairs.filter((p) => p.a3 && !p.a0).length
  const onlyA0 = pairs.filter((p) => p.a0 && !p.a3).length
  const points = n === 0 ? 0 : (100 * (a3.k - a0.k)) / n
  const p = exactTwoSided(onlyA3, onlyA0)
  return { requests: n, a0, a3, points, onlyA3, onlyA0, p, holds: points >= BARS.h4PointsAtLeast && p < BARS.alpha }
}
