/**
 * Scoring: what counts as a catch and as a false alarm, the intervals, and the
 * paired test. Pure arithmetic over recorded rows. No model and no detector is
 * imported here.
 */
import type { Flag } from './arms/types.js'

/** One message through one arm, as the runner records it. */
export interface Row {
  /** A planted item's id, or a real message's id. */
  id: string
  type: 'real' | 'false' | 'decoy'
  /** The arm raised at least one contradiction on the message. */
  flagged: boolean
  /** For a planted item: at least one contradiction quotes words that overlap the planted words. */
  onPlanted: boolean
  flags: Flag[]
  claims: number
  quoteMisses: number
  unreadable: number
  /** The model's answer was unusable twice, and the message was scored as no contradiction. */
  unusable: boolean
  costUsd: number
  ms: number
  /** Extract arm only: the claims as the model returned them, before the quote check. */
  raw?: unknown[]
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

/** log of n choose k, by summing logs, so large counts do not overflow. */
function logChoose(n: number, k: number): number {
  let out = 0
  for (let i = 1; i <= k; i++) out += Math.log(n - k + i) - Math.log(i)
  return out
}

/**
 * Exact McNemar, two-sided. b and c are the discordant pairs: caught by the
 * first arm alone, and by the second alone. Under no difference each
 * discordant pair falls either way with probability one half.
 */
export function mcnemarExact(b: number, c: number): number {
  const n = b + c
  if (n === 0) return 1
  let tail = 0
  for (let i = 0; i <= Math.min(b, c); i++) tail += Math.exp(logChoose(n, i) - n * Math.LN2)
  return Math.min(1, 2 * tail)
}

export interface Paired {
  both: number
  firstOnly: number
  secondOnly: number
  neither: number
  p: number
}

/** Two arms over the same ids, paired. Only ids present in both are counted. */
export function paired(first: Map<string, boolean>, second: Map<string, boolean>): Paired {
  const out = { both: 0, firstOnly: 0, secondOnly: 0, neither: 0 }
  for (const [id, a] of first) {
    const b = second.get(id)
    if (b === undefined) continue
    if (a && b) out.both++
    else if (a) out.firstOnly++
    else if (b) out.secondOnly++
    else out.neither++
  }
  return { ...out, p: mcnemarExact(out.firstOnly, out.secondOnly) }
}

/** The share of rows that were flagged. On real messages and decoys, any flag anywhere in the message counts. */
export const flaggedRate = (rows: Row[]): Rate => wilson(rows.filter((r) => r.flagged).length, rows.length)

/**
 * The share of planted false claims that were caught. A planted claim is
 * caught when a contradiction points at the planted words. A contradiction
 * raised somewhere else in the same message is not a catch.
 */
export const caughtRate = (rows: Row[]): Rate => wilson(rows.filter((r) => r.onPlanted).length, rows.length)
