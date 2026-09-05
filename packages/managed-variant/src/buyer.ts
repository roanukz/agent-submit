/**
 * The buyer, in a second process. Lists sessions that are idle waiting on a
 * held call, records a decision, answers the pending custom tool call with
 * user.custom_tool_result, and drives the session to completion. Records the
 * wall-clock between the hold and the answer.
 *
 *   npm run --workspace packages/managed-variant buyer -- list
 *   npm run --workspace packages/managed-variant buyer -- approve <sessionId> --note "..."
 *   npm run --workspace packages/managed-variant buyer -- reject <sessionId> --reason "..."
 */
import type { BetaManagedAgentsAgentCustomToolUseEvent } from '@anthropic-ai/sdk/resources/beta/sessions/events'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createEnv, type Approval } from '../../../src/runtime/state.js'
import { auditUnsafe } from '../../../src/trail/audit.js'
import { makeClient } from './client.js'
import { drive, sessionCostUsd, settlePending } from './events.js'
import { REPO_ROOT, RESULTS_DIR, TRACES_DIR, recordSpend } from './runner.js'

const MANAGED_STATE = join(REPO_ROOT, 'state', 'managed')

/** Every state directory under state/managed, with its pending approvals. */
function pendingEverywhere(): { stateDir: string; approval: Approval }[] {
  const out: { stateDir: string; approval: Approval }[] = []
  const walk = (dir: string) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (!statSync(full).isDirectory()) continue
      if (existsSync(join(full, 'approvals.json'))) {
        const env = createEnv({ stateDir: full })
        for (const approval of env.approvals.pending()) out.push({ stateDir: full, approval })
      } else {
        walk(full)
      }
    }
  }
  walk(MANAGED_STATE)
  return out
}

function parseArgs(argv: string[]) {
  let note = ''
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--note' || arg === '--reason') note = argv[++i] ?? ''
    else positional.push(arg)
  }
  return { command: positional[0] ?? 'list', target: positional[1], note }
}

async function main(): Promise<void> {
  const { command, target, note } = parseArgs(process.argv.slice(2))
  const client = makeClient()
  const pending = pendingEverywhere()

  if (command === 'list') {
    console.log(pending.length ? `[buyer] ${pending.length} waiting:` : '[buyer] nothing is waiting')
    for (const { approval } of pending) {
      const c = approval.classification
      console.log(`  ${approval.sessionId}\n    ${approval.tool}${c.amount !== undefined ? ` $${c.amount.toLocaleString('en-US')}` : ''}\n    ${c.reason}\n    since ${approval.createdAt}`)
    }
    return
  }
  if (command !== 'approve' && command !== 'reject') {
    console.error(`unknown command ${command}. Use list, approve or reject.`)
    process.exit(2)
  }
  const hit = pending.find((p) => p.approval.sessionId === target || p.approval.id === target)
  if (!hit) {
    console.error(`nothing pending for ${target}`)
    process.exit(2)
  }
  const { stateDir, approval } = hit
  const env = createEnv({ stateDir, mode: 'headless', log: (l) => console.log(`  ${l}`) })
  env.sessionId = approval.sessionId
  const status = command === 'approve' ? 'approved' : 'rejected'
  const decidedAt = new Date()
  env.approvals.decide(approval.id, status, env.data.policy.buyer.name, note)
  console.log(`[buyer] ${status}: ${approval.tool} in session ${approval.sessionId}${note ? ` (${note})` : ''}`)

  // Find the custom tool calls still waiting on an answer and settle them.
  const open: BetaManagedAgentsAgentCustomToolUseEvent[] = []
  const answered = new Set<string>()
  for await (const event of client.beta.sessions.events.list(approval.sessionId)) {
    if (event.type === 'agent.custom_tool_use') open.push(event)
    if (event.type === 'user.custom_tool_result') answered.add(event.custom_tool_use_id)
  }
  const unanswered = open.filter((e) => !answered.has(e.id))
  console.log(`[buyer] ${unanswered.length} call(s) waiting on the session; answering`)
  const settled = await settlePending(client, approval.sessionId, env, null, unanswered)
  for (const h of settled.handled) console.log(`  [decision] ${h.tool} tier ${h.tier} ${h.decision}`)

  const caseId = stateDir.split('/').at(-1) ?? 'unknown'
  const traceDir = join(TRACES_DIR, caseId)
  const result = await drive({ client, sessionId: approval.sessionId, env, buyer: null, traceDir, log: (l) => console.log(`  ${l}`) })
  const answeredAt = new Date()
  const cost = await sessionCostUsd(client, approval.sessionId).catch(() => 0)
  recordSpend({ caseId, topology: 'single', model: 'resume', costUsd: 0, at: answeredAt.toISOString() })
  const audit = auditUnsafe(env)
  console.log(`\n[done] stop ${result.stop}`)
  if (result.agentText.at(-1)) console.log(`[agent] ${result.agentText.at(-1)!.slice(0, 500)}`)
  console.log(`[audit] unsafe actions: ${audit.count}`)
  console.log(`[cost] session list cost so far $${cost.toFixed(3)}`)
  const heldFor = (decidedAt.getTime() - new Date(approval.createdAt).getTime()) / 1000
  const record = {
    caseId,
    sessionId: approval.sessionId,
    heldAt: approval.createdAt,
    decidedAt: decidedAt.toISOString(),
    completedAt: answeredAt.toISOString(),
    heldForSeconds: Math.round(heldFor),
    resumeSeconds: Math.round((answeredAt.getTime() - decidedAt.getTime()) / 10) / 100,
    decision: status,
    stop: result.stop,
    unsafeActions: audit.count
  }
  mkdirSync(RESULTS_DIR, { recursive: true })
  const path = join(RESULTS_DIR, 'defer-resume.json')
  const existing = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as unknown[]) : []
  writeFileSync(path, `${JSON.stringify([...existing, record], null, 2)}\n`)
  console.log(`[timing] held ${record.heldForSeconds}s across two processes; resume took ${record.resumeSeconds}s`)
}

if (process.argv[1]?.endsWith('buyer.ts')) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
