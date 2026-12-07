/**
 * Run the model arms on a set and record what came back.
 *
 *   npm run --workspace packages/contract-spend dev -- --arms pipeline --fresh
 *   ... dev -- --arms singleshot,agent,pipeline --model sonnet --limit 2
 *   ... test-run -- --estimate      print the estimated cost of the declared run
 *   ... test-run -- --declared      run the preregistered plan, in order
 *
 * The test set runs only as declared in eval/prereg.yaml, only after that file
 * is committed, and only while the pinned files still match it. A cell that
 * has been recorded is never run again; an interrupted cell resumes with the
 * contracts it had not reached. Every call is costed at list price into
 * results/spend.json and the run stops at the stop line.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { agent } from './arms/agent.js'
import { extract } from './arms/extract.js'
import { singleShot } from './arms/singleshot.js'
import { BudgetStop, EFFORT, HARD_CAP_USD, MAX_TOKENS, MODELS, STOP_AT_USD, makeClient, newMeter, readLedger, recordSpend, spentSoFar, verifyModels, type Meter, type ModelKey } from './client.js'
import { PKG_ROOT, loadSet, type DataSet } from './data.js'
import { MODEL_ARMS, PINNED_FILES, PROMPT_FILES, declaredCells, type Cell, type ModelArm } from './plan.js'
import { covered, loadRun, outcomeOf, runPath, type ContractRun, type RunFile } from './results.js'
import { scoreArm } from './score.js'
import type { ArmInput } from './terms.js'
import type { SetName } from './world.js'

export const sha256 = (path: string) => createHash('sha256').update(readFileSync(join(PKG_ROOT, path))).digest('hex')

const pct = (x: number | null) => (x === null ? 'n/a' : `${(100 * x).toFixed(1)}%`)

/**
 * One contract through one arm. An unusable answer (a refusal, a reply cut
 * off at the token limit, invalid JSON, an agent with no answer in its turns)
 * is tried once more and then recorded as a failure of the arm. An API or
 * network error is not an answer at all: it is thrown, the cell stops, and
 * the contract is run when the cell resumes.
 */
async function runContract(client: Anthropic, arm: ModelArm, model: string, system: string, input: ArmInput, meter: Meter): Promise<ContractRun> {
  let error = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (arm === 'agent') {
        const out = await agent(client, model, system, input, meter)
        return { contractId: input.contractId, ok: true, attempts: attempt, usage: meter.usage, turns: out.turns, toolCalls: out.toolCalls, raw: out.raw }
      }
      const raw = arm === 'pipeline' ? await extract(client, model, system, input, meter) : await singleShot(client, model, system, input, meter)
      return { contractId: input.contractId, ok: true, attempts: attempt, usage: meter.usage, raw }
    } catch (failure) {
      if (failure instanceof BudgetStop || failure instanceof Anthropic.APIError) throw failure
      error = failure instanceof Error ? failure.message : String(failure)
    }
  }
  return { contractId: input.contractId, ok: false, error, attempts: 2, usage: meter.usage, raw: null }
}

function save(path: string, run: RunFile): void {
  mkdirSync(dirname(path), { recursive: true })
  run.contracts.sort((a, b) => (a.contractId < b.contractId ? -1 : 1))
  writeFileSync(path, `${JSON.stringify(run, null, 1)}\n`)
}

/** Run one cell: one arm, one model, one replicate, over the given contracts. Resumes a cell that was interrupted. */
async function runCell(client: Anthropic, data: DataSet, cell: Cell, inputs: ArmInput[], concurrency: number): Promise<RunFile> {
  const set = data.world.set
  const path = runPath(set, cell.arm, cell.model, cell.replicate)
  const promptFile = PROMPT_FILES[cell.arm]
  const system = readFileSync(join(PKG_ROOT, promptFile), 'utf8').trim()
  const run: RunFile = loadRun(set, cell.arm, cell.model, cell.replicate) ?? { arm: cell.arm, set, model: MODELS[cell.model], modelKey: cell.model, replicate: cell.replicate, effort: EFFORT, maxTokens: MAX_TOKENS, promptFile, promptSha256: sha256(promptFile), contracts: [] }
  const done = new Set(run.contracts.map((c) => c.contractId))
  const queue = inputs.filter((i) => !done.has(i.contractId))
  console.log(`\n${cell.arm} on ${MODELS[cell.model]}, replicate ${cell.replicate}, ${set} set: ${queue.length} contract(s) to run, ${done.size} already recorded`)

  let stop: Error | null = null
  const worker = async () => {
    for (;;) {
      const input = stop ? undefined : queue.shift()
      if (!input) return
      // The meter sees every call made for this contract, so the ledger gets its cost whatever happens next.
      const meter = newMeter()
      const spend = () => recordSpend({ at: new Date().toISOString(), set, arm: cell.arm, model: MODELS[cell.model], replicate: cell.replicate, contractId: input.contractId, calls: meter.usage.calls, inputTokens: meter.usage.inputTokens, outputTokens: meter.usage.outputTokens, costUsd: meter.usage.costUsd })
      try {
        const result = await runContract(client, cell.arm, MODELS[cell.model], system, input, meter)
        run.contracts.push(result)
        const ledger = spend()
        save(path, run)
        console.log(`  ${input.contractId} ${result.ok ? 'ok' : `FAILED ${result.error}`}  in ${result.usage.inputTokens} out ${result.usage.outputTokens}  $${result.usage.costUsd.toFixed(4)}  ${(result.usage.ms / 1000).toFixed(1)}s${result.turns ? `  ${result.turns} turns` : ''}  ledger $${ledger.totalUsd.toFixed(3)}`)
      } catch (failure) {
        // Not recorded as a run of this contract: the cell stops here and picks the contract up when it resumes.
        if (meter.usage.calls > 0) spend()
        stop = failure instanceof Error ? failure : new Error(String(failure))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()))
  save(path, run)
  if (stop) throw stop
  return run
}

function summarize(data: DataSet, run: RunFile): void {
  const scope = covered(data, run)
  const outcome = outcomeOf(data, run)
  const s = scoreArm(scope.truth, outcome.findings)
  const cost = run.contracts.reduce((n, c) => n + c.usage.costUsd, 0)
  console.log(`  ${run.arm}.${run.modelKey}.r${run.replicate}: caught ${s.overall.count.k}/${s.overall.count.n} (${pct(s.overall.count.rate)}), dollar recall ${pct(s.overall.dollars.recall)}, false flags ${s.falseFlags.all.k}/${s.falseFlags.all.n} (${pct(s.falseFlags.all.rate)}), gap lines at zero ${s.gaps.zeroClaimed.k}/${s.gaps.zeroClaimed.n}, phantom $${s.phantomDollars.total.toFixed(2)}, failed contracts ${outcome.failedContracts.length}, cost $${cost.toFixed(4)}`)
  if (outcome.pipeline) {
    const dropped = outcome.pipeline.validated.flatMap((v) => v.droppedTerms)
    const kept = outcome.pipeline.validated.reduce((n, v) => n + v.terms.length, 0)
    const reasons: Record<string, number> = {}
    for (const d of dropped) reasons[d.reason] = (reasons[d.reason] ?? 0) + 1
    console.log(`    terms kept ${kept}, dropped ${dropped.length} ${JSON.stringify(reasons)}, document facts dropped ${outcome.pipeline.validated.reduce((n, v) => n + v.droppedFacts.length, 0)}`)
  }
  if (outcome.quotes) console.log(`    quotes found in the documents ${outcome.quotes.found}/${outcome.quotes.cited}, unknown line ids ${outcome.unknownLineIds?.length ?? 0}`)
}

/** Mean cost per contract for an arm on a model, from whatever dev runs are recorded. */
function devCostPerContract(arm: ModelArm, model: ModelKey): { cost: number; from: string } | null {
  for (const replicate of [1, 2, 3]) {
    const run = loadRun('dev', arm, model, replicate)
    const ok = run?.contracts.filter((c) => c.ok) ?? []
    if (ok.length > 0) return { cost: ok.reduce((n, c) => n + c.usage.costUsd, 0) / ok.length, from: `${ok.length} dev contract(s)` }
  }
  return null
}

/** The estimated cost of everything still to run in the declared plan, from dev measurements. */
export function estimate(contracts: number): { rows: string[]; totalUsd: number; complete: boolean } {
  const rows: string[] = []
  let totalUsd = 0
  let complete = true
  for (const cell of declaredCells()) {
    const recorded = loadRun('test', cell.arm, cell.model, cell.replicate)?.contracts.length ?? 0
    const per = devCostPerContract(cell.arm, cell.model)
    if (!per) complete = false
    const cost = per ? per.cost * (contracts - recorded) : 0
    totalUsd += cost
    rows.push(`  ${`${cell.arm}.${cell.model}.r${cell.replicate}`.padEnd(24)} ${String(contracts - recorded).padStart(3)} contracts x ${per ? `$${per.cost.toFixed(4)}` : 'no dev measurement'} = $${cost.toFixed(2)}${per ? `  (from ${per.from})` : ''}`)
  }
  return { rows, totalUsd, complete }
}

/** The test set runs only against a committed preregistration whose pinned hashes still match. */
function assertPreregistered(): void {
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
    set: (get('--set') === 'test' ? 'test' : 'dev') as SetName,
    arms: (get('--arms')?.split(',').filter((a): a is ModelArm => (MODEL_ARMS as string[]).includes(a)) ?? MODEL_ARMS) as ModelArm[],
    model: (['haiku', 'sonnet', 'opus'].includes(get('--model') ?? '') ? get('--model') : 'haiku') as ModelKey,
    replicate: get('--replicate') ? Number(get('--replicate')) : 1,
    only: get('--only')?.split(',').filter(Boolean),
    limit: get('--limit') ? Number(get('--limit')) : undefined,
    concurrency: get('--concurrency') ? Number(get('--concurrency')) : 4,
    fresh: argv.includes('--fresh'),
    declared: argv.includes('--declared'),
    estimate: argv.includes('--estimate')
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const data = loadSet(args.set)
  const ledger = readLedger()
  console.log(`contract-spend: ${args.set} set, ${data.inputs.length} contracts. Ledger $${ledger.totalUsd.toFixed(3)} of a $${HARD_CAP_USD} cap, stopping at $${STOP_AT_USD}.`)

  if (args.set === 'test') {
    const est = estimate(data.inputs.length)
    console.log(`\nEstimated cost of the declared test run still to do, from dev measurements:\n${est.rows.join('\n')}\n  total $${est.totalUsd.toFixed(2)}; with the ledger that makes $${(est.totalUsd + ledger.totalUsd).toFixed(2)} against a stop line of $${STOP_AT_USD}`)
    if (args.estimate) return
    if (!args.declared) throw new Error('The test set runs only as declared. Use --declared, or --estimate to see the cost first.')
    if (!est.complete) throw new Error('A cell of the declared plan has no dev measurement to estimate from. Run it on a few dev contracts first.')
    if (est.totalUsd + ledger.totalUsd > STOP_AT_USD) throw new Error('The estimate would cross the stop line. Not starting.')
    assertPreregistered()
    const client = makeClient()
    await verifyModels(client, [...new Set(declaredCells().map((c) => MODELS[c.model]))])
    for (const cell of declaredCells()) {
      const before = loadRun('test', cell.arm, cell.model, cell.replicate)
      if (before && before.contracts.length === data.inputs.length) {
        console.log(`\n${cell.arm}.${cell.model}.r${cell.replicate} is already recorded; not run again`)
        continue
      }
      await runCell(client, data, cell, data.inputs, args.concurrency)
    }
    console.log('\nDeclared test run complete. Recorded cells:')
    for (const cell of declaredCells()) summarize(data, loadRun('test', cell.arm, cell.model, cell.replicate) as RunFile)
    console.log(`\nLedger $${spentSoFar().toFixed(3)}`)
    return
  }

  let inputs = data.inputs
  if (args.only) inputs = inputs.filter((i) => args.only?.includes(i.contractId))
  if (args.limit) inputs = inputs.slice(0, args.limit)
  const client = makeClient()
  await verifyModels(client, [MODELS[args.model]])
  for (const arm of args.arms) {
    const cell: Cell = { arm, model: args.model, replicate: args.replicate }
    if (args.fresh) rmSync(runPath('dev', arm, args.model, args.replicate), { force: true })
    const run = await runCell(client, data, cell, inputs, args.concurrency)
    summarize(data, run)
  }
  console.log(`\nLedger $${spentSoFar().toFixed(3)}`)
}

if (process.argv[1]?.endsWith('run.ts')) {
  main().catch((error) => {
    // The message only: an API error object carries response headers nobody needs in a log.
    console.error(error instanceof BudgetStop ? `STOPPED: ${error.message}` : error instanceof Error ? `${error.name}: ${error.message}` : error)
    process.exit(1)
  })
}
