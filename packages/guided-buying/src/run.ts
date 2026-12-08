/**
 * The offline runner.
 *
 *   npm run dev -w agent-submit-guided-buying                       the four arms that call no model, on development
 *   npm run dev -w agent-submit-guided-buying -- --arm a4 --model haiku
 *   npm run test-run -w agent-submit-guided-buying                  the declared test run, once
 *
 * The four arms that call no model are run from nothing every time: they
 * are free and give the same rows. The rewrite arm appends one row per
 * query as it finishes, and a recorded query is never run again. An API
 * error stops the cell; the query runs when the cell resumes.
 *
 * The test split runs only against a committed preregistration whose pinned
 * hashes still match.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { a0Current } from './arms/a0-current.js'
import { a1Bm25 } from './arms/a1-bm25.js'
import { a2Synonyms } from './arms/a2-synonyms.js'
import { a3Policy } from './arms/a3-policy.js'
import { searchWithRewrite } from './arms/a4-rewrite.js'
import { ARM_LABELS, type Arm, type ArmName } from './arms/types.js'
import { assertRoomFor, BudgetStop, makeClient, MODELS, spentSoFar, verifyModels, type ModelKey } from './client.js'
import { QUERY_TYPES, TYPE_LABELS, type Split } from './intents.js'
import { fromRecorded, measure, type Latency } from './latency.js'
import { summarize, type QueryScore } from './metrics.js'
import { ESTIMATES, OFFLINE_ARMS, PINNED_FILES, REWRITE_MODELS, type OfflineArm } from './plan.js'
import { loadCases, type Case } from './queries.js'
import { readRows, rowsPath, scoreRows, toRow, type RunRow } from './score.js'
import { loadWorld, PKG_ROOT, RESULTS_DIR } from './world.js'

export const ARMS: Record<OfflineArm, Arm> = { a0: a0Current, a1: a1Bm25, a2: a2Synonyms, a3: a3Policy }

const sha256 = (path: string) => createHash('sha256').update(readFileSync(join(PKG_ROOT, path))).digest('hex')

/** The test split runs only against a committed preregistration whose pinned hashes still match. */
export function assertPreregistered(): void {
  const prereg = join(PKG_ROOT, 'eval', 'prereg.yaml')
  if (!existsSync(prereg)) throw new Error('eval/prereg.yaml does not exist. Write and commit the preregistration before the test run.')
  const git = (args: string[]) => execFileSync('git', args, { cwd: PKG_ROOT, encoding: 'utf8' }).trim()
  if (git(['status', '--porcelain', '--', 'eval/prereg.yaml']) !== '') throw new Error('eval/prereg.yaml is not committed, or has changed since it was.')
  if (git(['log', '--oneline', '-1', '--', 'eval/prereg.yaml']) === '') throw new Error('eval/prereg.yaml has never been committed.')
  const text = readFileSync(prereg, 'utf8')
  const stale = PINNED_FILES.filter((file) => !text.includes(`${file}: ${sha256(file)}`))
  if (stale.length > 0) throw new Error(`These files no longer match the hashes in eval/prereg.yaml: ${stale.join(', ')}`)
}

/** Run the four arms that call no model over every query, and write their rows. */
export function runOffline(split: Split, cases: Case[]): RunRow[] {
  const world = loadWorld()
  const rows = OFFLINE_ARMS.flatMap((arm) => cases.map((c) => toRow(arm, null, c.intent.id, ARMS[arm](c.query, world))))
  mkdirSync(join(RESULTS_DIR, split), { recursive: true })
  writeFileSync(rowsPath(split, 'offline'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
  return rows
}

/** Time the four arms that call no model, in process, and write the two percentiles for each. */
export function runLatency(split: Split, cases: Case[]): Record<OfflineArm, Latency> {
  const world = loadWorld()
  const queries = cases.map((c) => c.query)
  const out = Object.fromEntries(OFFLINE_ARMS.map((arm) => [arm, measure(ARMS[arm], queries, world)])) as Record<OfflineArm, Latency>
  writeFileSync(join(RESULTS_DIR, split, 'latency.json'), `${JSON.stringify(out, null, 2)}\n`)
  return out
}

/** The rewrite arm's cell name. A development run may carry a tag, so a changed prompt gets rows of its own. */
export const rewriteCell = (model: ModelKey, tag?: string) => `a4-${model}${tag ? `-${tag}` : ''}`

/** Run the rewrite arm on one model. One query at a time, so each recorded time is that query's own. */
export async function runRewrite(client: Anthropic, split: Split, model: ModelKey, cases: Case[], tag?: string): Promise<RunRow[]> {
  const world = loadWorld()
  const cell = rewriteCell(model, tag)
  const done = new Set(readRows(split, cell).map((row) => row.id))
  const todo = cases.filter((c) => !done.has(c.intent.id))
  if (todo.length > 0) assertRoomFor(todo.length * ESTIMATES.rewrite[model])
  mkdirSync(join(RESULTS_DIR, split), { recursive: true })
  for (const c of todo) {
    const result = await searchWithRewrite(client, MODELS[model], c.query, world, split === 'test' ? 'test-offline' : 'dev', `${cell} ${c.intent.id}`)
    const row: RunRow = { ...toRow('a4', MODELS[model], c.intent.id, result.hits), ms: Math.round(result.ms), costUsd: Math.round(result.costUsd * 1e6) / 1e6, calls: result.calls, rewrite: result.rewrite }
    appendFileSync(rowsPath(split, cell), `${JSON.stringify(row)}\n`)
  }
  return readRows(split, cell)
}

const f = (n: number | null | undefined, digits: number = 3) => (n === null || n === undefined ? '-' : n.toFixed(digits))

/** One line of numbers for a set of scored queries. */
function line(label: string, rows: QueryScore[]): string {
  const s = summarize(rows)
  return `${label.padEnd(36)} zero-result ${s.zeroResult.k}/${s.zeroResult.n}  correct-empty ${s.correctEmpty.k}/${s.correctEmpty.n}  nDCG@5 ${f(s.ndcgRelevance)}  policy ${f(s.ndcgPolicy)}  MRR ${f(s.mrr)}  success@1 ${f(s.successAt1.rate, 2)}  safe@1 ${f(s.policySafeAt1.rate, 2)}`
}

/** Print every measure for one arm, overall and by query type. */
export function printSummary(label: string, rows: RunRow[]): void {
  const scored = scoreRows(rows)
  console.log(line(label, scored))
  for (const type of QUERY_TYPES) console.log(line(`  ${TYPE_LABELS[type]}`, scored.filter((r) => r.type === type)))
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const get = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined)
  const split: Split = get('--split') === 'test' ? 'test' : 'dev'
  if (split === 'test') {
    if (!argv.includes('--declared')) throw new Error('The test split runs only as declared: every arm, every query, once. Use --declared.')
    assertPreregistered()
  }
  const cases = loadCases(split)
  const wanted = get('--arm')
  if (split === 'test' || wanted === undefined) {
    const rows = runOffline(split, cases)
    for (const arm of OFFLINE_ARMS) printSummary(ARM_LABELS[arm as ArmName], rows.filter((row) => row.arm === arm))
    const latency = runLatency(split, cases)
    for (const arm of OFFLINE_ARMS) console.log(`${ARM_LABELS[arm as ArmName].padEnd(36)} p50 ${latency[arm].p50Ms} ms  p95 ${latency[arm].p95Ms} ms`)
  }
  if (split === 'test' || wanted === 'a4') {
    const models: ModelKey[] = split === 'test' ? REWRITE_MODELS : [get('--model') === 'sonnet' ? 'sonnet' : 'haiku']
    const client = makeClient()
    await verifyModels(client, models.map((model) => MODELS[model]))
    for (const model of models) {
      const rows = await runRewrite(client, split, model, cases, split === 'dev' ? get('--tag') : undefined)
      printSummary(`${ARM_LABELS.a4} (${MODELS[model]})`, rows)
      const timing = fromRecorded(rows.map((row) => row.ms ?? 0))
      const cost = rows.reduce((n, row) => n + (row.costUsd ?? 0), 0)
      console.log(`${rewriteCell(model).padEnd(36)} p50 ${timing.p50Ms} ms  p95 ${timing.p95Ms} ms  $${((1000 * cost) / Math.max(1, rows.length)).toFixed(3)} per 1,000 queries  unusable ${rows.filter((row) => row.rewrite === null).length}`)
    }
    console.log(`Ledger $${spentSoFar().toFixed(3)}`)
  }
}

if (process.argv[1]?.endsWith('run.ts')) {
  main().catch((error) => {
    console.error(error instanceof BudgetStop ? error.message : error)
    process.exit(1)
  })
}
