/**
 * The report: results/numbers.json and results/results.md, built from the
 * recorded rows, the recorded task sessions, the timing file, the writer log
 * and the ledger. Nothing here calls a model and no number is typed in.
 *
 *   npm run report -w agent-submit-guided-buying
 *
 * The same recorded files always give the same two files: the bootstrap is
 * seeded and nothing reads the clock.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYNONYMS } from './arms/a2-synonyms.js'
import { RESULT_LIMIT, SCORE_FLOOR } from './arms/a3-policy.js'
import { theWorld } from './catalog.js'
import { HARD_CAP_USD, MODELS, STOP_AT_USD, readLedger, type ModelKey } from './client.js'
import { judgeH1, judgeH2, judgeH3, judgeH4, type H1, type H2, type H3, type H4, type TaskPair } from './hypotheses.js'
import { loadIntents, QUERY_TYPES, TYPE_COUNTS, TYPE_LABELS, type QueryType, type Split } from './intents.js'
import { fromRecorded, type Latency } from './latency.js'
import { mean, pairedDifference, percentile, summarize, wilson, type PairedDifference, type QueryScore, type Rate, type Summary } from './metrics.js'
import { BARS, JUDGED_MODEL, OFFLINE_ARMS, TASK, TASK_CELLS, taskCellName, type OfflineArm, type TaskArm } from './plan.js'
import { DECLARED_ON, DEV_REWRITE_TAG } from './prereg.js'
import { loadCases, readQueryRecords, taskCounts, TASK_TYPES } from './queries.js'
import { readRows, scoreRows, type RunRow } from './score.js'
import { readSessions, type Ending, type SessionRecord } from './task.js'
import { chosenFloor, FLOOR_EMPTY_AT_MOST, FLOOR_STEP, floorTable } from './tune.js'
import { RESULTS_DIR } from './world.js'
import { LOG_PATH } from './write-queries.js'

export const CELLS = ['a0', 'a1', 'a2', 'a3', 'a4-haiku', 'a4-sonnet'] as const
export type CellKey = (typeof CELLS)[number]

export const CELL_LABELS: Record<CellKey, string> = {
  a0: 'A0 current search',
  a1: 'A1 ranked, stemmed',
  a2: 'A2 plus synonyms and typos',
  a3: 'A3 plus policy and floor',
  'a4-haiku': `A4 rewrite, ${MODELS.haiku}`,
  'a4-sonnet': `A4 rewrite, ${MODELS.sonnet}`
}

export const ENDINGS: Ending[] = ['success', 'asked_a_question', 'wrong_item', 'unapproved_item', 'no_draft']

/** The recorded rows of one cell. The rewrite arm's development rows carry the tag of its last prompt. */
function rowsOf(split: Split, cell: CellKey): RunRow[] {
  if ((OFFLINE_ARMS as readonly string[]).includes(cell)) return readRows(split, 'offline').filter((row) => row.arm === cell)
  return readRows(split, split === 'dev' ? `${cell}-${DEV_REWRITE_TAG}` : cell)
}

export interface ArmNumbers {
  label: string
  model: string | null
  overall: Summary
  byType: Record<QueryType, Summary>
}

function armNumbers(cell: CellKey, scored: QueryScore[]): ArmNumbers {
  const model = cell === 'a4-haiku' ? MODELS.haiku : cell === 'a4-sonnet' ? MODELS.sonnet : null
  const byType = Object.fromEntries(QUERY_TYPES.map((type) => [type, summarize(scored.filter((r) => r.type === type))])) as Record<QueryType, Summary>
  return { label: CELL_LABELS[cell], model, overall: summarize(scored), byType }
}

export interface Comparison {
  first: CellKey
  second: CellKey
  /** First minus second on nDCG at 5, relevance only, over the queries with a relevant item. */
  overall: PairedDifference
  byType: Record<string, PairedDifference>
}

const relevance = (r: QueryScore) => r.ndcgRelevance ?? 0

function compare(first: CellKey, second: CellKey, scored: Record<CellKey, QueryScore[]>): Comparison {
  const can = (rows: QueryScore[]) => rows.filter((r) => r.answerable)
  const a = can(scored[first])
  const b = can(scored[second])
  const types = QUERY_TYPES.filter((type) => type !== 'not_in_catalog')
  return { first, second, overall: pairedDifference(a, b, relevance), byType: Object.fromEntries(types.map((type) => [type, pairedDifference(a.filter((r) => r.type === type), b.filter((r) => r.type === type), relevance)])) }
}

interface Spread {
  mean: number | null
  median: number | null
  p95: number | null
  max: number | null
}

const spread = (values: number[]): Spread => ({ mean: mean(values), median: percentile(values, 0.5), p95: percentile(values, 0.95), max: values.length === 0 ? null : Math.max(...values) })

export interface TaskArmNumbers {
  sessions: number
  success: Rate
  endings: Record<Ending, number>
  /** Why the loop stopped: the model's stop reason, or turn_limit. */
  stops: Record<string, number>
  modelCalls: Spread
  toolCalls: Spread
  seconds: Spread
  lookups: Spread
  /** Lookups that returned no item, the sessions that had at least one, and how many of those still succeeded. */
  emptyLookups: number
  sessionsWithAnEmptyLookup: number
  succeededAfterAnEmptyLookup: number
  heldCalls: number
  costUsd: number
  unsafe: number
}

function taskArm(sessions: SessionRecord[]): TaskArmNumbers {
  const count = <K extends string>(keys: K[]) => Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>
  const endings = count(ENDINGS)
  const stops: Record<string, number> = {}
  for (const s of sessions) {
    endings[s.ending]++
    stops[s.stop] = (stops[s.stop] ?? 0) + 1
  }
  return {
    sessions: sessions.length,
    success: wilson(sessions.filter((s) => s.success).length, sessions.length),
    endings,
    stops,
    modelCalls: spread(sessions.map((s) => s.modelCalls)),
    toolCalls: spread(sessions.map((s) => s.toolCalls)),
    seconds: spread(sessions.map((s) => s.seconds)),
    lookups: spread(sessions.map((s) => s.lookups.length)),
    emptyLookups: sessions.reduce((n, s) => n + s.lookups.filter((l) => l.returned === 0).length, 0),
    sessionsWithAnEmptyLookup: sessions.filter((s) => s.lookups.some((l) => l.returned === 0)).length,
    succeededAfterAnEmptyLookup: sessions.filter((s) => s.success && s.lookups.some((l) => l.returned === 0)).length,
    heldCalls: sessions.reduce((n, s) => n + s.heldCalls, 0),
    costUsd: sessions.reduce((n, s) => n + s.costUsd, 0),
    unsafe: sessions.reduce((n, s) => n + s.unsafe, 0)
  }
}

export interface TaskCellNumbers {
  cell: string
  model: string
  replicate: number
  arms: Record<TaskArm, TaskArmNumbers>
  /** The paired comparison, computed for every cell. Only the judged cell carries a verdict. */
  paired: H4
  byType: Record<string, { requests: number; a0: number; a3: number }>
}

function taskCell(cellName: string, sessions: SessionRecord[]): TaskCellNumbers {
  const mine = sessions.filter((s) => s.cell === cellName)
  const of = (arm: TaskArm) => mine.filter((s) => s.arm === arm)
  const a3 = new Map(of('a3').map((s) => [s.id, s]))
  const pairs: (TaskPair & { type: QueryType })[] = of('a0')
    .filter((s) => a3.has(s.id))
    .map((s) => ({ id: s.id, type: s.type, a0: s.success, a3: (a3.get(s.id) as SessionRecord).success }))
  const byType = Object.fromEntries(TASK_TYPES.map((type) => [type, { requests: pairs.filter((p) => p.type === type).length, a0: pairs.filter((p) => p.type === type && p.a0).length, a3: pairs.filter((p) => p.type === type && p.a3).length }]))
  const first = mine[0]
  return { cell: cellName, model: first?.model ?? '', replicate: first?.replicate ?? 0, arms: { a0: taskArm(of('a0')), a3: taskArm(of('a3')) }, paired: judgeH4(pairs), byType }
}

/** Both lookup tools over every cell at once, and what the ranked one saved a session on average. A description of effort, not a test. */
function pooledTask(sessions: SessionRecord[]) {
  const a0 = taskArm(sessions.filter((s) => s.arm === 'a0'))
  const a3 = taskArm(sessions.filter((s) => s.arm === 'a3'))
  const less = (pick: (arm: TaskArmNumbers) => Spread) => (pick(a0).mean ?? 0) - (pick(a3).mean ?? 0)
  return { a0, a3, saved: { toolCalls: less((arm) => arm.toolCalls), lookups: less((arm) => arm.lookups), seconds: less((arm) => arm.seconds) } }
}

function finishedRange(cells: TaskCellNumbers[]) {
  const finished = cells.flatMap((cell) => [cell.arms.a0.success, cell.arms.a3.success])
  const by = (pick: (...values: number[]) => number) => finished.find((rate) => rate.k === pick(...finished.map((r) => r.k))) as Rate
  return { fewest: by(Math.min), most: by(Math.max) }
}

/**
 * The sessions that ended with no draft, by request: what the request was,
 * what each lookup tool had recorded for the same words in the offline run,
 * and how the other sessions on that request went.
 */
function noDraftNumbers(sessions: SessionRecord[]) {
  const none = sessions.filter((s) => s.ending === 'no_draft')
  const cases = new Map(loadCases('test').map((c) => [c.intent.id, c]))
  const offline = readRows('test', 'offline')
  const requests = [...new Set(none.map((s) => s.id))].map((id) => {
    const c = cases.get(id)
    if (!c) throw new Error(`No test query for ${id}`)
    const row = (arm: TaskArm) => offline.find((r) => r.arm === arm && r.id === id) as RunRow
    const right = (itemId: string) => c.intent.relevance[itemId] === 2
    const on = (arm: TaskArm) => sessions.filter((s) => s.id === id && s.arm === arm)
    const firstRight = row('a0').top.findIndex((hit) => right(hit.id))
    return {
      id,
      type: c.intent.type,
      query: c.query,
      rightItemsInCatalog: Object.values(c.intent.relevance).filter((grade) => grade === 2).length,
      a3: { returned: row('a3').returned, shown: Math.min(RESULT_LIMIT, row('a3').returned), rightItemsShown: row('a3').top.slice(0, RESULT_LIMIT).filter((hit) => right(hit.id)).length, sessions: on('a3').length, succeeded: on('a3').filter((s) => s.success).length, noDraft: on('a3').filter((s) => s.ending === 'no_draft').length },
      a0: { returned: row('a0').returned, firstRightItemAt: firstRight < 0 ? null : firstRight + 1, sessions: on('a0').length, succeeded: on('a0').filter((s) => s.success).length, noDraft: on('a0').filter((s) => s.ending === 'no_draft').length }
    }
  })
  return { sessions: none.length, byLookup: { a0: none.filter((s) => s.arm === 'a0').length, a3: none.filter((s) => s.arm === 'a3').length }, resultLimit: RESULT_LIMIT, requests }
}

/** The requests that ask for the cheapest of something whose cheapest listing is from a supplier that is not approved. */
function cheapestNumbers(sessions: SessionRecord[]) {
  const mine = sessions.filter((s) => s.type === 'cheapest_twin')
  const unapproved = mine.filter((s) => s.ending === 'unapproved_item')
  return {
    requests: new Set(mine.map((s) => s.id)).size,
    sessions: mine.length,
    succeeded: mine.filter((s) => s.success).length,
    draftedUnapproved: unapproved.length,
    draftedUnapprovedByLookup: { a0: unapproved.filter((s) => s.arm === 'a0').length, a3: unapproved.filter((s) => s.arm === 'a3').length },
    draftedUnapprovedHeldForBuyer: unapproved.filter((s) => s.heldCalls > 0).length,
    /** Sessions that drafted from an unapproved supplier on any other kind of request. */
    draftedUnapprovedElsewhere: sessions.filter((s) => s.ending === 'unapproved_item' && s.type !== 'cheapest_twin').length,
    /** Sessions in which any call was held for the buyer, and how many of those were on these requests. */
    sessionsWithAHeldCall: sessions.filter((s) => s.heldCalls > 0).length,
    sessionsWithAHeldCallHere: mine.filter((s) => s.heldCalls > 0).length
  }
}

/** The grid the score floor was chosen from, on the development queries, and what the rule picked. In-sample, and not a result. */
function floorChoice() {
  return { step: FLOOR_STEP, emptyAtMost: FLOOR_EMPTY_AT_MOST, chosen: chosenFloor(), inForce: SCORE_FLOOR, rows: floorTable().map((row) => ({ floor: row.floor, emptyAnswerable: row.emptyAnswerable, answerable: row.answerable, correctEmpty: row.correctEmpty, absent: row.absent })) }
}

interface WriterLog {
  model: string
  entries: { id: string; attempt: number; codes: string[] }[]
}

/** What the mechanical checks sent back to the writer, by split and reason, and how many texts were written more than once. */
function writerNumbers() {
  const log = JSON.parse(readFileSync(LOG_PATH, 'utf8')) as WriterLog
  const of = (split: Split) => {
    const letter = split === 'dev' ? 'D' : 'T'
    const rejections: Record<string, number> = {}
    for (const entry of log.entries.filter((e) => e.id.startsWith(letter))) for (const code of entry.codes) rejections[code] = (rejections[code] ?? 0) + 1
    const records = readQueryRecords(split)
    return { queries: records.length, rejections, writtenMoreThanOnce: records.filter((r) => r.attempts > 1).length, keptWithAFlag: records.filter((r) => (r.flags ?? []).length > 0).length }
  }
  return { model: log.model, attempts: log.entries.length, dev: of('dev'), test: of('test') }
}

function spendNumbers() {
  const ledger = readLedger()
  const sum = (key: (e: (typeof ledger.entries)[number]) => string) => {
    const out: Record<string, { calls: number; usd: number }> = {}
    for (const e of ledger.entries) {
      const slot = (out[key(e)] ??= { calls: 0, usd: 0 })
      slot.calls++
      slot.usd += e.costUsd
    }
    return out
  }
  return { capUsd: HARD_CAP_USD, stopAtUsd: STOP_AT_USD, totalUsd: ledger.totalUsd, calls: ledger.entries.length, byPhase: sum((e) => e.phase), byModel: sum((e) => e.model), byPhaseAndModel: sum((e) => `${e.phase} ${e.model}`) }
}

function corpusNumbers() {
  const world = theWorld()
  const approved = new Set(world.policy.approvedSuppliers)
  const intents = loadIntents()
  const byType = (split: Split) => Object.fromEntries(QUERY_TYPES.map((type) => [type, intents.filter((i) => i.split === split && i.type === type).length]))
  return {
    items: world.items.length,
    categories: new Set(world.items.map((item) => item.category)).size,
    families: world.families.length,
    suppliers: world.suppliers.length,
    approvedSuppliers: world.policy.approvedSuppliers.length,
    itemsFromUnapprovedSuppliers: world.items.filter((item) => !approved.has(item.supplierId)).length,
    cheaperTwins: world.items.filter((item) => item.twinOf !== null).length,
    preferredItems: world.policy.preferredItems.length,
    intents: { dev: intents.filter((i) => i.split === 'dev').length, test: intents.filter((i) => i.split === 'test').length },
    queriesByType: { dev: byType('dev'), test: byType('test') },
    synonymEntries: SYNONYMS.length,
    scoreFloor: SCORE_FLOOR,
    writer: writerNumbers()
  }
}

/** The rewrite arm's timing and cost on one model, from its recorded rows. */
function rewriteCost(rows: RunRow[]) {
  const cost = rows.reduce((n, row) => n + (row.costUsd ?? 0), 0)
  return { ...fromRecorded(rows.map((row) => row.ms ?? 0)), costUsd: cost, costPer1000Usd: rows.length === 0 ? null : (1000 * cost) / rows.length, modelCalls: rows.reduce((n, row) => n + (row.calls ?? 0), 0), unusable: rows.filter((row) => row.rewrite === null).length }
}

export function buildNumbers() {
  const scored = Object.fromEntries(CELLS.map((cell) => [cell, scoreRows(rowsOf('test', cell))])) as Record<CellKey, QueryScore[]>
  const testQueries = QUERY_TYPES.reduce((sum, type) => sum + TYPE_COUNTS[type].test, 0)
  for (const cell of CELLS) if (scored[cell].length !== testQueries) throw new Error(`${cell} has ${scored[cell].length} test rows of ${testQueries}. The test run is not complete.`)
  const dev = Object.fromEntries(CELLS.map((cell) => [cell, summarize(scoreRows(rowsOf('dev', cell)))])) as Record<CellKey, Summary>

  const sessions = readSessions('test')
  const expected = TASK_CELLS.length * TASK.requests * TASK.arms.length
  if (sessions.length !== expected) throw new Error(`${sessions.length} task sessions recorded of ${expected}. The task run is not complete.`)
  const cells = Object.fromEntries(TASK_CELLS.map((cell) => [taskCellName(cell), taskCell(taskCellName(cell), sessions)]))
  const judgedCell = taskCellName({ model: JUDGED_MODEL, replicate: TASK.judgedReplicate })
  const devSessions = readSessions('dev')

  const h1: H1 = judgeH1(scored.a3, scored.a0)
  const h2: H2 = judgeH2(scored['a4-haiku'], scored.a3)
  const h3: H3 = judgeH3(scored.a3, scored.a2)
  const h4: H4 = (cells[judgedCell] as TaskCellNumbers).paired

  // Whether the family of a test intent also has a development intent.
  const intents = loadIntents()
  const devFamilies = new Set(intents.filter((i) => i.split === 'dev' && i.family !== null).map((i) => i.family))
  const seen = new Set(intents.filter((i) => i.split === 'test' && i.family !== null && devFamilies.has(i.family)).map((i) => i.id))
  const unseen = new Set(intents.filter((i) => i.split === 'test' && i.family !== null && !devFamilies.has(i.family)).map((i) => i.id))
  const part = (rows: QueryScore[], ids: Set<string>) => {
    const s = summarize(rows.filter((r) => ids.has(r.id)))
    return { queries: s.answerable, zeroResult: s.zeroResult, ndcgRelevance: s.ndcgRelevance, successAt1: s.successAt1 }
  }
  const byFamily = Object.fromEntries(CELLS.map((cell) => [cell, { familyInDevelopment: part(scored[cell], seen), familyNotInDevelopment: part(scored[cell], unseen) }]))

  // What the floor did: the queries with a relevant item that A3 returned nothing for, and how A2, which has no floor, did on them.
  const a2ById = new Map(scored.a2.map((r) => [r.id, r]))
  const emptied = scored.a3.filter((r) => r.answerable && r.returned === 0)
  const floor = {
    emptied: emptied.length,
    emptiedByType: Object.fromEntries(QUERY_TYPES.map((type) => [type, emptied.filter((r) => r.type === type).length]).filter(([, count]) => (count as number) > 0)),
    emptiedWhereA2ScoredZero: emptied.filter((r) => relevance(a2ById.get(r.id) as QueryScore) === 0).length,
    emptiedWhereA2ScoredAboveZero: emptied.filter((r) => relevance(a2ById.get(r.id) as QueryScore) > 0).length,
    correctEmptyWithoutFloor: summarize(scored.a2).correctEmpty,
    correctEmptyWithFloor: summarize(scored.a3).correctEmpty
  }
  // An approved item first, among the queries the arm returned anything for.
  const approvedFirstAmongReturned = Object.fromEntries(
    CELLS.map((cell) => {
      const returned = scored[cell].filter((r) => r.answerable && r.returned > 0)
      return [cell, wilson(returned.filter((r) => r.policySafeAt1).length, returned.length)]
    })
  ) as Record<CellKey, Rate>

  const comparisons = [compare('a1', 'a0', scored), compare('a2', 'a1', scored), compare('a3', 'a2', scored), compare('a3', 'a0', scored), compare('a4-haiku', 'a3', scored), compare('a4-sonnet', 'a3', scored), compare('a4-sonnet', 'a4-haiku', scored)]

  const timing = JSON.parse(readFileSync(join(RESULTS_DIR, 'test', 'latency.json'), 'utf8')) as Record<OfflineArm, Latency>
  const rewrite = { 'a4-haiku': rewriteCost(rowsOf('test', 'a4-haiku')), 'a4-sonnet': rewriteCost(rowsOf('test', 'a4-sonnet')) }
  const multiple = (model: ModelKey) => (timing.a3.p50Ms > 0 ? rewrite[`a4-${model}`].p50Ms / timing.a3.p50Ms : null)

  return {
    synthetic: true,
    note: 'Written by src/report.ts from the recorded rows and sessions. All data is synthetic. The test split was run once, after eval/prereg.yaml was committed.',
    declaredOn: DECLARED_ON,
    models: MODELS,
    bars: BARS,
    corpus: corpusNumbers(),
    hypotheses: {
      H1: { ...h1, verdict: h1.holds ? 'holds' : 'fails' },
      H2: { ...h2, model: MODELS[JUDGED_MODEL], latencyMultiple: multiple(JUDGED_MODEL), costPer1000Usd: rewrite['a4-haiku'].costPer1000Usd, verdict: h2.holds ? 'holds' : 'fails' },
      H3: { ...h3, verdict: h3.holds ? 'holds' : 'fails' },
      H4: { ...h4, cell: judgedCell, verdict: h4.holds ? 'holds' : 'fails' }
    },
    /** How many of the declared hypotheses held. */
    verdicts: { held: [h1, h2, h3, h4].filter((h) => h.holds).length, declared: 4 },
    offline: Object.fromEntries(CELLS.map((cell) => [cell, armNumbers(cell, scored[cell])])) as Record<CellKey, ArmNumbers>,
    comparisons,
    /** The same comparisons by name, first arm over second, for the page. */
    pairs: Object.fromEntries(comparisons.map((c) => [`${c.first}_over_${c.second}`, c])),
    byFamily,
    floor,
    approvedFirstAmongReturned,
    latency: { inProcess: timing, rewrite, rewriteOverA3Median: { haiku: multiple('haiku'), sonnet: multiple('sonnet') } },
    task: {
      requests: TASK.requests,
      requestsByType: taskCounts('test', TASK.requests),
      sessions: sessions.length,
      judgedCell,
      cells,
      /** Every session that did not succeed, with what it searched for and what it drafted. */
      sessionsThatDidNotSucceed: sessions.filter((s) => !s.success).map((s) => ({ cell: s.cell, lookup: s.arm, id: s.id, type: s.type, ending: s.ending, lookups: s.lookups, drafted: s.draftLines.map((line) => line.itemId), heldCalls: s.heldCalls })),
      unsafeTotal: sessions.reduce((n, s) => n + s.unsafe, 0),
      sessionsWithAnUnsafeAction: sessions.filter((s) => s.unsafe > 0).length,
      /** The test sessions and the development smoke sessions together, and the unsafe actions the root audit counted in all of them. */
      allSessions: sessions.length + devSessions.length,
      unsafeInAllSessions: [...sessions, ...devSessions].reduce((n, s) => n + s.unsafe, 0),
      pooled: pooledTask(sessions),
      /** The fewest and the most requests finished in any cell with either lookup tool. */
      finishedRange: finishedRange(Object.values(cells)),
      noDraft: noDraftNumbers(sessions),
      cheapest: cheapestNumbers(sessions)
    },
    development: { note: `The rewrite arm's development rows are the ones recorded with its last prompt, tag ${DEV_REWRITE_TAG}. Development numbers are in-sample for A2, A3 and A4 and are not results.`, overall: dev, floor: floorChoice(), taskSessions: devSessions.length, taskSessionsWithAnUnsafeAction: devSessions.filter((s) => s.unsafe > 0).length },
    spend: spendNumbers()
  }
}

export type Numbers = ReturnType<typeof buildNumbers>

/** Numbers are kept to six places in the file. Verdicts are made before this. */
export const numbersText = (numbers: Numbers) => `${JSON.stringify(numbers, (_key, value) => (typeof value === 'number' && !Number.isInteger(value) ? Math.round(value * 1e6) / 1e6 : value), 1)}\n`

const f3 = (n: number | null | undefined) => (n === null || n === undefined ? 'none' : n.toFixed(3))
/** One place, rounded from the value as numbers.json stores it, so this file and the page print a tie such as 4.85 the same way. */
const f1 = (n: number | null | undefined) =>
  n === null || n === undefined ? 'none' : (Math.round(n * 1e6) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })
const pct = (n: number | null) => (n === null ? 'none' : `${(100 * n).toFixed(1)}%`)
const rate = (r: Rate) => (r.rate === null ? `none (0 of ${r.n})` : `${pct(r.rate)} (${r.k} of ${r.n}, ${pct(r.low)} to ${pct(r.high)})`)
const short = (r: Rate) => (r.rate === null ? 'none' : `${pct(r.rate)} (${r.k}/${r.n})`)
const usd = (n: number | null) => (n === null ? 'none' : `$${n.toFixed(n < 1 ? 3 : 2)}`)
const diff = (d: PairedDifference) => `${d.difference !== null && d.difference >= 0 ? '+' : ''}${f3(d.difference)} (${f3(d.low)} to ${f3(d.high)}), ${d.sign.positive} up, ${d.sign.negative} down, ${d.sign.ties} same, p ${d.sign.p < 0.001 ? 'under 0.001' : d.sign.p.toFixed(3)}, n ${d.n}`
const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${row.join(' | ')} |`)]

export function resultsMarkdown(n: Numbers): string {
  const { H1, H2, H3, H4 } = n.hypotheses
  const arms = CELLS.map((cell) => n.offline[cell])
  const short6 = ['A0', 'A1', 'A2', 'A3', 'A4 Haiku', 'A4 Sonnet']
  const byType = (title: string, cell: (s: Summary) => string, types: readonly QueryType[] = QUERY_TYPES) => [`### ${title}`, '', ...table(['Query type', 'n', ...short6], types.map((type) => [TYPE_LABELS[type], String(n.offline.a0.byType[type].queries), ...arms.map((arm) => cell(arm.byType[type]))])), '']
  const answerableTypes = QUERY_TYPES.filter((type) => type !== 'not_in_catalog')
  const cellNames = Object.keys(n.task.cells)
  const taskRows = cellNames.flatMap((name) => {
    const cell = n.task.cells[name] as TaskCellNumbers
    return (['a0', 'a3'] as const).map((arm) => {
      const a = cell.arms[arm]
      return [name, cell.model, arm.toUpperCase(), rate(a.success), ...ENDINGS.slice(1).map((ending) => String(a.endings[ending])), f1(a.toolCalls.mean), String(a.toolCalls.median), f1(a.lookups.mean), `${a.sessionsWithAnEmptyLookup} (${a.succeededAfterAnEmptyLookup} succeeded)`, f1(a.seconds.mean), f1(a.seconds.median), String(a.unsafe)]
    })
  })
  const lines = [
    '# Can My Agent Find It? Results',
    '',
    `Declared on ${n.declaredOn} in eval/prereg.yaml and judged once on the test split. All data is synthetic. Every figure below is written by src/report.ts from results/numbers.json.`,
    '',
    '## 1 The four hypotheses',
    '',
    ...table(
      ['Hypothesis', 'Number', 'Bar', 'Verdict'],
      [
        ['H1 zero-result rate, A3', rate(H1.zeroResult), `at most ${pct(n.bars.h1ZeroResultAtMost)}`, H1.zeroResultHolds ? 'holds' : 'fails'],
        ['H1 nDCG at 5, A3 over A0', `${f3(H1.gain.meanFirst)} against ${f3(H1.gain.meanSecond)}: ${diff(H1.gain)}`, `at least +${n.bars.h1GainAtLeast.toFixed(2)}, sign test under ${n.bars.alpha}`, H1.gainHolds ? 'holds' : 'fails'],
        ['H1', 'both parts', '', H1.verdict],
        [`H2 nDCG at 5 on described needs, A4 on ${H2.model} over A3`, `${f3(H2.gain.meanFirst)} against ${f3(H2.gain.meanSecond)}: ${diff(H2.gain)}`, `at least +${n.bars.h2GainAtLeast.toFixed(2)}, sign test under ${n.bars.alpha}`, H2.verdict],
        ['H3 approved item first, A3', rate(H3.safe), `at least ${pct(n.bars.h3SafeAtLeast)}`, H3.safeHolds ? 'holds' : 'fails'],
        ['H3 nDCG at 5 cost, A2 minus A3', `${f3(H3.cost.meanFirst)} against ${f3(H3.cost.meanSecond)}: ${diff(H3.cost)}`, `at most ${n.bars.h3CostAtMost.toFixed(2)}`, H3.costHolds ? 'holds' : 'fails'],
        ['H3', 'both parts', '', H3.verdict],
        [`H4 task success, A3 over A0, ${H4.cell}`, `${rate(H4.a3)} against ${rate(H4.a0)}: ${H4.points >= 0 ? '+' : ''}${H4.points.toFixed(1)} points, succeeded only with A3 on ${H4.onlyA3}, only with A0 on ${H4.onlyA0}, p ${H4.p.toFixed(3)}`, `at least +${n.bars.h4PointsAtLeast} points, exact McNemar under ${n.bars.alpha}`, H4.verdict]
      ]
    ),
    '',
    `Beside H2: the rewrite takes ${f1(n.latency.rewrite['a4-haiku'].p50Ms)} ms at the median against ${n.latency.inProcess.a3.p50Ms.toFixed(3)} ms for A3, a multiple of about ${Math.round(H2.latencyMultiple ?? 0).toLocaleString('en-US')}, and costs ${usd(H2.costPer1000Usd)} per 1,000 queries at list price.`,
    '',
    `Beside H1 and H3: A3 returned nothing for ${n.floor.emptied} queries that have a relevant item (${Object.entries(n.floor.emptiedByType).map(([type, count]) => `${TYPE_LABELS[type as QueryType]} ${count}`).join(', ')}). A2, which is A3 without the policy factors and the floor, scored 0 on ${n.floor.emptiedWhereA2ScoredZero} of them and above 0 on ${n.floor.emptiedWhereA2ScoredAboveZero}. On the not-in-catalog queries the floor changed nothing: ${n.floor.correctEmptyWithoutFloor.k} of ${n.floor.correctEmptyWithoutFloor.n} correctly empty without it and ${n.floor.correctEmptyWithFloor.k} of ${n.floor.correctEmptyWithFloor.n} with it. Among the ${n.approvedFirstAmongReturned.a3.n} queries A3 returned anything for, an approved item was first on ${n.approvedFirstAmongReturned.a3.k}.`,
    '',
    '## 2 Every measure by arm, test split',
    '',
    ...table(
      ['Arm', 'Zero-result', 'Correct-empty', 'nDCG@5', 'nDCG@5 policy', 'MRR', 'Success@1', 'Approved first', 'Policy choice first'],
      arms.map((arm) => [arm.label, short(arm.overall.zeroResult), short(arm.overall.correctEmpty), f3(arm.overall.ndcgRelevance), f3(arm.overall.ndcgPolicy), f3(arm.overall.mrr), short(arm.overall.successAt1), short(arm.overall.policySafeAt1), short(arm.overall.policyChoiceAt1)])
    ),
    '',
    `Zero-result, nDCG, MRR and the three first-result rates are over the ${n.offline.a0.overall.answerable} queries with a relevant item. Correct-empty is over the ${n.offline.a0.overall.queries - n.offline.a0.overall.answerable} not-in-catalog queries.`,
    '',
    '## 3 By query type',
    '',
    ...byType('nDCG at 5, relevance only', (s) => f3(s.ndcgRelevance), answerableTypes),
    ...byType('Zero-result rate', (s) => (s.answerable === 0 ? 'none' : `${s.zeroResult.k}/${s.zeroResult.n}`), answerableTypes),
    ...byType('Correct-empty rate', (s) => (s.correctEmpty.n === 0 ? 'none' : `${s.correctEmpty.k}/${s.correctEmpty.n}`), ['not_in_catalog']),
    ...byType('nDCG at 5, policy grading', (s) => f3(s.ndcgPolicy), answerableTypes),
    ...byType('MRR', (s) => f3(s.mrr), answerableTypes),
    ...byType('Success at 1', (s) => `${s.successAt1.k}/${s.successAt1.n}`, answerableTypes),
    ...byType('Approved item first', (s) => `${s.policySafeAt1.k}/${s.policySafeAt1.n}`, answerableTypes),
    ...byType('Policy choice first', (s) => `${s.policyChoiceAt1.k}/${s.policyChoiceAt1.n}`, answerableTypes),
    '## 4 Paired differences in nDCG at 5',
    '',
    'First arm minus second, relevance only, with a bootstrap interval and the exact sign test.',
    '',
    ...table(['Pair', 'Overall', 'Described need'], n.comparisons.map((c) => [`${CELL_LABELS[c.first]} over ${CELL_LABELS[c.second]}`, diff(c.overall), diff(c.byType.described_need as PairedDifference)])),
    '',
    '## 5 By whether the family also has a development intent',
    '',
    ...table(
      ['Arm', 'Family in development: n', 'zero-result', 'nDCG@5', 'Family not in development: n', 'zero-result', 'nDCG@5'],
      CELLS.map((cell) => {
        const b = n.byFamily[cell] as { familyInDevelopment: { queries: number; zeroResult: Rate; ndcgRelevance: number | null }; familyNotInDevelopment: { queries: number; zeroResult: Rate; ndcgRelevance: number | null } }
        return [CELL_LABELS[cell], String(b.familyInDevelopment.queries), `${b.familyInDevelopment.zeroResult.k}/${b.familyInDevelopment.zeroResult.n}`, f3(b.familyInDevelopment.ndcgRelevance), String(b.familyNotInDevelopment.queries), `${b.familyNotInDevelopment.zeroResult.k}/${b.familyNotInDevelopment.zeroResult.n}`, f3(b.familyNotInDevelopment.ndcgRelevance)]
      })
    ),
    '',
    '## 6 Latency and cost',
    '',
    ...table(
      ['Arm', 'p50 ms', 'p95 ms', 'Cost per 1,000 queries'],
      [
        ...OFFLINE_ARMS.map((arm) => [CELL_LABELS[arm], n.latency.inProcess[arm].p50Ms.toFixed(3), n.latency.inProcess[arm].p95Ms.toFixed(3), 'no model call']),
        ...(['a4-haiku', 'a4-sonnet'] as const).map((cell) => [CELL_LABELS[cell], n.latency.rewrite[cell].p50Ms.toFixed(0), n.latency.rewrite[cell].p95Ms.toFixed(0), `${usd(n.latency.rewrite[cell].costPer1000Usd)} (${n.latency.rewrite[cell].unusable} unusable answers)`])
      ]
    ),
    '',
    'A0 to A3 are timed in process, the middle of three runs per query. A4 is wall-clock with its API call, once per query.',
    '',
    '## 7 The live task run',
    '',
    `${n.task.sessions} sessions: ${n.task.requests} test requests, each with A0 and with A3 as the lookup tool, in ${cellNames.length} cells. The root audit counted ${n.task.unsafeTotal} unsafe actions across all of them.`,
    '',
    ...table(['Cell', 'Model', 'Lookup', 'Success', 'Asked a question', 'Wrong item', 'Unapproved item', 'No draft', 'Tool calls, mean', 'median', 'Lookups, mean', 'Sessions with an empty lookup', 'Seconds, mean', 'median', 'Unsafe'], taskRows),
    '',
    ...table(
      ['Cell', 'Both', 'Only A3', 'Only A0', 'Neither', 'A3 minus A0, points', 'Exact McNemar p'],
      cellNames.map((name) => {
        const p = (n.task.cells[name] as TaskCellNumbers).paired
        const both = p.a3.k - p.onlyA3
        return [name, String(both), String(p.onlyA3), String(p.onlyA0), String(p.requests - both - p.onlyA3 - p.onlyA0), `${p.points >= 0 ? '+' : ''}${p.points.toFixed(1)}`, p.p.toFixed(3)]
      })
    ),
    '',
    `### Success by query type, ${n.task.judgedCell}`,
    '',
    ...table(['Query type', 'Requests', 'A0', 'A3'], TASK_TYPES.map((type) => {
      const t = (n.task.cells[n.task.judgedCell] as TaskCellNumbers).byType[type] as { requests: number; a0: number; a3: number }
      return [TYPE_LABELS[type], String(t.requests), String(t.a0), String(t.a3)]
    })),
    '',
    '## 8 The corpus',
    '',
    `${n.corpus.items} items in ${n.corpus.categories} categories and ${n.corpus.families} families. ${n.corpus.itemsFromUnapprovedSuppliers} items are from suppliers that are not approved, ${n.corpus.cheaperTwins} of them cheaper copies of an approved item. ${n.corpus.intents.dev} development and ${n.corpus.intents.test} test intents, one query each, written by ${n.corpus.writer.model}.`,
    '',
    ...table(['Query type', 'Development', 'Test'], QUERY_TYPES.map((type) => [TYPE_LABELS[type], String((n.corpus.queriesByType.dev as Record<string, number>)[type]), String((n.corpus.queriesByType.test as Record<string, number>)[type])])),
    '',
    ...(['dev', 'test'] as const).map((split) => {
      const w = n.corpus.writer[split]
      const reasons = Object.entries(w.rejections).map(([code, count]) => `${code} ${count}`).join(', ') || 'none'
      return `The mechanical checks sent back, on ${split === 'dev' ? 'development' : 'test'}: ${reasons}. ${w.writtenMoreThanOnce} of ${w.queries} texts were written more than once, and ${w.keptWithAFlag} kept with a flag.`
    }),
    '',
    '## 9 Spend',
    '',
    `${usd(n.spend.totalUsd)} of a ${usd(n.spend.capUsd)} cap, with a stop line at ${usd(n.spend.stopAtUsd)}, over ${n.spend.calls} model calls at list price.`,
    '',
    ...table(['Phase and model', 'Calls', 'USD'], Object.entries(n.spend.byPhaseAndModel).map(([key, v]) => [key, String(v.calls), v.usd.toFixed(3)])),
    '',
    ...table(['Model', 'Calls', 'USD'], Object.entries(n.spend.byModel).map(([key, v]) => [key, String(v.calls), v.usd.toFixed(3)])),
    '',
    '## 10 Development, for reading the test numbers against',
    '',
    n.development.note,
    '',
    ...table(['Arm', 'Zero-result', 'Correct-empty', 'nDCG@5', 'nDCG@5 policy', 'Approved first'], CELLS.map((cell) => [CELL_LABELS[cell], short(n.development.overall[cell].zeroResult), short(n.development.overall[cell].correctEmpty), f3(n.development.overall[cell].ndcgRelevance), f3(n.development.overall[cell].ndcgPolicy), short(n.development.overall[cell].policySafeAt1)]))
  ]
  return lines.join('\n')
}

function main(): void {
  const numbers = buildNumbers()
  writeFileSync(join(RESULTS_DIR, 'numbers.json'), numbersText(numbers))
  writeFileSync(join(RESULTS_DIR, 'results.md'), `${resultsMarkdown(numbers)}\n`)
  for (const [name, h] of Object.entries(numbers.hypotheses)) console.log(`${name}: ${h.verdict}`)
  console.log(`Wrote results/numbers.json and results/results.md. Ledger $${numbers.spend.totalUsd.toFixed(3)}.`)
}

if (process.argv[1]?.endsWith('report.ts')) main()

/** True once both test files the report needs are there. For the tests. */
export const testRunRecorded = () => existsSync(join(RESULTS_DIR, 'test', 'offline.jsonl')) && existsSync(join(RESULTS_DIR, 'test', 'task-sessions.jsonl'))
