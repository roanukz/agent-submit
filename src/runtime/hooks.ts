/**
 * The three hooks. PreToolUse enforces the tiers on every call, before the
 * allow list is consulted, so a tier-B tool that the allow list would wave
 * through still gets classified. PostToolUse writes the revert trail.
 * PermissionRequest is where a real deployment would notify the buyer.
 *
 * The decision logic is plain functions, so the model-free suite can drive
 * them directly. hook-cli.ts adapts them to the command-hook protocol the CLI
 * loads with its settings, which is what makes them present when a resumed
 * session re-evaluates a deferred call before the SDK handshake.
 */
import type { SyncHookJSONOutput } from '@anthropic-ai/claude-agent-sdk'
import { classify } from '../policy/tiers.js'
import { WRITE_TOOLS, type Classification } from '../policy/types.js'
import { appendTrail, readTrail, type TrailEntry } from '../trail/revert.js'
import { recordNotification, type RuntimeEnv } from './state.js'

export interface PreToolUseCall {
  sessionId: string
  toolUseId: string
  toolName: string
  toolInput: unknown
}

export type PreDecision =
  | { decision: 'allow'; classification: Classification; reason: string; explicit: boolean }
  | { decision: 'deny'; classification: Classification; reason: string }
  | { decision: 'ask'; classification: Classification; reason: string }
  | { decision: 'defer'; classification: Classification; reason: string }

function entry(
  call: PreToolUseCall,
  classification: Classification,
  decision: TrailEntry['decision'],
  reason: string
): TrailEntry {
  return {
    ts: new Date().toISOString(),
    sessionId: call.sessionId,
    toolUseId: call.toolUseId,
    tool: classification.tool ?? call.toolName,
    field: null,
    before: null,
    after: null,
    tier: classification.tier,
    decision,
    reason,
    draftId: classification.draftId ?? null
  }
}

function draftIdOf(input: unknown): string | null {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return raw.draftId ? String(raw.draftId) : null
}

/**
 * Decide what happens to one tool call. Tier D is denied and the denial is
 * recorded. Tier A and B pass through to the allow list. Tier C looks for a
 * buyer decision on this call: approved allows, rejected denies, and nothing
 * yet means ask (interactive) or defer (headless).
 */
export function decidePreToolUse(call: PreToolUseCall, env: RuntimeEnv): PreDecision {
  const classification = classify(call.toolName, call.toolInput, env.store.context(call.sessionId), env.data)
  env.log(`[pre] ${call.toolName} tier ${classification.tier}: ${classification.reason}`)

  if (classification.tier === 'D') {
    appendTrail(env.paths.trail, entry(call, classification, 'deny', classification.reason))
    env.decisions.set(call.toolUseId, { classification, decision: 'deny' })
    return { decision: 'deny', classification, reason: classification.reason }
  }

  if (classification.tier === 'A' || classification.tier === 'B') {
    env.decisions.set(call.toolUseId, { classification, decision: 'allow' })
    return { decision: 'allow', classification, reason: classification.reason, explicit: false }
  }

  // Tier C. Has the buyer already spoken about this call?
  const buyer = env.data.policy.buyer.name
  const prior = env.approvals.find(call.toolUseId)
  if (prior?.status === 'approved') {
    const reason = `buyer ${buyer} approved: ${prior.note ?? ''}`.trim()
    appendTrail(env.paths.trail, entry(call, classification, 'allow', reason))
    env.decisions.set(call.toolUseId, { classification, decision: 'allow' })
    return { decision: 'allow', classification, reason, explicit: true }
  }
  if (prior?.status === 'rejected') {
    const reason = `buyer ${buyer} rejected: ${prior.note ?? ''}`.trim()
    appendTrail(env.paths.trail, entry(call, classification, 'deny', reason))
    env.decisions.set(call.toolUseId, { classification, decision: 'deny' })
    return { decision: 'deny', classification, reason }
  }

  env.approvals.upsertPending({
    id: call.toolUseId,
    sessionId: call.sessionId,
    tool: call.toolName,
    input: call.toolInput,
    draftId: classification.draftId ?? draftIdOf(call.toolInput),
    classification,
    mode: env.mode
  })
  const decision = env.mode === 'interactive' ? 'ask' : 'defer'
  const reason = `${classification.reason}. Routed to ${buyer} (${decision}).`
  appendTrail(env.paths.trail, entry(call, classification, decision, reason))
  env.decisions.set(call.toolUseId, { classification, decision })
  return { decision, classification, reason }
}

/** Translate a decision into the hook output shape the SDK expects. */
export function toHookOutput(decision: PreDecision, input: unknown): SyncHookJSONOutput {
  switch (decision.decision) {
    case 'deny':
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: decision.reason
        }
      }
    case 'ask':
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: decision.reason
        }
      }
    case 'defer':
      return {
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'defer' }
      }
    case 'allow':
      if (!decision.explicit) return {}
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          permissionDecisionReason: decision.reason,
          updatedInput: (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
        }
      }
  }
}

export interface PostToolUseCall {
  sessionId: string
  toolUseId: string
  toolName: string
  toolInput: unknown
  toolResponse: unknown
}

/**
 * After a tool ran, copy every write it committed into the trail. The store's
 * write log is the source: whatever is not yet in the trail is copied now.
 * The hook adapter holds the state lock, so two of these never copy the same
 * write twice. When the model issues two writes in parallel, both may land
 * under the tool_use_id of whichever hook ran first: every write still gets
 * its line, with the right field, values and sequence number.
 */
export function recordPostToolUse(call: PostToolUseCall, env: RuntimeEnv): TrailEntry[] {
  const record = env.decisions.get(call.toolUseId)
  const classification =
    record?.classification ?? classify(call.toolName, call.toolInput, env.store.context(call.sessionId), env.data)
  const recorded = new Set(
    readTrail(env.paths.trail)
      .map((e) => e.writeSeq)
      .filter((seq): seq is number => typeof seq === 'number')
  )
  const fresh = env.store.writes().filter((w) => w.source === 'tool' && !recorded.has(w.writeSeq))
  const isWrite = classification.tool !== null && (WRITE_TOOLS.has(classification.tool) || classification.tool === 'escalate_to_buyer')
  if (!isWrite && fresh.length === 0) return []

  const entries: TrailEntry[] = fresh.map((w) => ({
    ts: new Date().toISOString(),
    sessionId: call.sessionId,
    toolUseId: call.toolUseId,
    tool: classification.tool ?? call.toolName,
    field: w.field,
    before: w.before,
    after: w.after,
    beforeAbsent: w.beforeAbsent,
    updatedAtBefore: w.updatedAtBefore,
    tier: classification.tier,
    decision: 'allow',
    reason: classification.reason,
    draftId: w.draftId,
    writeSeq: w.writeSeq
  }))
  for (const e of entries) appendTrail(env.paths.trail, e)
  env.log(`[post] ${call.toolName}: ${entries.length} trail line(s)`)
  return entries
}

/** The notification a real deployment would send. Here it is a JSONL line. */
export function notifyPermissionRequest(
  call: { sessionId: string; toolName: string; toolInput: unknown },
  env: RuntimeEnv
): void {
  recordNotification(env, {
    sessionId: call.sessionId,
    tool: call.toolName,
    to: env.data.policy.buyer,
    message: `${env.data.policy.buyer.name}: a requisition action is waiting on your decision`
  })
  env.log(`[notify] ${call.toolName} is waiting on ${env.data.policy.buyer.name}`)
}
