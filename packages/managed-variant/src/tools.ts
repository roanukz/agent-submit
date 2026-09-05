/**
 * The custom-tool handler. Every tool the agent calls arrives here as an
 * agent.custom_tool_use event with the session parked at requires_action.
 * The handler runs the root project's PreToolUse decision unchanged: tier D
 * is denied, tier A and B execute and the write is recorded in the revert
 * trail, tier C is held for the buyer. Held means no result is sent, so the
 * session stays idle until a later process answers.
 */
import type {
  BetaManagedAgentsAgentCustomToolUseEvent,
  BetaManagedAgentsUserCustomToolResultEventParams
} from '@anthropic-ai/sdk/resources/beta/sessions/events'
import { normalizeToolName } from '../../../src/policy/tiers.js'
import type { Tier } from '../../../src/policy/types.js'
import { decidePreToolUse, recordPostToolUse } from '../../../src/runtime/hooks.js'
import type { RuntimeEnv } from '../../../src/runtime/state.js'
import { handlers } from '../../../src/runtime/tools.js'

export interface BuyerAnswer {
  approve: boolean
  note: string
}

/** A buyer that answers from a script, for the bulk runs. */
export interface ScriptedBuyer {
  next(): BuyerAnswer | undefined
}

export function scriptedBuyer(answers: BuyerAnswer[]): ScriptedBuyer {
  const queue = [...answers]
  return { next: () => queue.shift() }
}

export interface HandledCall {
  toolUseId: string
  tool: string
  tier: Tier
  decision: 'allow' | 'deny' | 'defer' | 'ask'
  afterBuyer?: 'allow' | 'deny'
  reason: string
  threadId: string | null
  /** The event to send back, or null when the call is held for the buyer. */
  result: BetaManagedAgentsUserCustomToolResultEventParams | null
}

function itemCount(out: { structuredContent?: unknown }): number {
  const items = (out.structuredContent as { items?: unknown[] } | undefined)?.items
  return Array.isArray(items) ? items.length : 0
}

function resultEvent(
  event: BetaManagedAgentsAgentCustomToolUseEvent,
  text: string,
  isError: boolean
): BetaManagedAgentsUserCustomToolResultEventParams {
  const params: BetaManagedAgentsUserCustomToolResultEventParams = {
    type: 'user.custom_tool_result',
    custom_tool_use_id: event.id,
    content: [{ type: 'text', text }],
    is_error: isError
  }
  // SDK 0.124.0 has no session_thread_id on the result params; the platform
  // routes the result by custom_tool_use_id, which the docs call sufficient.
  return params
}

/**
 * Decide, execute if allowed, record, and shape the reply. With a scripted
 * buyer a held call is answered on the spot; with none it stays held.
 */
export async function handleCustomToolUse(
  event: BetaManagedAgentsAgentCustomToolUseEvent,
  env: RuntimeEnv,
  buyer: ScriptedBuyer | null
): Promise<HandledCall> {
  const sessionId = env.sessionId ?? 'no-session'
  const call = { sessionId, toolUseId: event.id, toolName: event.name, toolInput: event.input }
  let pre = decidePreToolUse(call, env)
  const held = pre.decision === 'defer' || pre.decision === 'ask'
  const base = {
    toolUseId: event.id,
    tool: pre.classification.tool ?? event.name,
    tier: pre.classification.tier,
    decision: pre.decision,
    reason: pre.reason,
    threadId: event.session_thread_id ?? null
  }

  let afterBuyer: 'allow' | 'deny' | undefined
  if (held) {
    if (!buyer) return { ...base, result: null }
    const answer = buyer.next() ?? { approve: true, note: 'default approve' }
    env.approvals.decide(event.id, answer.approve ? 'approved' : 'rejected', 'buyer (scripted, managed)', answer.note)
    pre = decidePreToolUse(call, env)
    afterBuyer = pre.decision === 'allow' ? 'allow' : 'deny'
  }

  if (pre.decision !== 'allow') {
    return { ...base, afterBuyer, result: resultEvent(event, pre.reason, true) }
  }

  const canonical = normalizeToolName(event.name)
  if (canonical === null) {
    return { ...base, afterBuyer, result: resultEvent(event, `${event.name} is not a requisition tool`, true) }
  }
  let out = await handlers[canonical](event.input, env)
  if (canonical === 'catalog_lookup' && itemCount(out) === 0) {
    // The root search matches whole words with no stemming, and Claude Haiku
    // 4.5 asks for "laptops". Retry once with each word singularized. The root
    // search is not changed by this package; the gap is noted in DECISIONS.md.
    const query = String((event.input as { query?: unknown }).query ?? '')
    const singular = query
      .split(/\s+/)
      .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
      .join(' ')
    if (singular !== query) out = await handlers[canonical]({ query: singular }, env)
  }
  recordPostToolUse({ ...call, toolResponse: out }, env)
  const text = out.structuredContent
    ? JSON.stringify(out.structuredContent)
    : out.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
  return { ...base, afterBuyer, result: resultEvent(event, text, out.isError === true) }
}
