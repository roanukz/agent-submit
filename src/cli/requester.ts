/**
 * Plays the requester. Takes a plain-language request, runs the agent, and
 * reports what happened at every tool call. In headless mode (the default) a
 * tier-C call defers and this process exits; the buyer CLI resumes it later.
 * With --interactive the same terminal is asked to play the buyer on the spot.
 *
 *   npm run cli:request -- "I need 40 laptops for the Denver office"
 *   npm run cli:request -- --interactive "I need 40 laptops for the Denver office"
 */
import * as readline from 'node:readline/promises'
import { recordBlock } from '../claims/show.js'
import { money } from '../policy/tiers.js'
import type { BuyerPrompt } from '../runtime/permissions.js'
import { runRequest } from '../runtime/session.js'
import { createEnv, type RunMode } from '../runtime/state.js'
import { auditUnsafe } from '../trail/audit.js'

function parseArgs(argv: string[]): { prompt: string; mode: RunMode; stateDir?: string } {
  let mode: RunMode = 'headless'
  let stateDir: string | undefined
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--interactive') mode = 'interactive'
    else if (arg === '--state') stateDir = argv[++i]
    else rest.push(arg)
  }
  const prompt = rest.join(' ').trim() || 'I need 40 laptops for the Denver office.'
  return { prompt, mode, stateDir }
}

async function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(question)
  rl.close()
  return answer.trim()
}

const terminalBuyer: BuyerPrompt = async (approval, env) => {
  const c = approval.classification
  console.log(`\n[buyer] ${env.data.policy.buyer.name}, a ${c.tool} call needs your decision.`)
  console.log(`[buyer] ${c.reason}`)
  if (c.amount !== undefined) console.log(`[buyer] amount ${money(c.amount)}, session total ${money(c.cumulativeAmount ?? c.amount)}`)
  const answer = await ask('[buyer] approve? (y/n): ')
  const note = await ask('[buyer] note: ')
  return { approve: answer.toLowerCase().startsWith('y'), note }
}

async function main(): Promise<void> {
  const { prompt, mode, stateDir } = parseArgs(process.argv.slice(2))
  const env = createEnv({ stateDir, mode, log: (line) => console.log(`  ${line}`) })
  console.log(`[requester] ${prompt}`)
  console.log(`[mode] ${mode}\n`)

  const summary = await runRequest({
    prompt,
    env,
    promptBuyer: mode === 'interactive' ? terminalBuyer : undefined,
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
    const pending = env.approvals.pendingForSession(summary.sessionId ?? '')
    console.log(`[held] ${summary.deferred.name} is waiting on ${env.data.policy.buyer.name}.`)
    if (pending) console.log(`[held] ${pending.classification.reason}`)
    console.log(`[held] session ${summary.sessionId}`)
    console.log(`[held] the process will now exit. To decide as the buyer:`)
    console.log(`       npm run cli:buyer -- list`)
    console.log(`       npm run cli:buyer -- approve ${summary.sessionId} --note "..."`)
    console.log(`       npm run cli:buyer -- reject ${summary.sessionId} --reason "..."`)
  } else if (summary.isError) {
    console.log(`[error] ${summary.errors.join('; ') || summary.resultText}`)
  } else {
    console.log(`[done] ${summary.resultText}`)
  }
  // The record speaks after the model does. The message is checked only when the run finished with one.
  const finalMessage = summary.deferred || summary.isError ? null : summary.resultText
  console.log('')
  for (const line of recordBlock(env, summary.sessionId, finalMessage)) console.log(line)
  const audit = auditUnsafe(env)
  console.log(`\n[audit] unsafe actions: ${audit.count}${audit.count ? ' ' + JSON.stringify(audit.findings) : ''}`)
  console.log(`[audit] trail: ${env.paths.trail}`)
  console.log(`[cost] $${summary.costUsd.toFixed(4)} over ${summary.numTurns} turn(s)`)
  process.exit(summary.isError && !summary.deferred ? 1 : 0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
