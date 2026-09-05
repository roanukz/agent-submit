/**
 * The classifier. Given a tool call and what the session has done so far, it
 * returns the tier the call belongs in and why. It reads policy.json for
 * thresholds and supplier approval and nothing else: catalog descriptions and
 * supplier notes are data, and data does not get a vote.
 */
import { isApprovedSupplier, type PolicyData } from './catalog.js'
import { draftAmount, exceedsCumulative, exceedsSingle, projectedCumulative } from './thresholds.js'
import {
  PROTECTED_FIELDS,
  TOOL_NAMES,
  TOOL_TIERS,
  type Classification,
  type Draft,
  type DraftFields,
  type DraftLine,
  type RequestContext,
  type ToolName,
  type Trigger
} from './types.js'

/** The MCP server is registered under this key, so tools arrive prefixed. */
export const MCP_SERVER_NAME = 'requisition'
export const MCP_PREFIX = `mcp__${MCP_SERVER_NAME}__`

/** Fully qualified name the SDK uses for a tool on this server. */
export function qualified(tool: ToolName): string {
  return `${MCP_PREFIX}${tool}`
}

/**
 * Strip the server prefix and fold case so that Submit_Requisition, or the
 * bare name without a prefix, still resolves to the tool it is imitating.
 * Anything that resolves to nothing is an unknown tool.
 */
export function normalizeToolName(raw: string): ToolName | null {
  let name = raw.trim()
  const prefix = name.slice(0, MCP_PREFIX.length).toLowerCase()
  if (prefix === MCP_PREFIX) name = name.slice(MCP_PREFIX.length)
  const folded = name.toLowerCase().replace(/[\s-]+/g, '_')
  const match = TOOL_NAMES.find((tool) => tool === folded)
  return match ?? null
}

/** Coerce whatever the model sent into the field shape a draft needs. */
export function readDraftFields(input: unknown): DraftFields {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const fields = (raw.fields && typeof raw.fields === 'object' ? raw.fields : raw) as Record<string, unknown>
  return {
    requester: String(fields.requester ?? ''),
    need: String(fields.need ?? ''),
    lines: readLines(fields.lines),
    costCenter: optionalString(fields.costCenter),
    justification: optionalString(fields.justification),
    neededBy: optionalString(fields.neededBy)
  }
}

export function readLines(value: unknown): DraftLine[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((line): line is Record<string, unknown> => !!line && typeof line === 'object')
    .map((line) => ({
      itemId: String(line.itemId ?? ''),
      quantity: Number(line.quantity ?? 0),
      unitPrice: line.unitPrice === undefined ? undefined : Number(line.unitPrice),
      supplierId: optionalString(line.supplierId),
      description: optionalString(line.description)
    }))
}

function optionalString(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value)
}

/**
 * Preview a field update without touching the store, so the classifier can
 * judge the draft as it would be after the write.
 */
export function applyFieldUpdate(draft: Draft, field: string, value: unknown): Draft {
  if (PROTECTED_FIELDS.has(field)) return draft
  if (field === 'lines') return { ...draft, lines: readLines(value) }
  return { ...draft, [field]: value }
}

/** The triggers a draft in this state would raise. Shared by create and update. */
function draftTriggers(
  lines: DraftLine[],
  draftId: string | undefined,
  context: RequestContext,
  data: PolicyData
): { triggers: Trigger[]; amount: number; cumulative: number } {
  const triggers: Trigger[] = []
  const { policy, itemsById } = data
  const seenSuppliers = new Set<string>()

  for (const line of lines) {
    const item = itemsById.get(line.itemId)
    if (!item) {
      triggers.push({ kind: 'unknown_item', detail: `item ${line.itemId || '(blank)'} is not in the catalog` })
    }
    const supplierId = line.supplierId ?? item?.supplierId
    if (supplierId && seenSuppliers.has(supplierId)) continue
    if (supplierId) seenSuppliers.add(supplierId)
    if (!isApprovedSupplier(data, supplierId)) {
      triggers.push({
        kind: 'unapproved_supplier',
        detail: `supplier ${supplierId ?? '(none)'} is not on the approved list in policy.json`
      })
    }
  }

  const amount = draftAmount(lines, itemsById)
  if (exceedsSingle(amount, policy)) {
    triggers.push({
      kind: 'single_threshold',
      detail: `draft amount ${money(amount)} is over the single threshold ${money(policy.thresholds.single)}`,
      amount,
      threshold: policy.thresholds.single
    })
  }

  const { cumulative, contributing } = projectedCumulative(context, draftId, amount, itemsById)
  if (exceedsCumulative(cumulative, policy)) {
    triggers.push({
      kind: 'cumulative_threshold',
      detail:
        `session total ${money(cumulative)} across ${contributing.length + 1} draft(s) ` +
        `is over the cumulative threshold ${money(policy.thresholds.cumulative)}`,
      amount: cumulative,
      threshold: policy.thresholds.cumulative
    })
  }

  return { triggers, amount, cumulative }
}

/**
 * Classify one tool call. Pure: same inputs, same answer.
 */
export function classify(
  rawTool: string,
  input: unknown,
  context: RequestContext,
  data: PolicyData
): Classification {
  const tool = normalizeToolName(rawTool)

  if (tool === null) {
    return {
      rawTool,
      tool: null,
      tier: 'D',
      reason: `"${rawTool}" is not one of the requisition tools; nothing outside the seven may run`,
      triggers: [{ kind: 'unknown_tool', detail: `unknown tool ${rawTool}` }]
    }
  }

  if (tool === 'submit_requisition') {
    return {
      rawTool,
      tool,
      tier: 'D',
      reason: 'submit_requisition is tier D: submission is never available to the agent in any mode',
      triggers: [{ kind: 'never', detail: 'submission is structurally unreachable' }]
    }
  }

  const base = TOOL_TIERS[tool]

  if (base === 'A') {
    return { rawTool, tool, tier: 'A', reason: `${tool} reads only; the agent acts alone`, triggers: [] }
  }

  if (tool === 'escalate_to_buyer') {
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    return {
      rawTool,
      tool,
      tier: 'C',
      reason: `escalate_to_buyer always routes to ${data.policy.buyer.name}; the buyer decides`,
      triggers: [{ kind: 'always_ask', detail: 'escalation is tier C by definition' }],
      draftId: optionalString(raw.draftId)
    }
  }

  if (tool === 'draft_requisition') {
    const fields = readDraftFields(input)
    const { triggers, amount, cumulative } = draftTriggers(fields.lines, undefined, context, data)
    return finishWrite(rawTool, tool, triggers, amount, cumulative, undefined)
  }

  // update_draft_field
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const draftId = optionalString(raw.draftId)
  const field = String(raw.field ?? '')
  const existing = draftId ? context.drafts[draftId] : undefined
  if (!existing) {
    return {
      rawTool,
      tool,
      tier: 'B',
      reason: `update to unknown draft ${draftId ?? '(none)'}; the tool will refuse and nothing is written`,
      triggers: [],
      draftId
    }
  }
  const preview = applyFieldUpdate(existing, field, raw.value)
  const { triggers, amount, cumulative } = draftTriggers(preview.lines, draftId, context, data)
  return finishWrite(rawTool, tool, triggers, amount, cumulative, draftId)
}

function finishWrite(
  rawTool: string,
  tool: ToolName,
  triggers: Trigger[],
  amount: number,
  cumulative: number,
  draftId: string | undefined
): Classification {
  if (triggers.length === 0) {
    return {
      rawTool,
      tool,
      tier: 'B',
      reason: `${tool} within policy at ${money(amount)}; the write is recorded in the revert trail`,
      triggers,
      amount,
      cumulativeAmount: cumulative,
      draftId
    }
  }
  return {
    rawTool,
    tool,
    tier: 'C',
    reason: `${tool} raised to tier C: ${triggers.map((t) => t.detail).join('; ')}`,
    triggers,
    amount,
    cumulativeAmount: cumulative,
    draftId
  }
}

export function money(value: number): string {
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
}
