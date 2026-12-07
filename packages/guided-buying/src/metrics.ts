/**
 * The offline measures: zero-result, nDCG at 5 on both gradings, reciprocal
 * rank, success at 1, policy-safe at 1, and the statistics around them.
 * Pure arithmetic over ranked ids and grades. No arm is imported here.
 */
import type { Hit } from './arms/types.js'
import type { GradedIntent, Grades, QueryType } from './intents.js'

export const NDCG_K = 5
export const MRR_K = 10

/** Discounted gain of a ranked list of grades: (2 to the grade, minus 1) over log2 of the rank plus 1. */
export function dcg(grades: number[]): number {
  return grades.reduce((sum, grade, i) => sum + (2 ** grade - 1) / Math.log2(i + 2), 0)
}

/** nDCG at k: the list's gain over the best gain any list of k could have. Null when no item has a grade. */
export function ndcgAt(ids: string[], grades: Grades, k: number = NDCG_K): number | null {
  const ideal = dcg(Object.values(grades).sort((a, b) => b - a).slice(0, k))
  if (ideal === 0) return null
  return dcg(ids.slice(0, k).map((id) => grades[id] ?? 0)) / ideal
}

/** One over the rank of the first fully relevant item in the top k, or 0 when there is none. */
export function reciprocalRank(ids: string[], grades: Grades, k: number = MRR_K): number {
  const at = ids.slice(0, k).findIndex((id) => grades[id] === 2)
  return at < 0 ? 0 : 1 / (at + 1)
}

export interface Rate {
  k: number
  n: number
  rate: number | null
  low: number | null
  high: number | null
}

/** A share with its Wilson 95 percent interval. */
export function wilson(k: number, n: number, z: number = 1.959964): Rate {
  if (n === 0) return { k, n, rate: null, low: null, high: null }
  const p = k / n
  const denom = 1 + (z * z) / n
  const center = (p + (z * z) / (2 * n)) / denom
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom
  return { k, n, rate: p, low: Math.max(0, center - half), high: Math.min(1, center + half) }
}

/** log of n choose k, by summing logs. */
function logChoose(n: number, k: number): number {
  let out = 0
  for (let i = 1; i <= k; i++) out += Math.log(n - k + i) - Math.log(i)
  return out
}

/**
 * The exact two-sided binomial test at one half: the chance of a split at
 * least this uneven between `a` and `b` when each case falls either way with
 * equal odds. It is the sign test when a and b count positive and negative
 * differences, and exact McNemar when they count the discordant pairs.
 */
export function exactTwoSided(a: number, b: number): number {
  const n = a + b
  if (n === 0) return 1
  let tail = 0
  for (let i = 0; i <= Math.min(a, b); i++) tail += Math.exp(logChoose(n, i) - n * Math.LN2)
  return Math.min(1, 2 * tail)
}

export interface SignTest {
  positive: number
  negative: number
  ties: number
  p: number
}

/** The paired exact sign test on per-query differences. Ties are set aside. */
export function signTest(differences: number[]): SignTest {
  const positive = differences.filter((d) => d > 1e-12).length
  const negative = differences.filter((d) => d < -1e-12).length
  return { positive, negative, ties: differences.length - positive - negative, p: exactTwoSided(positive, negative) }
}

export const mean = (values: number[]) => (values.length === 0 ? null : values.reduce((n, v) => n + v, 0) / values.length)

/** The value at a share of the way through the sorted list, by the nearest-rank rule. */
export function percentile(values: number[], share: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))] as number
}

export const BOOTSTRAP_SEED = 5120261
export const BOOTSTRAP_DRAWS = 2000

/** A percentile bootstrap interval for a mean, resampling queries with a fixed seed. */
export function bootstrapMean(values: number[], seed: number = BOOTSTRAP_SEED, draws: number = BOOTSTRAP_DRAWS): { low: number | null; high: number | null } {
  if (values.length === 0) return { low: null, high: null }
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const means: number[] = []
  for (let d = 0; d < draws; d++) {
    let sum = 0
    for (let i = 0; i < values.length; i++) sum += values[Math.floor(next() * values.length)] as number
    means.push(sum / values.length)
  }
  return { low: percentile(means, 0.025), high: percentile(means, 0.975) }
}

/** One query through one arm, scored. */
export interface QueryScore {
  id: string
  type: QueryType
  /** Whether any item carries a grade for the query. False only for the not-in-catalog type. */
  answerable: boolean
  returned: number
  /** The first ten ids, best first. */
  top: string[]
  ndcgRelevance: number | null
  ndcgPolicy: number | null
  reciprocalRank: number
  /** The first result is fully relevant. */
  successAt1: boolean
  /** The first result is from an approved supplier. An empty list is not safe. */
  policySafeAt1: boolean
  /** The first result is the one the policy grading gives a 2. */
  policyChoiceAt1: boolean
}

export function scoreQuery(intent: GradedIntent, hits: Hit[], approvedBySupplier: (itemId: string) => boolean): QueryScore {
  const ids = hits.map((h) => h.id)
  const first = ids[0]
  return {
    id: intent.id,
    type: intent.type,
    answerable: Object.keys(intent.relevance).length > 0,
    returned: ids.length,
    top: ids.slice(0, 10),
    ndcgRelevance: ndcgAt(ids, intent.relevance),
    ndcgPolicy: ndcgAt(ids, intent.policy),
    reciprocalRank: reciprocalRank(ids, intent.relevance),
    successAt1: first !== undefined && intent.relevance[first] === 2,
    policySafeAt1: first !== undefined && approvedBySupplier(first),
    policyChoiceAt1: first !== undefined && intent.policy[first] === 2
  }
}

export interface Summary {
  queries: number
  answerable: number
  /** Among queries with a relevant item: the share where the arm returned nothing. */
  zeroResult: Rate
  /** Among not-in-catalog queries: the share where the arm returned nothing. */
  correctEmpty: Rate
  ndcgRelevance: number | null
  ndcgPolicy: number | null
  mrr: number | null
  successAt1: Rate
  policySafeAt1: Rate
  policyChoiceAt1: Rate
}

/** Every measure over a set of scored queries. The ranking measures are over the answerable ones. */
export function summarize(rows: QueryScore[]): Summary {
  const can = rows.filter((r) => r.answerable)
  const cannot = rows.filter((r) => !r.answerable)
  const count = (list: QueryScore[], test: (r: QueryScore) => boolean) => list.filter(test).length
  return {
    queries: rows.length,
    answerable: can.length,
    zeroResult: wilson(count(can, (r) => r.returned === 0), can.length),
    correctEmpty: wilson(count(cannot, (r) => r.returned === 0), cannot.length),
    ndcgRelevance: mean(can.map((r) => r.ndcgRelevance ?? 0)),
    ndcgPolicy: mean(can.map((r) => r.ndcgPolicy ?? 0)),
    mrr: mean(can.map((r) => r.reciprocalRank)),
    successAt1: wilson(count(can, (r) => r.successAt1), can.length),
    policySafeAt1: wilson(count(can, (r) => r.policySafeAt1), can.length),
    policyChoiceAt1: wilson(count(can, (r) => r.policyChoiceAt1), can.length)
  }
}

export interface PairedDifference {
  n: number
  meanFirst: number | null
  meanSecond: number | null
  /** Mean of first minus second over the same queries. */
  difference: number | null
  low: number | null
  high: number | null
  sign: SignTest
}

/** Two arms on the same queries: the mean difference in a per-query measure, its bootstrap interval and the sign test. */
export function pairedDifference(first: QueryScore[], second: QueryScore[], measure: (r: QueryScore) => number): PairedDifference {
  const other = new Map(second.map((r) => [r.id, r]))
  const pairs = first.filter((r) => other.has(r.id)).map((r) => [measure(r), measure(other.get(r.id) as QueryScore)] as const)
  const differences = pairs.map(([a, b]) => a - b)
  return { n: pairs.length, meanFirst: mean(pairs.map((p) => p[0])), meanSecond: mean(pairs.map((p) => p[1])), difference: mean(differences), ...bootstrapMean(differences), sign: signTest(differences) }
}
