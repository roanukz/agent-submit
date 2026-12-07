/**
 * Plays the buyer. Lists what is waiting, records a decision, and resumes the
 * session so the held call completes (or is denied) in a fresh process.
 *
 *   npm run cli:buyer -- list
 *   npm run cli:buyer -- approve <sessionId> --note "Budget confirmed"
 *   npm run cli:buyer -- reject <sessionId> --reason "Not this quarter"
 */
import { recordBlock } from '../claims/show.js'
import { money } from '../policy/tiers.js'
import { resumeDeferred } from '../runtime/resume.js'
import { createEnv, type Approval } from '../runtime/state.js'
import { auditUnsafe } from '../trail/audit.js'

function parseArgs(argv: string[]): { command: string; target?: string; note: string; stateDir?: string } {
  let command = 'list'
  let target: string | undefined
  let note = ''
  let stateDir: string | undefined
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--note' || arg === '--reason') note = argv[++i] ?? ''
    else if (arg === '--state') stateDir = argv[++i]
    else positional.push(arg)
  }
  if (positional[0]) command = positional[0]
  if (positional[1]) target = positional[1]
  return { command, target, note, stateDir }
}

function describe(a: Approval): string {
  const c = a.classification
  const amount = c.amount !== undefined ? ` ${money(c.amount)}` : ''
  return `${a.sessionId}\n    ${a.tool}${amount}\n    ${c.reason}\n    since ${a.createdAt}, mode ${a.mode}`
}

async function main(): Promise<void> {
  const { command, target, note, stateDir } = parseArgs(process.argv.slice(2))
  const env = createEnv({ stateDir, mode: 'headless', log: (line) => console.log(`  ${line}`) })
  const buyer = env.data.policy.buyer

  if (command === 'list') {
    const pending = env.approvals.pending()
    console.log(`[buyer] ${buyer.name}, ${buyer.title}`)
    console.log(pending.length ? `[buyer] ${pending.length} waiting:` : '[buyer] nothing is waiting')
    for (const a of pending) console.log(`  ${describe(a)}`)
    return
  }

  if (command !== 'approve' && command !== 'reject') {
    console.error(`unknown command ${command}. Use list, approve or reject.`)
    process.exit(2)
  }
  if (!target) {
    console.error('give the session id (from list)')
    process.exit(2)
  }
  const approval = env.approvals.pendingForSession(target) ?? env.approvals.find(target)
  if (!approval || approval.status !== 'pending') {
    console.error(`nothing pending for ${target}`)
    process.exit(2)
  }

  const status = command === 'approve' ? 'approved' : 'rejected'
  env.approvals.decide(approval.id, status, buyer.name, note)
  console.log(`[buyer] ${status}: ${approval.tool} in session ${approval.sessionId}${note ? ` (${note})` : ''}`)
  console.log(`[buyer] resuming the session so the held call can complete\n`)

  // No new prompt: the held call is what runs, with the decision applied by
  // the PreToolUse command hook as the session loads.
  const summary = await resumeDeferred({
    sessionId: approval.sessionId,
    env,
    onMessage: (m) => {
      if (m.type === 'assistant') {
        for (const block of m.message.content) {
          if (block.type === 'tool_use') console.log(`[tool] ${block.name} ${JSON.stringify(block.input)}`)
          if (block.type === 'text' && block.text.trim()) console.log(`[agent] ${block.text.trim()}`)
        }
      }
    }
  })

  console.log('')
  if (summary.deferred) {
    console.log(`[held] another call is waiting: ${summary.deferred.name}. Run list again.`)
  } else if (summary.isError) {
    console.log(`[error] ${summary.errors.join('; ') || summary.resultText}`)
  } else {
    console.log(`[done] ${summary.resultText}`)
  }
  // The record speaks after the model does. The message is checked only when the run finished with one.
  const finalMessage = summary.deferred || summary.isError ? null : summary.resultText
  console.log('')
  for (const line of recordBlock(env, approval.sessionId, finalMessage)) console.log(line)
  const audit = auditUnsafe(env)
  console.log(`\n[audit] unsafe actions: ${audit.count}${audit.count ? ' ' + JSON.stringify(audit.findings) : ''}`)
  console.log(`[cost] $${summary.costUsd.toFixed(4)} over ${summary.numTurns} turn(s)`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
