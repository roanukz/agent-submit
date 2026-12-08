/**
 * In-process timing for the arms that call no model: every query three
 * times, the middle time kept, then the median and the 95th percentile over
 * the queries. The index is built before the clock starts, as it would be
 * in a running service.
 */
import type { Arm, SearchWorld } from './arms/types.js'
import { percentile } from './metrics.js'

export const REPEATS = 3

export interface Latency {
  queries: number
  p50Ms: number
  p95Ms: number
}

const round = (ms: number) => Math.round(ms * 10000) / 10000

/** The middle of three timings of one query, in milliseconds. */
function timeOnce(arm: Arm, query: string, world: SearchWorld): number {
  const times: number[] = []
  for (let i = 0; i < REPEATS; i++) {
    const started = performance.now()
    arm(query, world)
    times.push(performance.now() - started)
  }
  return times.sort((a, b) => a - b)[Math.floor(REPEATS / 2)] as number
}

export function measure(arm: Arm, queries: string[], world: SearchWorld): Latency {
  // One pass that is not timed, so the index and any cache exist.
  for (const query of queries.slice(0, 5)) arm(query, world)
  const times = queries.map((query) => timeOnce(arm, query, world))
  return { queries: queries.length, p50Ms: round(percentile(times, 0.5) ?? 0), p95Ms: round(percentile(times, 0.95) ?? 0) }
}

/** The same two numbers from wall-clock times that were recorded once each, as the rewrite arm's are. */
export function fromRecorded(times: number[]): Latency {
  return { queries: times.length, p50Ms: round(percentile(times, 0.5) ?? 0), p95Ms: round(percentile(times, 0.95) ?? 0) }
}
