/**
 * The tuning tables, from the development queries only.
 *
 *   npm run tune -w agent-submit-guided-buying
 *
 * It prints what the policy factors and the score floor were chosen from,
 * so the choices in src/arms/a3-policy.ts can be checked against the rule
 * that made them. It reads the development split and never the test split.
 *
 * The floor rule: the highest floor, in steps of 0.05, at which at most
 * 2.5 percent of the development queries that have a relevant item come
 * back empty, with each query scored without the synonym entries it put in
 * the table itself. A query the table was built from would otherwise look
 * better covered than an unseen query will be.
 */
import { a2Synonyms } from './arms/a2-synonyms.js'
import { PREFERRED_FACTOR, rankWithPolicy, SCORE_FLOOR, searchWithPolicy, UNAPPROVED_FACTOR } from './arms/a3-policy.js'
import { answerable } from './intents.js'
import { scoreQuery, summarize } from './metrics.js'
import { loadCases } from './queries.js'
import { approvedLookup } from './score.js'
import { loadWorld } from './world.js'

export const FLOOR_STEP = 0.05
export const FLOOR_EMPTY_AT_MOST = 0.025

/** For each floor on the grid: how many answerable development queries come back empty, and how many not-in-catalog ones do. */
export function floorTable(): { floor: number; emptyAnswerable: number; answerable: number; correctEmpty: number; absent: number; ids: string[] }[] {
  const world = loadWorld()
  const rows = loadCases('dev').map((c) => ({ c, ...rankWithPolicy(c.query, world, { unapproved: UNAPPROVED_FACTOR, preferred: PREFERRED_FACTOR, floor: 0, without: c.intent.id }) }))
  const can = rows.filter((row) => answerable(row.c.intent))
  const cannot = rows.filter((row) => !answerable(row.c.intent))
  const out = []
  for (let step = 0; step <= 10; step++) {
    const floor = Math.round(step * FLOOR_STEP * 100) / 100
    const empty = (row: (typeof rows)[number]) => row.hits.length === 0 || row.covered < floor
    out.push({ floor, emptyAnswerable: can.filter(empty).length, answerable: can.length, correctEmpty: cannot.filter(empty).length, absent: cannot.length, ids: can.filter(empty).map((row) => row.c.intent.id) })
  }
  return out
}

/** The floor the rule picks. */
export function chosenFloor(): number {
  const allowed = floorTable().filter((row) => row.emptyAnswerable / row.answerable <= FLOOR_EMPTY_AT_MOST)
  return Math.max(...allowed.map((row) => row.floor))
}

function main(): void {
  const world = loadWorld()
  const cases = loadCases('dev')
  const approved = approvedLookup()
  const f = (n: number | null) => (n === null ? '-' : n.toFixed(3))
  const base = summarize(cases.map((c) => scoreQuery(c.intent, a2Synonyms(c.query, world), approved)))
  console.log('Policy factors, on development, with no floor. Cost is A2 minus A3 on the relevance-only grading.')
  console.log(`A2: nDCG@5 ${f(base.ndcgRelevance)}  policy ${f(base.ndcgPolicy)}  safe@1 ${f(base.policySafeAt1.rate)}  policy choice@1 ${f(base.policyChoiceAt1.rate)}`)
  for (const unapproved of [1, 0.95, 0.9, 0.8, 0.7, 0.5]) {
    for (const preferred of [1, 1.02, 1.05, 1.1, 1.2]) {
      const s = summarize(cases.map((c) => scoreQuery(c.intent, searchWithPolicy(c.query, world, { unapproved, preferred, floor: 0 }), approved)))
      const mark = unapproved === UNAPPROVED_FACTOR && preferred === PREFERRED_FACTOR ? '  <- chosen' : ''
      console.log(`unapproved ${unapproved}  preferred ${preferred}:  cost ${f((base.ndcgRelevance ?? 0) - (s.ndcgRelevance ?? 0))}  policy ${f(s.ndcgPolicy)}  safe@1 ${f(s.policySafeAt1.rate)}  policy choice@1 ${f(s.policyChoiceAt1.rate)}${mark}`)
    }
  }
  console.log('\nThe score floor, on development, each query scored without its own table entries.')
  for (const row of floorTable()) {
    const share = ((100 * row.emptyAnswerable) / row.answerable).toFixed(1)
    console.log(`floor ${row.floor.toFixed(2)}:  empty on ${row.emptyAnswerable} of ${row.answerable} with a relevant item (${share}%)  correct empty ${row.correctEmpty} of ${row.absent}  ${row.ids.join(' ')}`)
  }
  console.log(`The rule picks ${chosenFloor()}. src/arms/a3-policy.ts has ${SCORE_FLOOR}.`)
}

if (process.argv[1]?.endsWith('tune.ts')) main()
