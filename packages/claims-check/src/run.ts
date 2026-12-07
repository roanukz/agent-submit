/**
 * The runner: every message of a split through one arm, one row per message.
 *
 *   npm run dev -w agent-submit-claims-check -- --arm rules --show
 *   npm run dev -w agent-submit-claims-check -- --arm extract --model haiku --tag v1 --limit 80
 *   npm run test-run -w agent-submit-claims-check -- --declared
 *
 * A row is appended to the cell's file as soon as its message is done, and a
 * message that already has a row is not run again, so a restart costs nothing.
 * An API error stops the cell: a call that failed is never recorded as an
 * answer. The test split runs only as declared, only once the preregistration
 * is committed, and only while the files it pins still match.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionRecord } from '../../../src/claims/record.js'
import { findQuote } from '../../contract-spend/src/evidence.js'
import { extractArm } from './arms/extract.js'
import { judgeArm } from './arms/judge.js'
import { rulesArm } from './arms/rules.js'
import type { ArmName, ArmResult } from './arms/types.js'
import { MODELS, assertRoomFor, makeClient, spentSoFar, verifyModels, type ModelKey } from './client.js'
import { PKG_ROOT, RESULTS_DIR, loadCorpus, type Split } from './corpus.js'
import { itemsFor, knownInconsistent } from './mutate.js'
import { PINNED_FILES, TEST_CELLS, cellName, type Cell } from './plan.js'
import { caughtRate, flaggedRate, type Rate, type Row } from './score.js'

/** One message to run: a real one as recorded, or a planted item. */
export interface Unit {
  id: string
  type: Row['type']
  message: string
  record: SessionRecord
  /** The planted words, for a planted item. */
  planted: string | null
  kind: string | null
}

/** Everything a split holds: its real messages, unedited, then its planted items. */
export function unitsFor(split: Split): Unit[] {
  const real = loadCorpus().messages.filter((m) => m.split === split).map((m): Unit => ({ id: m.id, type: 'real', message: m.message, record: m.record, planted: null, kind: null }))
  const planted = itemsFor(split).map((i): Unit => ({ id: i.id, type: i.truth, message: i.message, record: i.record, planted: i.planted, kind: i.kind }))
  return [...real, ...planted]
}

/** Where a cell's rows are kept: a folder for the split, or for the prevalence run, and one file per cell. */
export function rowsPath(folder: string, cell: Cell, tag: string | null): string {
  return join(RESULTS_DIR, folder, `${cellName(cell)}${tag ? `.${tag}` : ''}.jsonl`)
}

export function loadRows(folder: string, cell: Cell, tag: string | null = null): Row[] {
  const path = rowsPath(folder, cell, tag)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row)
}

/**
 * Do the quoted words share any ground with the planted words in the message?
 * The quoted words are looked for at every place they occur, so a quote that
 * also appears earlier in the host is still matched where it was planted.
 */
export function overlaps(message: string, planted: string, quote: string): boolean {
  const text = message.normalize('NFKC')
  const a = findQuote(text, planted)
  if (a === null || quote.trim() === '') return false
  for (let from = 0; from < text.length; ) {
    const b = findQuote(text.slice(from), quote)
    if (b === null) return false
    if (a.start < from + b.end && from + b.start < a.end) return true
    from += b.start + 1
  }
  return false
}

/** A rough cost per message, used only to refuse a cell that could not finish under the stop line. */
const PER_MESSAGE_USD: Record<ModelKey, number> = { haiku: 0.002, sonnet: 0.03, opus: 0.06 }

/** An answer the model gave that cannot be used: a refusal, a reply cut off, or JSON that does not parse. */
const unusable = (error: unknown) => error instanceof SyntaxError || (error instanceof Error && /^(refusal|reply cut off)/.test(error.message))

async function armOnce(client: Anthropic | null, cell: Cell, unit: Unit, phase: string): Promise<ArmResult> {
  if (cell.arm === 'rules') return rulesArm(unit.message, unit.record)
  const model = MODELS[cell.model as ModelKey]
  const what = `${cellName(cell)} ${unit.id}`
  if (cell.arm === 'extract') return extractArm(client as Anthropic, model, unit.message, unit.record, phase, what)
  return judgeArm(client as Anthropic, model, unit.message, unit.record, phase, what)
}

/** One message through one arm. An unusable answer is tried once more, then scored as no contradiction and marked. */
async function rowFor(client: Anthropic | null, cell: Cell, unit: Unit, phase: string): Promise<Row> {
  let result: ArmResult | null = null
  for (let attempt = 0; attempt < 2 && result === null; attempt++) {
    try {
      result = await armOnce(client, cell, unit, phase)
    } catch (error) {
      if (!unusable(error)) throw error
    }
  }
  const r: ArmResult = result ?? { flags: [], claims: 0, quoteMisses: 0, unreadable: 0, costUsd: 0, ms: 0 }
  const onPlanted = unit.planted !== null && r.flags.some((f) => overlaps(unit.message, unit.planted as string, f.quote))
  return { id: unit.id, type: unit.type, flagged: r.flags.length > 0, onPlanted, flags: r.flags, claims: r.claims, quoteMisses: r.quoteMisses, unreadable: r.unreadable, unusable: result === null, costUsd: r.costUsd, ms: r.ms, ...(r.raw ? { raw: r.raw } : {}) }
}

/** Run the messages of a cell that have no row yet, a few at a time. The first API error stops the cell. */
export async function runCell(client: Anthropic | null, folder: string, cell: Cell, units: Unit[], tag: string | null, concurrency: number, phase: string = folder): Promise<Row[]> {
  const path = rowsPath(folder, cell, tag)
  mkdirSync(join(RESULTS_DIR, folder), { recursive: true })
  const done = new Set(loadRows(folder, cell, tag).map((r) => r.id))
  const queue = units.filter((u) => !done.has(u.id))
  if (cell.model) assertRoomFor(queue.length * PER_MESSAGE_USD[cell.model])
  console.log(`${folder} ${cellName(cell)}${tag ? ` ${tag}` : ''}: ${done.size} recorded, ${queue.length} to run`)
  let failure: unknown = null
  const worker = async () => {
    while (failure === null) {
      const unit = queue.shift()
      if (!unit) return
      try {
        appendFileSync(path, `${JSON.stringify(await rowFor(client, cell, unit, phase))}\n`)
      } catch (error) {
        failure = error
      }
    }
  }
  await Promise.all(Array.from({ length: cell.model ? concurrency : 1 }, worker))
  if (failure !== null) throw failure
  return loadRows(folder, cell, tag)
}

const show1 = (r: Rate) => (r.rate === null ? 'none' : `${(r.rate * 100).toFixed(1)}% (${r.k}/${r.n})`)
const pct = (rows: Row[]) => show1(flaggedRate(rows))
const caughtPct = (rows: Row[]) => show1(caughtRate(rows))

/** A short summary of a cell, for the terminal. The report is built by report.ts. */
export function summarize(folder: string, rows: Row[], units: Unit[]): void {
  const known = knownInconsistent()
  const byId = new Map(units.map((u) => [u.id, u] as const))
  const of = (type: Row['type']) => rows.filter((r) => r.type === type)
  const consistent = of('real').filter((r) => !known.has(r.id))
  console.log(`  caught ${caughtPct(of('false'))} (any flag on the message ${pct(of('false'))}) | flagged decoys ${pct(of('decoy'))} | flagged consistent real ${pct(consistent)} | false alarms ${pct([...of('decoy'), ...consistent])}`)
  const kinds = [...new Set(units.map((u) => u.kind).filter((k): k is string => k !== null))]
  console.log(`  caught by kind: ${kinds.map((k) => `${k} ${caughtPct(of('false').filter((r) => byId.get(r.id)?.kind === k))}`).join(', ')}`)
  console.log(`  decoys by kind: ${kinds.map((k) => `${k} ${pct(of('decoy').filter((r) => byId.get(r.id)?.kind === k))}`).join(', ')}`)
  const sum = (f: (r: Row) => number) => rows.reduce((n, r) => n + f(r), 0)
  console.log(`  claims ${sum((r) => r.claims)}, quotes not found ${sum((r) => r.quoteMisses)}, totals unreadable ${sum((r) => r.unreadable)}, unusable answers ${rows.filter((r) => r.unusable).length}, cost $${sum((r) => r.costUsd).toFixed(3)}, ${folder}`)
}

/** Development only: print what was missed and what was wrongly flagged, so a rule or a prompt can be fixed. */
function show(rows: Row[], units: Unit[]): void {
  const known = knownInconsistent()
  const byId = new Map(units.map((u) => [u.id, u] as const))
  for (const r of rows) {
    const unit = byId.get(r.id)
    if (!unit) continue
    if (r.type === 'false' && !r.onPlanted) console.log(`MISSED ${r.id} :: ${unit.planted}${r.flagged ? ' :: flagged elsewhere' : ''}`)
    if (r.type === 'decoy' && r.flagged) console.log(`DECOY FLAGGED ${r.id} :: ${unit.planted} :: ${r.flags.map((f) => `[${f.kind}] ${f.says} | ${f.quote.slice(0, 80)}`).join(' ;; ')}`)
    if (r.type === 'real' && r.flagged) console.log(`REAL FLAGGED ${known.has(r.id) ? '(known) ' : ''}${r.id} :: ${r.flags.map((f) => `[${f.kind}] ${f.says} | ${f.quote.slice(0, 100)}`).join(' ;; ')}`)
  }
}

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

function parseArgs(argv: string[]) {
  const get = (flag: string) => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return {
    split: (get('--split') === 'test' ? 'test' : 'dev') as Split,
    arm: (['rules', 'extract', 'judge'].includes(get('--arm') ?? '') ? get('--arm') : 'rules') as ArmName,
    model: (['haiku', 'sonnet', 'opus'].includes(get('--model') ?? '') ? get('--model') : 'haiku') as ModelKey,
    tag: get('--tag') ?? null,
    limit: get('--limit') ? Number(get('--limit')) : undefined,
    concurrency: get('--concurrency') ? Number(get('--concurrency')) : 6,
    declared: argv.includes('--declared'),
    show: argv.includes('--show')
  }
}

/** A fixed sample of a split's messages, the same every time, for a cheap first look on development. */
function sample(units: Unit[], limit: number | undefined): Unit[] {
  if (!limit) return units
  const order = (u: Unit) => createHash('sha256').update(u.id).digest('hex')
  return [...units].sort((a, b) => (order(a) < order(b) ? -1 : 1)).slice(0, limit)
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.split === 'test') {
    if (!args.declared) throw new Error('The test split runs only as declared: every declared cell, every message, once. Use --declared.')
    assertPreregistered()
    const units = unitsFor('test')
    const client = makeClient()
    await verifyModels(client, [...new Set(TEST_CELLS.flatMap((c) => (c.model ? [MODELS[c.model]] : [])))])
    for (const cell of TEST_CELLS) {
      const rows = await runCell(client, 'test', cell, units, null, args.concurrency)
      summarize('test', rows, units)
    }
    console.log(`Declared test run complete. Ledger $${spentSoFar().toFixed(3)}`)
    return
  }
  const cell: Cell = { arm: args.arm, model: args.arm === 'rules' ? null : args.model }
  const units = sample(unitsFor('dev'), args.limit)
  const client = cell.model ? makeClient() : null
  if (client && cell.model) await verifyModels(client, [MODELS[cell.model]])
  // The rule arm is free, so on development it is always run again from nothing.
  if (cell.arm === 'rules') rmSync(rowsPath('dev', cell, args.tag), { force: true })
  const rows = (await runCell(client, 'dev', cell, units, args.tag, args.concurrency)).filter((r) => units.some((u) => u.id === r.id))
  summarize('dev', rows, units)
  if (args.show) show(rows, units)
  console.log(`Ledger $${spentSoFar().toFixed(3)}`)
}

if (process.argv[1]?.endsWith('run.ts')) await main()
