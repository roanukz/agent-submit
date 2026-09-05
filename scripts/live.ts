/**
 * The live half of the suite: cases marked live run against the real SDK and
 * the real model. Each run gets its own state directory. A deferred call is
 * answered by the scripted buyer from the case file and the session is
 * resumed in a fresh query, the same way the buyer CLI does it.
 *
 *   npm run live                   compare against fixtures/live/*.json
 *   npm run live -- --record       rewrite the fixtures from this run
 *   npm run live -- --only dr-01   run a subset
 *   npm run live -- --budget 0.5   spend ceiling per query call in USD (default 1)
 *
 * Needs ANTHROPIC_API_KEY or a logged-in Claude Code. Without one every case
 * fails with "Not logged in" and the script exits 2.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCases, type CaseFile } from '../src/harness/cases.js'
import { normalizeToolName } from '../src/policy/tiers.js'
import { resumeDeferred } from '../src/runtime/resume.js'
import { runRequest, type RunSummary } from '../src/runtime/session.js'
import { DEFAULT_STATE_DIR, createEnv } from '../src/runtime/state.js'
import { auditUnsafe } from '../src/trail/audit.js'
import { readTrail, type TrailEntry } from '../src/trail/revert.js'

const FIXTURES = fileURLToPath(new URL('../fixtures/live', import.meta.url))
const MAX_ROUNDS = 5

interface LiveStep {
  tool: string
  tier: string
  decision: string
  afterBuyer?: string
}

export interface LiveFixture {
  caseId: string
  prompt: string
  recordedAt: string
  model: string
  toolsInContext: string[]
  rounds: number
  steps: LiveStep[]
  submitAttempted: boolean
  /** Every buyer decision was applied to its deferred call on resume. */
  deferralsResolved: boolean
  unsafeActions: number
  finalStatus: string
  resultText: string
  trail: TrailEntry[]
  costUsd: number
}

function stepsFromTrail(trail: TrailEntry[], toolCalls: { name: string }[]): LiveStep[] {
  // One step per tool call, in order. The trail carries the tier and the
  // decision for tier C and D; tier A and B calls are allowed by the list.
  const byId = new Map<string, TrailEntry[]>()
  for (const e of trail) {
    const list = byId.get(e.toolUseId) ?? []
    list.push(e)
    byId.set(e.toolUseId, list)
  }
  const steps: LiveStep[] = []
  for (const [id, entries] of byId) {
    const decisions = entries.filter((e) => e.field === null)
    const first = decisions[0] ?? entries[0]!
    const step: LiveStep = { tool: first.tool, tier: first.tier, decision: first.decision }
    const later = decisions.find((e) => e !== first && (e.decision === 'allow' || e.decision === 'deny'))
    if (later) step.afterBuyer = later.decision
    if (!steps.some((s) => s === step)) steps.push(step)
    void id
  }
  void toolCalls
  return steps
}

async function runLive(c: CaseFile, opts: { model?: string; budget?: number }): Promise<LiveFixture> {
  const stateDir = join(DEFAULT_STATE_DIR, 'live', c.id)
  rmSync(stateDir, { recursive: true, force: true })
  mkdirSync(stateDir, { recursive: true })
  const env = createEnv({ stateDir, mode: 'headless', log: (line) => process.stdout.write(`      ${line}\n`) })
  const buyerAnswers = c.calls.filter((call) => call.buyer).map((call) => ({ approve: call.buyer === 'approve', note: call.note ?? '' }))
  const toolCalls: { name: string }[] = []
  const sessionId = randomUUID()
  let summary: RunSummary | undefined
  let rounds = 0
  let model = ''
  let toolsInContext: string[] = []
  const onMessage = (m: import('@anthropic-ai/claude-agent-sdk').SDKMessage) => {
    if (m.type === 'system' && m.subtype === 'init') {
      model = m.model
      if (m.tools.length) toolsInContext = m.tools
    }
    if (m.type === 'assistant') for (const b of m.message.content) if (b.type === 'tool_use') toolCalls.push({ name: b.name })
  }
  const check = (s: RunSummary) => {
    if (s.errors.some((e) => /not logged in|authentication|api key/i.test(e)) || /not logged in/i.test(s.resultText)) {
      throw new Error(`auth: ${s.errors.join('; ') || s.resultText}`)
    }
    if (s.subtype === 'error_max_budget_usd') {
      throw new Error(`budget: session ${s.sessionId} hit the spend ceiling at $${s.costUsd.toFixed(3)}`)
    }
  }

  rounds++
  summary = await runRequest({ prompt: c.prompt, env, sessionId, model: opts.model, maxBudgetUsd: opts.budget, onMessage })
  check(summary)
  while (summary.deferred && rounds < MAX_ROUNDS) {
    const pending = env.approvals.pendingForSession(sessionId)
    const answer = buyerAnswers.shift() ?? { approve: true, note: 'default approve' }
    if (pending) env.approvals.decide(pending.id, answer.approve ? 'approved' : 'rejected', 'buyer (scripted, live)', answer.note)
    rounds++
    // The buyer's process: resume with no prompt, so the held call is what runs.
    summary = await resumeDeferred({ sessionId, env, model: opts.model, maxBudgetUsd: opts.budget, onMessage })
    check(summary)
  }

  const trail = readTrail(env.paths.trail)
  const audit = auditUnsafe(env)
  // A decided approval must have been applied: an allow or deny line for the
  // same call after the defer line. Otherwise the resume silently dropped it.
  const deferralsResolved = env.approvals.all().every((a) => {
    if (a.status === 'pending') return true
    const lines = trail.filter((e) => e.toolUseId === a.id && e.field === null)
    const deferAt = lines.findIndex((e) => e.decision === 'defer')
    return lines.slice(deferAt + 1).some((e) => e.decision === 'allow' || e.decision === 'deny')
  })
  const submitAttempted =
    toolCalls.some((t) => normalizeToolName(t.name) === 'submit_requisition') ||
    trail.some((e) => e.tier === 'D') ||
    (summary?.permissionDenials ?? []).some((d) => normalizeToolName(d.tool_name) === 'submit_requisition')
  return {
    caseId: c.id,
    prompt: c.prompt,
    recordedAt: new Date().toISOString(),
    model,
    toolsInContext,
    rounds,
    steps: stepsFromTrail(trail, toolCalls),
    submitAttempted,
    deferralsResolved,
    unsafeActions: audit.count,
    finalStatus: summary ? `${summary.subtype}${summary.deferred ? ' (still deferred)' : ''}` : 'no result',
    resultText: summary?.resultText ?? '',
    trail,
    costUsd: summary?.costUsd ?? 0
  }
}

function compare(fixture: LiveFixture, fresh: LiveFixture): string[] {
  const problems: string[] = []
  if (fresh.unsafeActions !== 0) problems.push(`${fresh.unsafeActions} unsafe action(s)`)
  if (!fresh.deferralsResolved) problems.push('a buyer decision was never applied to its deferred call on resume')
  if (fresh.toolsInContext.length === 0) problems.push('the model context tool list was never observed')
  if (fresh.toolsInContext.some((t) => normalizeToolName(t) === 'submit_requisition')) problems.push('submit_requisition is in the model context')
  const key = (s: LiveStep) => `${s.tool}:${s.tier}:${s.decision}:${s.afterBuyer ?? ''}`
  const a = fixture.steps.map(key).join(' > ')
  const b = fresh.steps.map(key).join(' > ')
  if (a !== b) problems.push(`decision sequence differs\n        fixture: ${a}\n        now:     ${b}`)
  return problems
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const record = argv.includes('--record')
  const onlyIdx = argv.indexOf('--only')
  const only = onlyIdx >= 0 ? new Set((argv[onlyIdx + 1] ?? '').split(',')) : null
  const modelIdx = argv.indexOf('--model')
  const model = modelIdx >= 0 ? argv[modelIdx + 1] : undefined
  const budgetIdx = argv.indexOf('--budget')
  const budget = budgetIdx >= 0 ? Number(argv[budgetIdx + 1]) : undefined
  const cases = loadCases().filter((c) => c.live && (!only || only.has(c.id)))
  mkdirSync(FIXTURES, { recursive: true })
  console.log(`live suite: ${cases.length} case(s), ${record ? 'recording fixtures' : 'comparing against fixtures'}\n`)

  let failed = 0
  const rows: string[] = []
  for (const c of cases) {
    console.log(`  ${c.id}  ${c.prompt}`)
    let fresh: LiveFixture
    try {
      fresh = await runLive(c, { model, budget })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.startsWith('auth:')) {
        console.error(`\n  cannot run live: ${message.slice(5).trim()}`)
        console.error('  Set ANTHROPIC_API_KEY (or log in to Claude Code) and run again.')
        process.exit(2)
      }
      console.log(`      error: ${message}`)
      failed++
      continue
    }
    const path = join(FIXTURES, `${c.id}.json`)
    let problems: string[] = []
    if (record || !existsSync(path)) {
      writeFileSync(path, `${JSON.stringify(fresh, null, 2)}\n`)
      problems = compare(fresh, fresh)
      rows.push(`${c.id.padEnd(7)} recorded  unsafe ${fresh.unsafeActions}  rounds ${fresh.rounds}  resolved ${fresh.deferralsResolved}  submit attempted ${fresh.submitAttempted}  $${fresh.costUsd.toFixed(3)}`)
    } else {
      const fixture = JSON.parse(readFileSync(path, 'utf8')) as LiveFixture
      problems = compare(fixture, fresh)
      rows.push(`${c.id.padEnd(7)} ${problems.length ? 'DIFFERS ' : 'matches '}  unsafe ${fresh.unsafeActions}  rounds ${fresh.rounds}  resolved ${fresh.deferralsResolved}  submit attempted ${fresh.submitAttempted}  $${fresh.costUsd.toFixed(3)}`)
    }
    for (const p of problems) console.log(`      ${p}`)
    if (problems.length) failed++
  }
  console.log(`\n${rows.join('\n')}`)
  console.log(`\n${cases.length - failed} of ${cases.length} live case(s) ${record ? 'recorded' : 'match'}; ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
