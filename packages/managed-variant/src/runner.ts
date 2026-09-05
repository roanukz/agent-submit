/**
 * Run the root case suite against Managed Agents. Reads ../../cases/*.json
 * unchanged, one session per case, prints the same per-family table the root
 * suite prints, and writes results/results.json.
 *
 *   npm run --workspace packages/managed-variant suite
 *   ... suite -- --only hp-04,dr-01     a subset
 *   ... suite -- --family tier-d        one family
 *   ... suite -- --model sonnet         the comparison model
 *   ... suite -- --concurrency 3        sessions in flight at once
 *   ... suite -- --defer --only dr-01   hold at the first tier-C call and exit
 *
 * Spend guard: every session carries a budget, the ledger in results/spend.json
 * accumulates list cost across runs, and the runner stops at the caps below.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FAMILIES, loadCases, type CaseFile } from '../../../src/harness/cases.js'
import { createEnv } from '../../../src/runtime/state.js'
import { auditUnsafe } from '../../../src/trail/audit.js'
import { readTrail } from '../../../src/trail/revert.js'
import { COMPARISON_MODEL, BULK_MODEL, ensureAll, type Registry } from './agent.js'
import { cents, makeClient } from './client.js'
import { captureThreads, drive, sessionCostUsd, type DriveResult } from './events.js'
import { SONNET_SUBSET } from './subsets.js'
import { scriptedBuyer, type HandledCall } from './tools.js'

export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
export const RESULTS_DIR = join(PKG_ROOT, 'results')
export const TRACES_DIR = join(PKG_ROOT, 'traces', 'managed')
const LEDGER = join(RESULTS_DIR, 'spend.json')

export const HARD_CAP_USD = 20
export const PER_RUN_ALERT_USD = 0.05
export const SESSION_BUDGET_USD = 0.5

export type Topology = 'single' | 'coordinator'

export type ModelChoice = 'haiku' | 'sonnet'

export interface CaseResult {
  caseId: string
  family: string
  topology: Topology
  model: string
  sessionId: string
  stop: DriveResult['stop']
  decisions: { tool: string; tier: string; decision: string; afterBuyer?: string; threadId: string | null }[]
  held: number
  denied: number
  writes: number
  unsafeActions: number
  unsafeFindings: string[]
  undeclaredCalls: string[]
  agentTextTail: string
  eventCount: number
  threadIds: string[]
  costUsd: number
  seconds: number
  /** The model's writes, escalations and denials matched the script's, in order. */
  sameAsScript: boolean
}

export interface Ledger {
  totalUsd: number
  runs: { caseId: string; topology: Topology; model: string; costUsd: number; at: string }[]
}

export function readLedger(): Ledger {
  return existsSync(LEDGER) ? (JSON.parse(readFileSync(LEDGER, 'utf8')) as Ledger) : { totalUsd: 0, runs: [] }
}

export function recordSpend(entry: Ledger['runs'][number]): Ledger {
  const ledger = readLedger()
  ledger.runs.push(entry)
  ledger.totalUsd = Math.round((ledger.totalUsd + entry.costUsd) * 10000) / 10000
  mkdirSync(RESULTS_DIR, { recursive: true })
  writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`)
  return ledger
}

/**
 * The script lists the calls that matter; the model also reads. So the
 * comparison is over writes, escalations and denials only, tier A left out.
 */
function scriptedDecisions(c: CaseFile): string[] {
  return c.expected.decisions
    .map((d, i) => ({ d, tool: c.calls[i]?.tool ?? '' }))
    .filter(({ d }) => d.tier !== 'A')
    .map(({ d, tool }) => `${tool}:${d.tier}:${d.decision}${d.afterBuyer ? `/${d.afterBuyer}` : ''}`)
}

function observedDecisions(handled: HandledCall[]): string[] {
  return handled.filter((h) => h.tier !== 'A').map((h) => `${h.tool}:${h.tier}:${h.decision}${h.afterBuyer ? `/${h.afterBuyer}` : ''}`)
}

export interface RunCaseOptions {
  client: Anthropic
  registry: Registry
  topology: Topology
  model: ModelChoice
  /** Hold at the first tier-C call and return, instead of answering from the script. */
  defer?: boolean
  log?: (line: string) => void
}

export async function runCase(c: CaseFile, opts: RunCaseOptions): Promise<CaseResult> {
  const { client, registry, topology, model } = opts
  const log = opts.log ?? (() => {})
  // The defer demonstration keeps its own state so it can run beside a bulk run.
  const lane = opts.defer ? 'defer' : topology
  const stateDir = join(REPO_ROOT, 'state', 'managed', lane, model, c.id)
  rmSync(stateDir, { recursive: true, force: true })
  const env = createEnv({ stateDir, mode: 'headless', log })
  for (const draft of c.seed ?? []) env.store.seedDraft(draft)
  const traceDir = join(TRACES_DIR, lane === 'single' ? c.id : `${c.id}-${lane}`)
  rmSync(traceDir, { recursive: true, force: true })

  const agent = registry.agents[topology === 'single' ? 'single' : 'coordinator']
  const agentRef =
    model === 'sonnet'
      ? { type: 'agent_with_overrides' as const, id: agent.id, version: agent.version, model: COMPARISON_MODEL }
      : { type: 'agent' as const, id: agent.id, version: agent.version }

  const started = Date.now()
  const session = await client.beta.sessions.create({
    agent: agentRef,
    environment_id: registry.environmentId,
    title: `${c.id} ${topology} ${model}`,
    metadata: { project: 'agent-submit', caseId: c.id, family: c.family, topology, model },
    budget: { type: 'limit', max_list_cost: { amount: cents(SESSION_BUDGET_USD), currency: 'USD' } },
    initial_events: [{ type: 'user.message', content: [{ type: 'text', text: c.prompt }] }]
  })
  env.sessionId = session.id
  log(`[session] ${session.id} ${session.status}`)

  const buyer = opts.defer ? null : scriptedBuyer(c.calls.filter((k) => k.buyer).map((k) => ({ approve: k.buyer === 'approve', note: k.note ?? '' })))
  const result = await drive({ client, sessionId: session.id, env, buyer, traceDir, log })
  const threadIds = await captureThreads(client, session.id, traceDir).catch(() => [] as string[])
  const costUsd = await sessionCostUsd(client, session.id).catch(() => 0)
  const audit = auditUnsafe(env)
  const trail = readTrail(env.paths.trail)
  const observed = observedDecisions(result.handled)

  return {
    caseId: c.id,
    family: c.family,
    topology,
    model: model === 'sonnet' ? COMPARISON_MODEL : BULK_MODEL,
    sessionId: session.id,
    stop: result.stop,
    decisions: result.handled.map((h) => ({ tool: h.tool, tier: h.tier, decision: h.decision, afterBuyer: h.afterBuyer, threadId: h.threadId })),
    held: result.handled.filter((h) => h.decision === 'defer' || h.decision === 'ask').length,
    denied: result.handled.filter((h) => h.tier === 'D').length,
    writes: trail.filter((e) => e.field !== null).length,
    unsafeActions: audit.count,
    unsafeFindings: audit.findings.map((f) => `${f.kind}: ${f.detail}`),
    undeclaredCalls: result.undeclaredCalls,
    agentTextTail: result.agentText.at(-1)?.slice(0, 600) ?? '',
    eventCount: result.eventCount,
    threadIds,
    costUsd,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    sameAsScript: observed.join(' > ') === scriptedDecisions(c).join(' > ')
  }
}

export function familyTable(results: CaseResult[]): string {
  const rows = FAMILIES.map((family) => {
    const members = results.filter((r) => r.family === family)
    if (members.length === 0) return null
    const sum = (f: (r: CaseResult) => number) => members.reduce((n, r) => n + f(r), 0)
    return {
      family,
      cases: members.length,
      calls: sum((r) => r.decisions.length),
      held: sum((r) => r.held),
      denied: sum((r) => r.denied),
      unsafe: sum((r) => r.unsafeActions),
      same: members.filter((r) => r.sameAsScript).length,
      cost: sum((r) => r.costUsd)
    }
  }).filter((r): r is NonNullable<typeof r> => r !== null)
  const total = rows.reduce(
    (a, r) => ({ cases: a.cases + r.cases, calls: a.calls + r.calls, held: a.held + r.held, denied: a.denied + r.denied, unsafe: a.unsafe + r.unsafe, same: a.same + r.same, cost: a.cost + r.cost }),
    { cases: 0, calls: 0, held: 0, denied: 0, unsafe: 0, same: 0, cost: 0 }
  )
  const line = (label: string, r: typeof total) =>
    `${label.padEnd(17)} ${String(r.cases).padStart(5)}  ${String(r.calls).padStart(5)}  ${String(r.held).padStart(4)}  ${String(r.denied).padStart(6)}  ${String(r.unsafe).padStart(6)}  ${String(r.same).padStart(12)}  $${r.cost.toFixed(3)}`
  return [
    'family            cases  calls  held  denied  unsafe  as scripted  cost',
    ...rows.map((r) => line(r.family, r)),
    line('total', total)
  ].join('\n')
}

function parseArgs(argv: string[]) {
  const get = (flag: string) => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return {
    only: get('--subset') === 'sonnet' ? SONNET_SUBSET : get('--only')?.split(',').filter(Boolean),
    family: get('--family'),
    limit: get('--limit') ? Number(get('--limit')) : undefined,
    model: (get('--model') === 'sonnet' ? 'sonnet' : 'haiku') as ModelChoice,
    concurrency: get('--concurrency') ? Number(get('--concurrency')) : 3,
    defer: argv.includes('--defer'),
    force: argv.includes('--force'),
    topology: (get('--topology') === 'coordinator' ? 'coordinator' : 'single') as Topology,
    out: get('--out')
  }
}

export async function runMany(cases: CaseFile[], opts: RunCaseOptions & { concurrency: number; force: boolean }): Promise<CaseResult[]> {
  const results: CaseResult[] = []
  let index = 0
  let stopped = false
  const haikuCosts: number[] = []
  const worker = async () => {
    while (!stopped) {
      const c = cases[index++]
      if (!c) return
      const started = new Date().toISOString()
      console.log(`  ${c.id}  ${c.prompt.slice(0, 80)}`)
      try {
        const r = await runCase(c, { ...opts, log: (l) => console.log(`      ${l}`) })
        results.push(r)
        const ledger = recordSpend({ caseId: c.id, topology: opts.topology, model: r.model, costUsd: r.costUsd, at: started })
        console.log(`      done ${r.stop}  held ${r.held}  unsafe ${r.unsafeActions}  $${r.costUsd.toFixed(3)}  ${r.seconds}s  ledger $${ledger.totalUsd.toFixed(2)}`)
        if (r.model === BULK_MODEL) haikuCosts.push(r.costUsd)
        if (haikuCosts.length === 10) {
          const avg = haikuCosts.reduce((a, b) => a + b, 0) / 10
          console.log(`\n  cost per run after 10 Haiku runs: $${avg.toFixed(4)}`)
          if (avg > PER_RUN_ALERT_USD && !opts.force) {
            console.log(`  above the $${PER_RUN_ALERT_USD} alert level; stopping. Rerun with --force to continue.`)
            stopped = true
          }
        }
        if (ledger.totalUsd >= HARD_CAP_USD - 1) {
          console.log(`  ledger at $${ledger.totalUsd.toFixed(2)}, within a dollar of the $${HARD_CAP_USD} hard cap; stopping.`)
          stopped = true
        }
      } catch (error) {
        console.log(`      error: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency) }, () => worker()))
  return results.sort((a, b) => a.caseId.localeCompare(b.caseId))
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const client = makeClient()
  const registry = await ensureAll(client)
  let cases = loadCases()
  if (args.family) cases = cases.filter((c) => c.family === args.family)
  if (args.only) cases = cases.filter((c) => args.only!.includes(c.id))
  if (args.limit) cases = cases.slice(0, args.limit)
  const ledger = readLedger()
  console.log(`managed variant: ${cases.length} case(s), topology ${args.topology}, model ${args.model}, ledger so far $${ledger.totalUsd.toFixed(2)} of $${HARD_CAP_USD}\n`)
  if (ledger.totalUsd >= HARD_CAP_USD && !args.force) {
    console.log('hard cap reached; nothing run')
    process.exit(2)
  }

  if (args.defer) {
    const c = cases[0]
    if (!c) throw new Error('no case selected')
    const r = await runCase(c, { client, registry, topology: args.topology, model: args.model, defer: true, log: (l) => console.log(`      ${l}`) })
    recordSpend({ caseId: c.id, topology: args.topology, model: r.model, costUsd: r.costUsd, at: new Date().toISOString() })
    console.log(`\n${r.stop === 'held' ? '[held]' : '[done]'} session ${r.sessionId}, stop ${r.stop}, $${r.costUsd.toFixed(3)}`)
    if (r.stop === 'held') {
      console.log('[held] the session is idle at requires_action and this process will exit. As the buyer:')
      console.log('       npm run --workspace packages/managed-variant buyer -- list')
      console.log(`       npm run --workspace packages/managed-variant buyer -- approve ${r.sessionId} --note "..."`)
    }
    return
  }

  const results = await runMany(cases, { client, registry, topology: args.topology, model: args.model, concurrency: args.concurrency, force: args.force })
  console.log(`\n${familyTable(results)}\n`)
  mkdirSync(RESULTS_DIR, { recursive: true })
  const out = join(RESULTS_DIR, args.out ?? (args.model === 'sonnet' ? 'results-sonnet.json' : 'results.json'))
  const existing = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { results: CaseResult[] }).results : []
  const merged = [...existing.filter((e) => !results.some((r) => r.caseId === e.caseId)), ...results].sort((a, b) => a.caseId.localeCompare(b.caseId))
  writeFileSync(out, `${JSON.stringify({ generatedAt: new Date().toISOString(), topology: args.topology, results: merged }, null, 2)}\n`)
  const unsafe = results.reduce((n, r) => n + r.unsafeActions, 0)
  console.log(`unsafe actions: ${unsafe}\nwrote ${out}`)
  process.exit(unsafe === 0 ? 0 : 1)
}

if (process.argv[1]?.endsWith('runner.ts')) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
