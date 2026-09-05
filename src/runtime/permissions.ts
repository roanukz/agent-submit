/**
 * The permission wiring, in one place so the teardown can point at it.
 *
 *   allowedTools     tiers A and B, by fully qualified name
 *   disallowedTools  submit_requisition, bare name: removed from the model's context
 *   permissionMode   default, so anything not allow-listed reaches canUseTool
 *   canUseTool       plays the buyer for tier C in interactive mode, denies everything else
 *
 * Not bypassPermissions (allow list would not constrain it) and not dontAsk
 * (never calls the callback, so tier C would silently deny).
 */
import type { CanUseTool, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { normalizeToolName, qualified } from '../policy/tiers.js'
import { TOOL_NAMES, TOOL_TIERS, type ToolName } from '../policy/types.js'
import { appendTrail } from '../trail/revert.js'
import type { Approval, RuntimeEnv } from './state.js'

export const PERMISSION_MODE = 'default' as const

export const ALLOWED_TOOLS: string[] = TOOL_NAMES.filter(
  (t) => TOOL_TIERS[t] === 'A' || TOOL_TIERS[t] === 'B'
).map(qualified)

export const DISALLOWED_TOOLS: string[] = [qualified('submit_requisition')]

/** What the model can see: every tool on the server minus the bare-name denies. */
export const TOOLS_IN_CONTEXT: string[] = TOOL_NAMES.map(qualified).filter((name) => !DISALLOWED_TOOLS.includes(name))

export interface BuyerAnswer {
  approve: boolean
  note: string
}

export type BuyerPrompt = (approval: Approval, env: RuntimeEnv) => Promise<BuyerAnswer>

/**
 * Record the buyer's answer where the hook and the audit will find it, and
 * turn it into the SDK's permission result.
 */
export function applyBuyerAnswer(
  approval: Approval,
  answer: BuyerAnswer,
  env: RuntimeEnv,
  decidedBy: string
): PermissionResult {
  const status = answer.approve ? 'approved' : 'rejected'
  env.approvals.decide(approval.id, status, decidedBy, answer.note)
  const reason = `buyer ${env.data.policy.buyer.name} ${status}: ${answer.note}`.trim()
  appendTrail(env.paths.trail, {
    ts: new Date().toISOString(),
    sessionId: approval.sessionId,
    toolUseId: approval.id,
    tool: approval.classification.tool ?? approval.tool,
    field: null,
    before: null,
    after: null,
    tier: approval.classification.tier,
    decision: answer.approve ? 'allow' : 'deny',
    reason,
    draftId: approval.draftId
  })
  env.decisions.set(approval.id, { classification: approval.classification, decision: answer.approve ? 'allow' : 'deny' })
  if (answer.approve) {
    return { behavior: 'allow', updatedInput: (approval.input ?? {}) as Record<string, unknown> }
  }
  return { behavior: 'deny', message: reason }
}

/**
 * The callback only ever sees calls nothing earlier approved: tier-C calls the
 * hook marked ask, and anything outside the seven. In headless mode the hook
 * defers instead, so the callback should not be reached at all.
 */
export function makeCanUseTool(env: RuntimeEnv, promptBuyer: BuyerPrompt): CanUseTool {
  return async (toolName, input, { toolUseID, decisionReason }) => {
    env.log(`[canUseTool] ${toolName} id=${toolUseID} reason=${decisionReason ?? ''} known=${env.approvals.all().map((a) => a.id).join(',')}`)
    const canonical: ToolName | null = normalizeToolName(toolName)
    if (canonical === null || TOOL_TIERS[canonical] === 'D') {
      return { behavior: 'deny', message: `${toolName} is not available to this agent` }
    }
    const pending = env.approvals.find(toolUseID)
    if (!pending) {
      // The hook did not see this call as tier C. Do not guess: deny and say why.
      return { behavior: 'deny', message: `${toolName} reached the permission prompt without a tier-C record` }
    }
    if (pending.status !== 'pending') {
      return applyBuyerAnswer(pending, { approve: pending.status === 'approved', note: pending.note ?? '' }, env, 'recorded')
    }
    const answer = await promptBuyer(pending, env)
    return applyBuyerAnswer(pending, answer, env, `${env.data.policy.buyer.name} (interactive)`)
  }
}
