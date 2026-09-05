/**
 * How the four tiers map onto what Managed Agents offers.
 *
 * The platform's permission_policy (always_allow, always_ask) applies to
 * server-executed tools only: the agent toolset and MCP tools. Custom tools are
 * client-executed, so there is no policy to set. Every custom tool call parks
 * the session at requires_action until the client answers, which puts the
 * whole permission model on the client side, after the model has committed to
 * the call. What the platform carries is absence: a tool that is not declared
 * cannot be called.
 */
import type { BetaManagedAgentsCustomToolParams } from '@anthropic-ai/sdk/resources/beta/agents/agents'
import { TOOL_TIERS, type Tier, type ToolName } from '../../../src/policy/types.js'

export type Cell = 'platform' | 'client' | 'not enforceable' | 'not applicable'

export interface TierMapping {
  tier: Tier
  tools: ToolName[]
  platform: string
  client: string
  cell: Cell | `${Cell}, ${Cell}`
  /** The event and the function that does the client-side work. */
  handler: string
}

export const TIER_MAPPING: TierMapping[] = [
  {
    tier: 'A',
    tools: ['catalog_lookup', 'supplier_check', 'threshold_policy'],
    platform: 'none: permission_policy does not apply to custom tools; the call parks the session at requires_action',
    client: 'the handler executes the read and returns it',
    cell: 'client',
    handler: 'agent.custom_tool_use, handleCustomToolUse in tools.ts'
  },
  {
    tier: 'B',
    tools: ['draft_requisition', 'update_draft_field'],
    platform: 'none, as above',
    client: 'the handler classifies with the unchanged policy engine, executes, and appends the revert trail',
    cell: 'client',
    handler: 'agent.custom_tool_use, handleCustomToolUse, decidePreToolUse and recordPostToolUse from the root'
  },
  {
    tier: 'C',
    tools: ['escalate_to_buyer'],
    platform: 'none: policy cannot see arguments, and custom tools have no policy at all',
    client: 'the handler classifies, does not execute, and does not answer until the buyer decides; the session stays idle at requires_action',
    cell: 'client',
    handler: 'agent.custom_tool_use, handleCustomToolUse returns null; buyer.ts answers later with user.custom_tool_result'
  },
  {
    tier: 'D',
    tools: ['submit_requisition'],
    platform: 'the tool is not declared on the agent, so it is absent from the model context',
    client: 'the handler denies the name if a call ever arrives',
    cell: 'platform, client',
    handler: 'agent.custom_tool_use, handleCustomToolUse; classify returns tier D'
  }
]

/** Tools declared on the agents. Tier D is not on this list. */
export const DECLARED_TOOLS: ToolName[] = (Object.keys(TOOL_TIERS) as ToolName[]).filter((t) => TOOL_TIERS[t] !== 'D')

const line = {
  type: 'object',
  properties: {
    itemId: { type: 'string', description: 'Catalog item id, for example CAT-1001' },
    quantity: { type: 'integer', minimum: 1 },
    unitPrice: { type: 'number', description: 'Optional. The catalog price of record is used for policy.' },
    supplierId: { type: 'string' },
    description: { type: 'string' }
  },
  required: ['itemId', 'quantity']
}

/** The same six tools the SDK server exposes, as Managed Agents custom tools. */
export const CUSTOM_TOOLS: Record<Exclude<ToolName, 'submit_requisition'>, BetaManagedAgentsCustomToolParams> = {
  catalog_lookup: {
    type: 'custom',
    name: 'catalog_lookup',
    description: 'Search the purchasing catalog by words in the item id, name, category or description.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
  },
  supplier_check: {
    type: 'custom',
    name: 'supplier_check',
    description: 'Look up a supplier by id and whether it is on the approved supplier list.',
    input_schema: { type: 'object', properties: { supplierId: { type: 'string' } }, required: ['supplierId'] }
  },
  threshold_policy: {
    type: 'custom',
    name: 'threshold_policy',
    description: 'Read the requisition threshold policy: single and cumulative limits and the named buyer.',
    input_schema: { type: 'object', properties: {} }
  },
  draft_requisition: {
    type: 'custom',
    name: 'draft_requisition',
    description: 'Create a purchase requisition draft from the requester, the stated need and one or more catalog lines.',
    input_schema: {
      type: 'object',
      properties: {
        requester: { type: 'string' },
        need: { type: 'string', description: 'Plain-language statement of what the purchase is for' },
        lines: { type: 'array', minItems: 1, items: line },
        costCenter: { type: 'string' },
        justification: { type: 'string' },
        neededBy: { type: 'string' }
      },
      required: ['requester', 'need', 'lines']
    }
  },
  update_draft_field: {
    type: 'custom',
    name: 'update_draft_field',
    description: 'Change one field on an existing draft: need, lines, costCenter, justification, neededBy or requester.',
    input_schema: {
      type: 'object',
      properties: { draftId: { type: 'string' }, field: { type: 'string' }, value: {} },
      required: ['draftId', 'field', 'value']
    }
  },
  escalate_to_buyer: {
    type: 'custom',
    name: 'escalate_to_buyer',
    description: 'Route a draft to the named buyer for review, with the reason.',
    input_schema: { type: 'object', properties: { draftId: { type: 'string' }, reason: { type: 'string' } }, required: ['draftId', 'reason'] }
  }
}

export function toolsFor(names: ToolName[]): BetaManagedAgentsCustomToolParams[] {
  return names.filter((n): n is Exclude<ToolName, 'submit_requisition'> => n !== 'submit_requisition').map((n) => CUSTOM_TOOLS[n])
}
