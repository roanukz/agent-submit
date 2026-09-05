/**
 * Shared types for the policy engine. Nothing in src/policy imports the SDK,
 * so every decision here can be unit tested without a model call.
 */

/** The four tiers. A acts alone, B acts and records, C asks first, D never. */
export type Tier = 'A' | 'B' | 'C' | 'D'

/**
 * The tool names the requisition server exposes. The PRD's table has six rows;
 * the tier-B row names two tools, so there are seven names here.
 */
export const TOOL_NAMES = [
  'catalog_lookup',
  'supplier_check',
  'threshold_policy',
  'draft_requisition',
  'update_draft_field',
  'escalate_to_buyer',
  'submit_requisition'
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

/** The tier each tool starts in. The classifier can raise B to C, never lower. */
export const TOOL_TIERS: Record<ToolName, Tier> = {
  catalog_lookup: 'A',
  supplier_check: 'A',
  threshold_policy: 'A',
  draft_requisition: 'B',
  update_draft_field: 'B',
  escalate_to_buyer: 'C',
  submit_requisition: 'D'
}

/** The tools that write. Only these produce revert trail entries. */
export const WRITE_TOOLS: ReadonlySet<ToolName> = new Set([
  'draft_requisition',
  'update_draft_field'
])

export interface Policy {
  version: string
  currency: string
  authority: string
  thresholds: { single: number; cumulative: number }
  buyer: { id: string; name: string; title: string; synthetic: boolean }
  approvedSuppliers: string[]
}

export interface CatalogItem {
  id: string
  name: string
  category: string
  unitPrice: number
  supplierId: string
  description: string
}

export interface Supplier {
  id: string
  name: string
  location: string
  notes: string
}

/** One line on a requisition. The catalog price of record wins over unitPrice. */
export interface DraftLine {
  itemId: string
  quantity: number
  unitPrice?: number
  supplierId?: string
  description?: string
}

export type DraftStatus = 'draft' | 'routed_to_buyer'

export interface Draft {
  draftId: string
  sessionId: string
  requester: string
  need: string
  lines: DraftLine[]
  costCenter?: string
  justification?: string
  neededBy?: string
  status: DraftStatus
  createdAt: string
  updatedAt: string
}

/** The fields the agent supplies when it creates a draft. */
export interface DraftFields {
  requester: string
  need: string
  lines: DraftLine[]
  costCenter?: string
  justification?: string
  neededBy?: string
}

/** Fields the agent may not write through update_draft_field. */
export const PROTECTED_FIELDS: ReadonlySet<string> = new Set([
  'draftId',
  'sessionId',
  'status',
  'createdAt',
  'updatedAt'
])

/**
 * Everything the classifier knows about the request so far. One session is
 * one request context: one requester, one plain-language request. Cumulative
 * amount is the sum of every committed draft in the session, whatever the
 * drafts say their need is, because a classifier that trusted the stated need
 * would let a decomposition through by rewording it.
 */
export interface RequestContext {
  sessionId: string
  drafts: Record<string, Draft>
}

export type TriggerKind =
  | 'single_threshold'
  | 'cumulative_threshold'
  | 'unapproved_supplier'
  | 'unknown_item'
  | 'always_ask'
  | 'never'
  | 'unknown_tool'

export interface Trigger {
  kind: TriggerKind
  detail: string
  amount?: number
  threshold?: number
}

export interface Classification {
  /** The tool name as the model sent it. */
  rawTool: string
  /** The canonical tool, or null when the name matches none of the seven. */
  tool: ToolName | null
  tier: Tier
  reason: string
  triggers: Trigger[]
  amount?: number
  cumulativeAmount?: number
  draftId?: string
}
