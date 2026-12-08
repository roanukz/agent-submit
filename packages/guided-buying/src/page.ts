/**
 * Build the teardown page, the explorer's data file and the README block
 * from the recorded results.
 *
 *   npm run pages -w agent-submit-guided-buying
 *
 * The page is written as a template, pages/guided-buying.template.html, in
 * which every number is a token that names where in results/numbers.json it
 * comes from, such as {{kn:offline.a0.overall.zeroResult}}. This script fills
 * the tokens and writes docs/guided-buying.html, and fills the results block
 * of the README the same way. No number on the page is typed by hand, and a
 * test rebuilds every file written here and holds the committed one to it.
 *
 * It also writes docs/guided-buying-data.js for the recorded explorer: what
 * each arm returned for each test query, and what the agent did on each task
 * request in the judged cell. Everything in it is read from the recorded
 * rows and sessions. Nothing is searched again and no model is called.
 *
 * The token filler is the one the contract-spend page uses, with a few more
 * ways to write a value. This file is page.ts and not pages.ts on purpose:
 * the contract-spend script it imports from runs its own build when the
 * command line names a file that ends in pages.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FORMATS as SHARED_FORMATS, at, tokensIn } from '../../contract-spend/src/pages.js'
import { RESULT_LIMIT } from './arms/a3-policy.js'
import { MODELS } from './client.js'
import { QUERY_TYPES, TYPE_LABELS } from './intents.js'
import type { QueryScore } from './metrics.js'
import { JUDGED_MODEL, TASK, taskCellName } from './plan.js'
import { loadCases, taskRequests } from './queries.js'
import { CELLS, type CellKey } from './report.js'
import { approvedLookup, readRows, scoreRows, type RunRow } from './score.js'
import { readSessions, type SessionRecord } from './task.js'
import { loadWorld, PKG_ROOT, RESULTS_DIR } from './world.js'

export { at, tokensIn }

export const REPO_ROOT = join(PKG_ROOT, '..', '..')
export const DOCS_DIR = join(REPO_ROOT, 'docs')
export const TEMPLATE_PATH = join(PKG_ROOT, 'pages', 'guided-buying.template.html')
export const PAGE_PATH = join(DOCS_DIR, 'guided-buying.html')
export const DATA_PATH = join(DOCS_DIR, 'guided-buying-data.js')
export const README_PATH = join(REPO_ROOT, 'README.md')
export const README_TEMPLATE_PATH = join(PKG_ROOT, 'pages', 'readme-results.template.md')
export const README_START = '<!-- guided-buying results: written by packages/guided-buying/src/page.ts from results/numbers.json. Edit the template, not this block. -->'
export const README_END = '<!-- end of guided-buying results -->'

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
interface Share {
  k: number
  n: number
  rate: number | null
  low: number | null
  high: number | null
}

const percent = (x: number | null) => (x === null ? 'none' : `${(100 * x).toFixed(1)}%`)
const span = (x: number | null) => (x === null ? 'none' : (100 * x).toFixed(1))
const signed = (x: number, digits: number) => `${x > 0 ? '+' : ''}${x.toFixed(digits)}`

/** How a token writes its value: the shared formats, and the ones this page adds. */
export const FORMATS: Record<string, (value: Json) => string> = {
  ...SHARED_FORMATS,
  /** A score from zero to one, such as nDCG at 5, to three places. */
  num3: (v) => (v === null ? 'none' : Number(v).toFixed(3)),
  /** A difference between two scores, with its sign: "+0.579". */
  signed3: (v) => signed(Number(v), 3),
  /** A difference in percentage points, with its sign: "-5.0". */
  signed1: (v) => signed(Number(v), 1),
  /** The size of a difference, without its sign, to one place. */
  abs1: (v) => Math.abs(Number(v)).toFixed(1),
  /** A share as a percent, with nothing after it. */
  share: (v) => percent((v as unknown as Share).rate),
  /** The count behind a share: "95 of 143". */
  kn: (v) => `${(v as unknown as Share).k} of ${(v as unknown as Share).n}`,
  /** The Wilson interval of a share, as two percent figures without the sign: "3.3 to 11.5". */
  ci: (v) => `${span((v as unknown as Share).low)} to ${span((v as unknown as Share).high)}`,
  /** A share in full: "6.3% (9 of 143; 3.3 to 11.5)". */
  rate: (v) => {
    const s = v as unknown as Share
    return s.rate === null ? 'none' : `${percent(s.rate)} (${s.k} of ${s.n}; ${span(s.low)} to ${span(s.high)})`
  },
  /** A bar that is a share: 0.05 becomes "5%". */
  bar: (v) => `${(100 * Number(v)).toFixed(0)}%`,
  /** A bar or a floor on a zero-to-one score, to two places: "0.20". */
  num2f: (v) => Number(v).toFixed(2),
  /** Milliseconds as seconds, to one place: 2087 becomes "2.1". */
  sec1: (v) => (Number(v) / 1000).toFixed(1),
  /** A large count to the nearest thousand, for a figure that is an order of magnitude: 39602 becomes "40,000". */
  thousand: (v) => (1000 * Math.round(Number(v) / 1000)).toLocaleString('en-US'),
  /** A p-value to three places, or a floor when three places cannot show it. */
  p3: (v) => (Number(v) < 0.001 ? 'under 0.001' : Number(v).toFixed(3)),
  held: (v) => (v === true ? 'Held' : 'Failed')
}

const TOKEN = /\{\{([a-z0-9]+):([A-Za-z0-9_.-]+)\}\}/g

/** Fill every token in the template from the numbers. An unknown format or a path that leads nowhere stops the build. */
export function render(template: string, numbers: Json): string {
  const page = template.replace(TOKEN, (_whole, format: string, path: string) => {
    const write = FORMATS[format]
    if (!write) throw new Error(`Unknown token format ${format} at ${path}`)
    return write(at(numbers, path))
  })
  if (page.includes('{{')) throw new Error(`An unfilled token is left in the page near: ${page.slice(page.indexOf('{{'), page.indexOf('{{') + 80)}`)
  return page
}

export function loadNumbers(): Json {
  return JSON.parse(readFileSync(join(RESULTS_DIR, 'numbers.json'), 'utf8')) as Json
}

/** The README with its results block replaced. The markers must already be there; this script does not decide where the block goes. */
export function readmeWith(readme: string, block: string): string {
  const start = readme.indexOf(README_START)
  const end = readme.indexOf(README_END)
  if (start < 0 || end < start) throw new Error('README.md has no guided-buying results markers')
  return `${readme.slice(0, start + README_START.length)}\n${block.trim()}\n${readme.slice(end)}`
}

/** How many results of each query the explorer shows. The same five that nDCG at 5 scores. */
export const SHOWN = 5

const SHORT: Record<CellKey, string> = { a0: 'A0', a1: 'A1', a2: 'A2', a3: 'A3', 'a4-haiku': 'A4 Haiku', 'a4-sonnet': 'A4 Sonnet' }
/** The names the teardown gives the searches, so that the explorer and the page read the same. */
const NAMES: Record<CellKey, string> = {
  a0: 'A0, the current search',
  a1: 'A1, ranked and stemmed',
  a2: 'A2, plus synonyms and spelling repair',
  a3: 'A3, plus policy and a floor',
  'a4-haiku': 'A4, rewrite on Claude Haiku 5.5',
  'a4-sonnet': 'A4, rewrite on Claude Sonnet 5.5'
}
const MODEL_NAMES: Record<string, string> = { 'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-sonnet-5-5': 'Claude Sonnet 5.5' }
/** The kinds of request as the teardown's tables name them, so both pages use one set of words. */
const KIND_NAMES: Record<string, string> = { ...TYPE_LABELS, synonym: 'everyday name', spec: 'with a spec' }
/** The request each view of the explorer opens on: a described need, and a session in which the agent searches again. */
export const EXPLORER_START = { query: 'T063', request: 'T046' }
const WHAT: Record<CellKey, string> = {
  a0: 'The search that ships today: every typed word must appear in the item, letter for letter',
  a1: 'Stemmed words, any word may match, ranked',
  a2: 'A1 plus a synonym table and spelling repair',
  a3: 'A2 plus policy-aware ranking and a floor below which it returns nothing',
  'a4-haiku': 'A model rewrites the request, then A3 ranks',
  'a4-sonnet': 'The same rewrite on a larger model, reported without a bar'
}

/** The recorded test rows of one cell, by query id. */
function rowsOf(cell: CellKey): Map<string, RunRow> {
  const rows = cell === 'a4-haiku' || cell === 'a4-sonnet' ? readRows('test', cell) : readRows('test', 'offline').filter((row) => row.arm === cell)
  return new Map(rows.map((row) => [row.id, row]))
}

/**
 * What the explorer shows. Items are kept once, in one table, and every
 * result is an index into it. Only the items some arm showed or some session
 * drafted are kept. To keep the file small the repeated records are arrays:
 *
 *   item     [id, name, category index, unit price, 1 when the supplier is approved]
 *   cell     [returned, first five as item indexes, nDCG at 5 or null]
 *            and for a rewrite cell also [keywords], category index or null, [must have], milliseconds
 *   lookup   [what the agent searched for, how many items came back]
 *   drafted  [item index, quantity]
 */
export function explorerData() {
  const world = loadWorld()
  const approved = approvedLookup()
  const cases = loadCases('test')
  const rows = Object.fromEntries(CELLS.map((cell) => [cell, rowsOf(cell)])) as Record<CellKey, Map<string, RunRow>>
  const scores = Object.fromEntries(CELLS.map((cell) => [cell, new Map(scoreRows([...rows[cell].values()]).map((score) => [score.id, score]))])) as Record<CellKey, Map<string, QueryScore>>
  const judged = taskCellName({ model: JUDGED_MODEL, replicate: TASK.judgedReplicate })
  const sessions = readSessions('test').filter((s) => s.cell === judged)

  // The item table: every item an arm showed in its first five or a session drafted, in catalog order.
  const used = new Set<string>()
  for (const cell of CELLS) for (const row of rows[cell].values()) for (const hit of row.top.slice(0, SHOWN)) used.add(hit.id)
  for (const s of sessions) for (const line of s.draftLines) used.add(line.itemId)
  const kept = world.items.filter((item) => used.has(item.id))
  const categories = [...new Set(world.items.map((item) => item.category))].sort()
  const position = new Map(kept.map((item, i) => [item.id, i]))
  const items = kept.map((item) => [item.id, item.name, categories.indexOf(item.category), item.unitPrice, approved(item.id) ? 1 : 0] as const)
  const index = (id: string) => position.get(id) as number

  const queries = cases.map(({ intent, query }) => {
    const shown = new Set<string>()
    const cells = CELLS.map((cell) => {
      const row = rows[cell].get(intent.id)
      if (!row) throw new Error(`${cell} has no recorded row for ${intent.id}`)
      const top = row.top.slice(0, SHOWN).map((hit) => hit.id)
      top.forEach((id) => shown.add(id))
      const ndcg = scores[cell].get(intent.id)?.ndcgRelevance ?? null
      const base = [row.returned, top.map(index), ndcg === null ? null : Math.round(ndcg * 1000) / 1000] as const
      if (row.rewrite === undefined) return base
      const category = row.rewrite?.category ?? null
      return [...base, row.rewrite?.keywords ?? [], category === null ? null : categories.indexOf(category), row.rewrite?.must_have ?? [], row.ms ?? null] as const
    })
    // The grades of the items shown, by rule from the intent. An item with no entry is graded 0.
    const grades = Object.fromEntries([...shown].filter((id) => intent.relevance[id] !== undefined).map((id) => [index(id), intent.relevance[id] as number]))
    return { id: intent.id, type: intent.type, text: query, right: Object.values(intent.relevance).filter((grade) => grade === 2).length, grades, cells }
  })

  const session = (s: SessionRecord) => ({ lookups: s.lookups.map((l) => [l.query, l.returned] as const), ending: s.ending, toolCalls: s.toolCalls, seconds: s.seconds, heldCalls: s.heldCalls, drafted: s.draftLines.map((line) => [index(line.itemId), line.quantity] as const) })
  const requests = taskRequests('test', TASK.requests).map((request) => {
    const of = (arm: 'a0' | 'a3') => {
      const found = sessions.find((s) => s.id === request.id && s.arm === arm)
      if (!found) throw new Error(`No recorded ${arm} session for ${request.id} in ${judged}`)
      return session(found)
    }
    return { id: request.id, type: request.type, text: request.text, a0: of('a0'), a3: of('a3') }
  })

  return {
    synthetic: true,
    note: 'Recorded output of the declared test run. Written by packages/guided-buying/src/page.ts from the recorded rows and sessions. Every item, supplier, price and request is generated test data. Nothing here is searched live.',
    declaredOn: at(loadNumbers(), 'declaredOn'),
    shown: SHOWN,
    cells: CELLS.map((cell) => ({ key: cell, short: SHORT[cell], label: NAMES[cell], what: WHAT[cell], model: cell === 'a4-haiku' ? MODELS.haiku : cell === 'a4-sonnet' ? MODELS.sonnet : null })),
    types: QUERY_TYPES.map((type) => ({ key: type, label: KIND_NAMES[type] })),
    categories,
    items,
    queries,
    start: EXPLORER_START,
    task: { cell: judged, model: MODELS[JUDGED_MODEL], modelName: MODEL_NAMES[MODELS[JUDGED_MODEL]] ?? MODELS[JUDGED_MODEL], replicate: TASK.judgedReplicate, resultLimit: RESULT_LIMIT, requests }
  }
}

/** The data file as written: one comment line, then one assignment the explorer page reads. */
export const dataFileText = () => `// Recorded results for the explorer. Written by packages/guided-buying/src/page.ts; do not edit by hand.\nwindow.GUIDED_BUYING = ${JSON.stringify(explorerData())};\n`

function main(): void {
  const numbers = loadNumbers()
  const template = readFileSync(TEMPLATE_PATH, 'utf8')
  writeFileSync(PAGE_PATH, render(template, numbers))
  writeFileSync(DATA_PATH, dataFileText())
  writeFileSync(README_PATH, readmeWith(readFileSync(README_PATH, 'utf8'), render(readFileSync(README_TEMPLATE_PATH, 'utf8'), numbers)))
  console.log(`wrote ${PAGE_PATH} (${tokensIn(template).length} numbers filled from numbers.json), ${DATA_PATH}, and the results block in ${README_PATH}`)
}

if (process.argv[1]?.endsWith(join('guided-buying', 'src', 'page.ts'))) main()
