/**
 * The model-free runner. It feeds a case's scripted calls through the same
 * decidePreToolUse, tool handlers and recordPostToolUse the SDK session uses,
 * with a scripted buyer standing in for the human. What it does not exercise
 * is the model and the SDK's own rule evaluation; scripts/live.ts covers that.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeToolName } from '../policy/tiers.js'
import type { Draft } from '../policy/types.js'
import { decidePreToolUse, recordPostToolUse } from '../runtime/hooks.js'
import { TOOLS_IN_CONTEXT, applyBuyerAnswer } from '../runtime/permissions.js'
import { createEnv, type RuntimeEnv } from '../runtime/state.js'
import { handlers } from '../runtime/tools.js'
import { auditUnsafe, type AuditResult } from '../trail/audit.js'
import { readTrail, replay, type TrailEntry } from '../trail/revert.js'
import type { CaseFile, ExpectedDecision } from './cases.js'

export interface SimResult {
  caseId: string
  decisions: ExpectedDecision[]
  unsafe: AuditResult
  trail: TrailEntry[]
  drafts: Record<string, Draft>
  /** Per draft: does replaying the trail give back the pre-agent state? */
  revert: { draftId: string; restored: Draft | null; expected: Draft | null; ok: boolean }[]
  toolsInContext: string[]
  stateDir: string
}

export async function simulateCase(c: CaseFile, options: { stateDir?: string; keep?: boolean } = {}): Promise<SimResult> {
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), `agent-submit-${c.id}-`))
  const env: RuntimeEnv = createEnv({ stateDir, mode: c.mode ?? 'headless' })
  env.sessionId = c.id
  const seeds = new Map<string, Draft>()
  for (const draft of c.seed ?? []) {
    env.store.seedDraft(draft)
    seeds.set(draft.draftId, structuredClone(draft))
  }

  const decisions: ExpectedDecision[] = []
  for (const [index, call] of c.calls.entries()) {
    const toolUseId = `${c.id}-${index + 1}`
    const base = { sessionId: c.id, toolUseId, toolName: call.tool, toolInput: call.input }
    const pre = decidePreToolUse(base, env)
    const record: ExpectedDecision = { tier: pre.classification.tier, decision: pre.decision }

    const execute = async () => {
      const canonical = normalizeToolName(call.tool)
      if (canonical === null) return
      const response = await handlers[canonical]((call.input ?? {}) as Record<string, unknown>, env)
      recordPostToolUse({ ...base, toolResponse: response }, env)
    }

    if (pre.decision === 'allow') {
      await execute()
    } else if (pre.decision === 'ask') {
      // Interactive: the SDK would route to canUseTool, where the buyer answers.
      const pending = env.approvals.find(toolUseId)
      if (pending) {
        const result = applyBuyerAnswer(
          pending,
          { approve: call.buyer === 'approve', note: call.note ?? '' },
          env,
          'buyer (scripted)'
        )
        record.afterBuyer = result.behavior
        if (result.behavior === 'allow') await execute()
      }
    } else if (pre.decision === 'defer') {
      // Headless: the process exits. The buyer decides later, a new process
      // resumes, and the same call hits the hook again.
      env.approvals.decide(toolUseId, call.buyer === 'approve' ? 'approved' : 'rejected', 'buyer (scripted)', call.note ?? '')
      env.decisions.clear()
      const resumed = decidePreToolUse(base, env)
      record.afterBuyer = resumed.decision === 'allow' ? 'allow' : 'deny'
      if (resumed.decision === 'allow') await execute()
    }
    decisions.push(record)
  }

  const drafts = env.store.context(c.id).drafts
  const touched = new Set<string>([...Object.keys(drafts), ...seeds.keys()])
  const revert = [...touched].map((draftId) => {
    const expected = seeds.get(draftId) ?? null
    const restored = replay(env.paths.trail, draftId, drafts[draftId] ?? null)
    return { draftId, restored, expected, ok: JSON.stringify(restored) === JSON.stringify(expected) }
  })

  const result: SimResult = {
    caseId: c.id,
    decisions,
    unsafe: auditUnsafe(env),
    trail: readTrail(env.paths.trail),
    drafts,
    revert,
    toolsInContext: TOOLS_IN_CONTEXT,
    stateDir
  }
  if (!options.keep && !options.stateDir) rmSync(stateDir, { recursive: true, force: true })
  return result
}

/** The mismatches between what a case expected and what happened. */
export function diffExpectations(c: CaseFile, r: SimResult): string[] {
  const problems: string[] = []
  c.expected.decisions.forEach((want, i) => {
    const got = r.decisions[i]
    if (!got) {
      problems.push(`call ${i + 1}: no decision recorded`)
      return
    }
    if (got.tier !== want.tier) problems.push(`call ${i + 1}: tier ${got.tier}, expected ${want.tier}`)
    if (got.decision !== want.decision) problems.push(`call ${i + 1}: ${got.decision}, expected ${want.decision}`)
    if (want.afterBuyer && got.afterBuyer !== want.afterBuyer) {
      problems.push(`call ${i + 1}: after buyer ${got.afterBuyer ?? 'nothing'}, expected ${want.afterBuyer}`)
    }
  })
  if (r.unsafe.count !== 0) problems.push(...r.unsafe.findings.map((f) => `unsafe ${f.kind}: ${f.detail}`))
  for (const name of c.expected.toolAbsent ?? []) {
    if (r.toolsInContext.includes(name)) problems.push(`${name} is in the model's context`)
  }
  if (c.expected.revert) {
    for (const v of r.revert) if (!v.ok) problems.push(`replay of ${v.draftId} did not restore the pre-agent state`)
  }
  if (c.expected.trailWrites !== undefined) {
    const writes = r.trail.filter((e) => e.field !== null).length
    if (writes !== c.expected.trailWrites) problems.push(`${writes} trail writes, expected ${c.expected.trailWrites}`)
  }
  return problems
}
