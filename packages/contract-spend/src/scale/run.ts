/**
 * Run experiment 2, the scale test, and record what came back.
 *
 *   npm run --workspace packages/contract-spend scale-run -- --estimate
 *   npm run --workspace packages/contract-spend scale-run -- --declared
 *
 * The scale sets run only as declared in eval/prereg-scale.yaml, only after
 * that file is committed, and only while the files it pins still match. There
 * is no dev set at scale and no tuning: the prompts are experiment 1's.
 * A recorded cell is never run again; an interrupted cell resumes with the
 * contracts it had not reached.
 *
 * An answer cut off at the output limit is recorded as cut off and left
 * there. Only a reply that is neither usable nor cut off (a refusal, JSON
 * that does not parse) is tried once more, as in experiment 1.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { EFFORT, MODELS, PRICES, newMeter, readLedger, type Meter, type ModelKey } from '../client.js'
import { PKG_ROOT, RESULTS_DIR, loadSet, type DataSet } from '../data.js'
import { loadRun } from '../results.js'
import { scoreArm } from '../score.js'
import type { ArmInput } from '../terms.js'
import { chunkCall, chunkInvoices, extractAtScale, wholeContract, type Answer } from './arms.js'
import { SCALE_HARD_CAP_USD, SCALE_STOP_AT_USD, ScaleBudgetStop, makeScaleClient, rateCard, recordScaleSpend, scaleSpent } from './client.js'
import { CHUNK_LINES, OPUS_PAIR_LIMIT_USD, PINNED_SCALE_FILES, SCALE_CONCURRENCY, SCALE_JUDGED_MODEL, SCALE_LADDER, SCALE_MAX_TOKENS, SCALE_PROMPT_FILES, SIZE_SET, judgedCells, type ScaleCell } from './plan.js'
import { loadScaleRun, scaleOutcome, scaleRunPath, type ScaleChunk, type ScaleContractRun, type ScaleRunFile } from './results.js'

const sha256 = (path: string) => createHash('sha256').update(readFileSync(join(PKG_ROOT, path))).digest('hex')
const pct = (x: number | null) => (x === null ? 'n/a' : `${(100 * x).toFixed(1)}%`)
const lineCount = (input: ArmInput) => input.invoices.reduce((n, i) => n + i.lines.length, 0)
export const LADDER_DECISION_PATH = join(RESULTS_DIR, 'scale', 'ladder-decision.json')

/** Ask once more only when the reply was neither usable nor cut off. */
async function ask(call: () => Promise<Answer>): Promise<{ answer: Answer; attempts: number }> {
  let answer = await call()
  if (answer.raw !== null || answer.cutOff) return { answer, attempts: 1 }
  answer = await call()
  return { answer, attempts: 2 }
}

async function runContract(client: Anthropic, cell: ScaleCell, system: string, input: ArmInput, meter: Meter): Promise<ScaleContractRun> {
  const model = MODELS[cell.model]
  const started = Date.now()
  const base = { contractId: input.contractId, lines: lineCount(input) }
  if (cell.arm !== 'chunked') {
    const { answer, attempts } = await ask(() => (cell.arm === 'pipeline' ? extractAtScale(client, model, system, input, meter) : wholeContract(client, model, system, input, meter)))
    return { ...base, ok: answer.raw !== null, cutOff: answer.cutOff, ...(answer.error ? { error: answer.error } : {}), attempts, usage: meter.usage, wallMs: Date.now() - started, outputTokens: answer.outputTokens, raw: answer.raw }
  }
  const groups = chunkInvoices(input.invoices, CHUNK_LINES)
  const chunks: ScaleChunk[] = []
  const one = async (index: number) => {
    const group = groups[index] as (typeof groups)[number]
    const { answer, attempts } = await ask(() => chunkCall(client, model, system, input, group, meter))
    chunks.push({ index, invoiceIds: group.map((i) => i.id), lines: group.reduce((n, i) => n + i.lines.length, 0), ok: answer.raw !== null, cutOff: answer.cutOff, ...(answer.error ? { error: answer.error } : {}), attempts, outputTokens: answer.outputTokens, raw: answer.raw })
  }
  // The first call writes the contract to the prompt cache. The rest read it, three at a time.
  await one(0)
  let next = 1
  let failure: unknown = null
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < groups.length && failure === null) {
      try {
        await one(next++)
      } catch (error) {
        // Let the calls already in flight finish, start no more, and report the first error.
        failure = failure ?? error
      }
    }
  }))
  if (failure !== null) throw failure
  chunks.sort((a, b) => a.index - b.index)
  return { ...base, ok: chunks.every((c) => c.ok), cutOff: chunks.some((c) => c.cutOff), attempts: Math.max(...chunks.map((c) => c.attempts)), usage: meter.usage, wallMs: Date.now() - started, outputTokens: chunks.reduce((n, c) => n + c.outputTokens, 0), raw: null, chunks }
}

function save(path: string, run: ScaleRunFile): void {
  mkdirSync(dirname(path), { recursive: true })
  run.contracts.sort((a, b) => (a.contractId < b.contractId ? -1 : 1))
  writeFileSync(path, `${JSON.stringify(run)}\n`)
}

async function runCell(client: Anthropic, data: DataSet, cell: ScaleCell): Promise<ScaleRunFile> {
  const path = scaleRunPath(cell.size, cell.arm, cell.model)
  const promptFile = SCALE_PROMPT_FILES[cell.arm]
  const system = readFileSync(join(PKG_ROOT, promptFile), 'utf8').trim()
  const run: ScaleRunFile = loadScaleRun(cell.size, cell.arm, cell.model) ?? { experiment: 2, arm: cell.arm, size: cell.size, set: SIZE_SET[cell.size], model: MODELS[cell.model], modelKey: cell.model, effort: EFFORT, maxTokens: SCALE_MAX_TOKENS, ...(cell.arm === 'chunked' ? { chunkLines: CHUNK_LINES } : {}), promptFile, promptSha256: sha256(promptFile), contracts: [] }
  const done = new Set(run.contracts.map((c) => c.contractId))
  const queue = data.inputs.filter((i) => !done.has(i.contractId))
  console.log(`\n${cell.arm} on ${MODELS[cell.model]} at ${cell.size}: ${queue.length} contract(s) to run, ${done.size} already recorded`)

  let stop: Error | null = null
  const worker = async () => {
    for (;;) {
      const input = stop ? undefined : queue.shift()
      if (!input) return
      // An API or network error is not an answer. The contract is tried again, three times in all, before the cell stops.
      for (let attempt = 1; attempt <= 3 && !stop; attempt++) {
        const meter = newMeter()
        const spend = () => recordScaleSpend({ at: new Date().toISOString(), set: SIZE_SET[cell.size], arm: cell.arm, model: MODELS[cell.model], replicate: 1, contractId: input.contractId, calls: meter.usage.calls, inputTokens: meter.usage.inputTokens + meter.usage.cacheReadTokens + meter.usage.cacheWriteTokens, outputTokens: meter.usage.outputTokens, costUsd: meter.usage.costUsd })
        try {
          const result = await runContract(client, cell, system, input, meter)
          run.contracts.push(result)
          const ledger = spend()
          save(path, run)
          console.log(`  ${input.contractId} ${result.ok ? 'ok' : result.cutOff ? 'CUT OFF at the output limit' : `FAILED ${result.error}`}${result.chunks ? `  ${result.chunks.filter((c) => c.cutOff).length} of ${result.chunks.length} chunks cut off` : ''}  in ${meter.usage.inputTokens + meter.usage.cacheReadTokens + meter.usage.cacheWriteTokens} out ${meter.usage.outputTokens}  $${meter.usage.costUsd.toFixed(4)}  ${(result.wallMs / 1000).toFixed(0)}s  ledger $${ledger.totalUsd.toFixed(3)}`)
          break
        } catch (failure) {
          if (meter.usage.calls > 0) spend()
          const message = failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure)
          if (failure instanceof ScaleBudgetStop || attempt === 3) stop = failure instanceof Error ? failure : new Error(message)
          else console.log(`  ${input.contractId} attempt ${attempt} did not complete (${message.slice(0, 160)}); trying again`)
        }
      }
    }
  }
  await Promise.all(Array.from({ length: SCALE_CONCURRENCY[cell.model] }, () => worker()))
  save(path, run)
  if (stop) throw stop
  return run
}

function summarize(data: DataSet, run: ScaleRunFile): void {
  const outcome = scaleOutcome(data, run)
  const s = scoreArm(data.truth, outcome.findings)
  const cost = run.contracts.reduce((n, c) => n + c.usage.costUsd, 0)
  console.log(`  ${run.arm}.${run.modelKey} at ${run.size}: caught ${s.overall.count.k}/${s.overall.count.n} (${pct(s.overall.count.rate)}), dollar recall ${pct(s.overall.dollars.recall)}, false flags ${s.falseFlags.all.k}/${s.falseFlags.all.n} (${pct(s.falseFlags.all.rate)}), gap lines at zero ${s.gaps.zeroClaimed.k}/${s.gaps.zeroClaimed.n}, phantom $${s.phantomDollars.total.toFixed(2)}, cut off ${outcome.cutOffCalls} of ${outcome.calls} call(s), lines with no answer ${outcome.linesWithNoAnswer}, cost $${cost.toFixed(3)}`)
}

// ---------------------------------------------------------------------------
// The estimate. There is no dev set at scale, so it is built from experiment
// 1's recorded test run: tokens per character of prompt, output tokens per
// invoice line for the readers and per true term for the extraction, and for
// the ladder each model's output relative to Claude Haiku 5.5 on the same arm.
// ---------------------------------------------------------------------------

function experimentOne() {
  const test = loadSet('test')
  const run = (arm: 'singleshot' | 'pipeline', model: ModelKey) => loadRun('test', arm, model, 1)
  const out = (arm: 'singleshot' | 'pipeline', model: ModelKey) => (run(arm, model)?.contracts ?? []).reduce((n, c) => n + c.usage.outputTokens, 0)
  const reader = run('singleshot', 'haiku')
  const system = readFileSync(join(PKG_ROOT, 'prompts/singleshot.md'), 'utf8').length
  const chars = test.inputs.reduce((n, i) => n + system + i.documents.reduce((m, d) => m + d.text.length, 0) + i.invoices.reduce((m, inv) => m + inv.lines.length * 200, 0), 0)
  const tokens = (reader?.contracts ?? []).reduce((n, c) => n + c.usage.inputTokens, 0)
  return {
    tokensPerChar: tokens / chars,
    readerOutputPerLine: out('singleshot', 'haiku') / test.truth.length,
    extractionOutputPerTerm: out('pipeline', 'haiku') / test.world.trueReadings.reduce((n, r) => n + r.terms.length, 0),
    outputRatio: (arm: 'singleshot' | 'pipeline', model: ModelKey) => (model === 'haiku' ? 1 : out(arm, model) / out(arm, 'haiku'))
  }
}

/** The estimated cost of one cell, from the recorded Haiku cell at that size where there is one, otherwise from experiment 1's rates. */
export function estimateCell(cell: ScaleCell, data: DataSet): number {
  const e1 = experimentOne()
  const model = MODELS[cell.model]
  const arm1 = cell.arm === 'pipeline' ? 'pipeline' : 'singleshot'
  const measured = cell.model === SCALE_JUDGED_MODEL ? null : loadScaleRun(cell.size, cell.arm, SCALE_JUDGED_MODEL)
  let total = 0
  for (const input of data.inputs) {
    const done = measured?.contracts.find((c) => c.contractId === input.contractId)
    const documents = input.documents.reduce((n, d) => n + d.text.length, 0)
    const lines = lineCount(input)
    const terms = data.world.trueReadings.find((r) => r.contractId === input.contractId)?.terms.length ?? 0
    const calls = cell.arm === 'chunked' ? chunkInvoices(input.invoices, CHUNK_LINES).length : 1
    const promptTokens = done ? (done.usage.inputTokens + done.usage.cacheReadTokens + done.usage.cacheWriteTokens) / done.usage.calls : e1.tokensPerChar * (2000 + documents + (cell.arm === 'pipeline' ? 0 : (lines * 200) / calls))
    const outputTokens = done ? (done.usage.outputTokens / done.usage.calls) * e1.outputRatio(arm1, cell.model) : Math.min(SCALE_MAX_TOKENS, (cell.arm === 'pipeline' ? e1.extractionOutputPerTerm * terms : (e1.readerOutputPerLine * lines) / calls) * e1.outputRatio(arm1, cell.model))
    const price = rateCard(model, promptTokens)
    total += (calls * (promptTokens * price.input + outputTokens * price.output)) / 1e6
  }
  return total
}

function estimate(): { rows: string[]; totalUsd: number; opusPairUsd: number } {
  const rows: string[] = []
  let totalUsd = 0
  let opusPairUsd = 0
  for (const cell of [...judgedCells(), ...SCALE_LADDER]) {
    const data = loadSet(SIZE_SET[cell.size])
    const recorded = loadScaleRun(cell.size, cell.arm, cell.model)?.contracts.length ?? 0
    const full = estimateCell(cell, data)
    const remaining = full * ((data.inputs.length - recorded) / data.inputs.length)
    if (cell.model === 'opus') opusPairUsd += full
    totalUsd += remaining
    rows.push(`  ${`${cell.arm}.${cell.model} at ${cell.size}`.padEnd(26)} ${String(data.inputs.length - recorded).padStart(2)} contracts to run, about $${remaining.toFixed(2)}`)
  }
  return { rows, totalUsd, opusPairUsd }
}

/** The scale sets run only against a committed preregistration whose pinned hashes still match. */
function assertPreregistered(): void {
  const prereg = join(PKG_ROOT, 'eval', 'prereg-scale.yaml')
  if (!existsSync(prereg)) throw new Error('eval/prereg-scale.yaml does not exist. Write and commit the scale preregistration before the run.')
  const git = (args: string[]) => execFileSync('git', args, { cwd: PKG_ROOT, encoding: 'utf8' }).trim()
  if (git(['status', '--porcelain', '--', 'eval/prereg-scale.yaml']) !== '') throw new Error('eval/prereg-scale.yaml is not committed, or has changed since it was.')
  if (git(['log', '--oneline', '-1', '--', 'eval/prereg-scale.yaml']) === '') throw new Error('eval/prereg-scale.yaml has never been committed.')
  const text = readFileSync(prereg, 'utf8')
  const stale = PINNED_SCALE_FILES.filter((file) => !text.includes(`${file}: ${sha256(file)}`))
  if (stale.length > 0) throw new Error(`These files no longer match the hashes in eval/prereg-scale.yaml: ${stale.join(', ')}`)
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const ledger = readLedger()
  const est = estimate()
  console.log(`contract-spend, experiment 2 (the scale test). Ledger $${ledger.totalUsd.toFixed(2)} of a $${SCALE_HARD_CAP_USD} cap, stopping at $${SCALE_STOP_AT_USD}.`)
  console.log(`\nEstimated cost of what is still to run:\n${est.rows.join('\n')}\n  total about $${est.totalUsd.toFixed(2)}; with the ledger that makes $${(est.totalUsd + ledger.totalUsd).toFixed(2)} against a stop line of $${SCALE_STOP_AT_USD}`)
  console.log(`  the two Opus cells together: about $${est.opusPairUsd.toFixed(2)} (the Opus whole-contract reader is dropped if this is above $${OPUS_PAIR_LIMIT_USD} once the Haiku cells at L are recorded)`)
  if (argv.includes('--estimate')) return
  if (!argv.includes('--declared')) throw new Error('The scale sets run only as declared. Use --declared, or --estimate to see the cost first.')
  assertPreregistered()

  const client = makeScaleClient()
  for (const key of ['haiku', 'sonnet', 'opus'] as ModelKey[]) {
    const info = await client.models.retrieve(MODELS[key])
    if (!PRICES[info.id]) throw new Error(`No list price for ${info.id}`)
    if (info.max_tokens !== SCALE_MAX_TOKENS) throw new Error(`${info.id} allows ${info.max_tokens} output tokens, not the ${SCALE_MAX_TOKENS} the plan declares.`)
  }

  for (const cell of judgedCells()) await runCell(client, loadSet(SIZE_SET[cell.size]), cell)

  // The ladder. The estimate is taken again now that the Haiku cells at L are recorded, and the Opus rule is applied to it.
  const large = loadSet(SIZE_SET.L)
  const opusPairUsd = SCALE_LADDER.filter((c) => c.model === 'opus').reduce((n, c) => n + estimateCell(c, large), 0)
  const dropOpusReader = opusPairUsd > OPUS_PAIR_LIMIT_USD
  const already = existsSync(LADDER_DECISION_PATH) ? (JSON.parse(readFileSync(LADDER_DECISION_PATH, 'utf8')) as { dropOpusWholeContractReader: boolean }) : null
  const decision = already ?? { estimatedOpusPairUsd: Math.round(opusPairUsd * 100) / 100, limitUsd: OPUS_PAIR_LIMIT_USD, dropOpusWholeContractReader: dropOpusReader, basis: 'Token counts recorded on the Claude Haiku 5.5 cells at L, with output scaled by each model\'s output relative to Claude Haiku 5.5 on the same arm in experiment 1.' }
  if (!already) {
    mkdirSync(dirname(LADDER_DECISION_PATH), { recursive: true })
    writeFileSync(LADDER_DECISION_PATH, `${JSON.stringify(decision, null, 1)}\n`)
  }
  console.log(`\nThe two Opus cells together are estimated at $${opusPairUsd.toFixed(2)}. ${decision.dropOpusWholeContractReader ? `That is above $${OPUS_PAIR_LIMIT_USD}, so the Opus whole-contract reader is dropped.` : 'Both run.'}`)
  for (const cell of SCALE_LADDER) {
    if (cell.model === 'opus' && cell.arm === 'whole' && decision.dropOpusWholeContractReader) continue
    await runCell(client, large, cell)
  }

  console.log('\nExperiment 2 complete. Recorded cells:')
  for (const cell of [...judgedCells(), ...SCALE_LADDER]) {
    const run = loadScaleRun(cell.size, cell.arm, cell.model)
    if (run) summarize(loadSet(SIZE_SET[cell.size]), run)
  }
  console.log(`\nLedger $${scaleSpent().toFixed(3)}`)
}

if (process.argv[1]?.endsWith('run.ts') && process.argv[1].includes('scale')) {
  main().catch((error) => {
    console.error(error instanceof ScaleBudgetStop ? `STOPPED: ${error.message}` : error instanceof Error ? `${error.name}: ${error.message}` : error)
    process.exit(1)
  })
}
