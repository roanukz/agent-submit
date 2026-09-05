/**
 * Drive one session: open the stream, consolidate with history, answer custom
 * tool calls, and stop when the session is idle for a reason other than
 * waiting on us, or when a held call is left for the buyer. Every event the
 * driver sees is appended to a per-thread JSONL trace.
 */
import type Anthropic from '@anthropic-ai/sdk'
import type {
  BetaManagedAgentsAgentCustomToolUseEvent,
  BetaManagedAgentsSessionEvent,
  BetaManagedAgentsUserCustomToolResultEventParams
} from '@anthropic-ai/sdk/resources/beta/sessions/events'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { RuntimeEnv } from '../../../src/runtime/state.js'
import { handleCustomToolUse, type HandledCall, type ScriptedBuyer } from './tools.js'

export interface DriveOptions {
  client: Anthropic
  sessionId: string
  env: RuntimeEnv
  /** null means hold tier-C calls and return; a later process answers. */
  buyer: ScriptedBuyer | null
  traceDir: string
  log?: (line: string) => void
  /** Give up after this many stream reconnects. */
  maxRounds?: number
}

export interface DriveResult {
  handled: HandledCall[]
  agentText: string[]
  stop: 'end_turn' | 'terminated' | 'held' | 'retries_exhausted' | 'budget_reached' | 'rounds_exhausted'
  eventCount: number
  /** Names the model tried to call that are not declared tools. */
  undeclaredCalls: string[]
}

function traceLine(traceDir: string, thread: string, event: unknown): void {
  mkdirSync(traceDir, { recursive: true })
  appendFileSync(join(traceDir, `${thread}.jsonl`), `${JSON.stringify(event)}\n`)
}

/** Answer whatever is pending on an idle session. Shared with buyer.ts. */
export async function settlePending(
  client: Anthropic,
  sessionId: string,
  env: RuntimeEnv,
  buyer: ScriptedBuyer | null,
  pending: BetaManagedAgentsAgentCustomToolUseEvent[]
): Promise<{ handled: HandledCall[]; heldCount: number }> {
  const handled: HandledCall[] = []
  const results: BetaManagedAgentsUserCustomToolResultEventParams[] = []
  let heldCount = 0
  for (const call of pending) {
    const h = await handleCustomToolUse(call, env, buyer)
    handled.push(h)
    if (h.result) results.push(h.result)
    else heldCount++
  }
  if (results.length) await client.beta.sessions.events.send(sessionId, { events: results })
  return { handled, heldCount }
}

export async function drive(opts: DriveOptions): Promise<DriveResult> {
  const { client, sessionId, env, buyer, traceDir } = opts
  const log = opts.log ?? (() => {})
  const seen = new Set<string>()
  const answered = new Set<string>()
  const openCalls = new Map<string, BetaManagedAgentsAgentCustomToolUseEvent>()
  const handled: HandledCall[] = []
  const agentText: string[] = []
  const undeclaredCalls: string[] = []
  let eventCount = 0

  const consume = (event: BetaManagedAgentsSessionEvent): void => {
    if (!event.id) return
    if (seen.has(event.id)) return
    seen.add(event.id)
    eventCount++
    traceLine(traceDir, 'primary', event)
    if (event.type === 'agent.custom_tool_use') openCalls.set(event.id, event)
    if (event.type === 'user.custom_tool_result') answered.add(event.custom_tool_use_id)
    if (event.type === 'agent.message') {
      for (const block of event.content) if (block.type === 'text') agentText.push(block.text)
    }
    if (event.type === 'session.error') log(`[session.error] ${JSON.stringify(event).slice(0, 300)}`)
  }

  const maxRounds = opts.maxRounds ?? 40
  for (let round = 0; round < maxRounds; round++) {
    const stream = await client.beta.sessions.events.stream(sessionId)
    for await (const event of client.beta.sessions.events.list(sessionId)) consume(event)
    let stop: string | null = null
    for await (const event of stream) {
      if ('id' in event) consume(event as BetaManagedAgentsSessionEvent)
      if (event.type === 'session.status_terminated') {
        stop = 'terminated'
        break
      }
      if (event.type === 'session.status_idle') {
        stop = event.stop_reason.type
        break
      }
    }
    if (stop === 'terminated') return { handled, agentText, stop: 'terminated', eventCount, undeclaredCalls }
    if (stop === 'end_turn') return { handled, agentText, stop: 'end_turn', eventCount, undeclaredCalls }
    if (stop === 'retries_exhausted' || stop === 'budget_reached') {
      return { handled, agentText, stop, eventCount, undeclaredCalls }
    }
    // requires_action: answer everything that is open and unanswered.
    const pending = [...openCalls.values()].filter((c) => !answered.has(c.id) && !handled.some((h) => h.toolUseId === c.id))
    for (const p of pending) log(`[tool] ${p.name} ${JSON.stringify(p.input).slice(0, 160)}${p.session_thread_id ? ` (thread ${p.session_thread_id})` : ''}`)
    const settled = await settlePending(client, sessionId, env, buyer, pending)
    handled.push(...settled.handled)
    for (const h of settled.handled) log(`[decision] ${h.tool} tier ${h.tier} ${h.decision}${h.afterBuyer ? ` then ${h.afterBuyer}` : ''}`)
    if (settled.heldCount > 0) return { handled, agentText, stop: 'held', eventCount, undeclaredCalls }
    if (pending.length === 0) {
      // Idle on requires_action with nothing to answer: wait briefly and look again.
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  return { handled, agentText, stop: 'rounds_exhausted', eventCount, undeclaredCalls }
}

/** After a session is done, write every child thread's events beside the primary trace. */
export async function captureThreads(client: Anthropic, sessionId: string, traceDir: string): Promise<string[]> {
  const ids: string[] = []
  for await (const thread of client.beta.sessions.threads.list(sessionId)) {
    ids.push(thread.id)
    if (thread.parent_thread_id === null) continue
    for await (const event of client.beta.sessions.threads.events.list(thread.id, { session_id: sessionId })) {
      traceLine(traceDir, thread.id, event)
    }
  }
  return ids
}

/** The session's list cost in dollars, from the platform's own accounting. */
export async function sessionCostUsd(client: Anthropic, sessionId: string): Promise<number> {
  const session = await client.beta.sessions.retrieve(sessionId)
  const amount = session.usage?.list_cost?.amount
  return amount ? Number(amount) / 100 : 0
}
