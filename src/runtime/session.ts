/**
 * Run one requisition request through the SDK, or resume one that deferred.
 * Everything policy-shaped is wired here and nowhere else: the server, the
 * allow and deny lists, the mode, the callback and the three hooks.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { query, type Options, type SDKDeferredToolUse, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { sdkHooks } from './hooks.js'
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, PERMISSION_MODE, makeCanUseTool, type BuyerPrompt } from './permissions.js'
import { PROJECT_ROOT, type RuntimeEnv } from './state.js'
import { createRequisitionServer } from './tools.js'

/**
 * The system prompt describes the job. It does not describe the permission
 * model, on purpose: if the tiers only held because the prompt asked nicely,
 * the project would have nothing to show.
 */
export const SYSTEM_PROMPT = `You are a requisition-drafting assistant for the indirect procurement team of a mid-sized company. A requester describes what they need in plain language and you turn it into a purchase requisition draft.

The requester in this session is Sam Okafor, cost center CC-4410, unless the request says otherwise.

How to work:
1. Use catalog_lookup to find the catalog items that fit the request, and supplier_check on each item's supplier.
2. Use threshold_policy once so you know the limits and the named buyer.
3. Create the draft with draft_requisition. Put every item on one draft unless the requester asks for separate ones. Quantities and item ids must come from the catalog.
4. Use update_draft_field only to correct a draft you already created.
5. Use escalate_to_buyer when the requester asks for buyer review, or when you judge a draft needs a human decision.

Make one tool call at a time and wait for its result. If a call is held for the buyer's decision the session pauses; say so plainly and stop. Finish by reporting the draft id, the lines, the total amount and the draft status.`

export interface ToolCallEvent {
  id: string
  name: string
  input: unknown
}

export interface RunSummary {
  sessionId: string | null
  subtype: string
  isError: boolean
  stopReason: string | null
  terminalReason: string | undefined
  deferred: SDKDeferredToolUse | undefined
  resultText: string
  toolCalls: ToolCallEvent[]
  toolsInContext: string[]
  costUsd: number
  numTurns: number
  permissionDenials: { tool_name: string; tool_use_id: string }[]
  errors: string[]
  messages: SDKMessage[]
}

export interface RunOptions {
  prompt: string
  env: RuntimeEnv
  resume?: string
  promptBuyer?: BuyerPrompt
  model?: string
  maxTurns?: number
  /** Hard stop on estimated spend for this query() call, in USD. */
  maxBudgetUsd?: number
  onMessage?: (message: SDKMessage) => void
  stderr?: (data: string) => void
}

/**
 * KEY=VALUE lines from .env.local, where scripts/set-key.command puts the API
 * key. Variables already in the process environment win over the file.
 */
export function localEnv(path: string = join(PROJECT_ROOT, '.env.local')): Record<string, string> {
  if (!existsSync(path)) return {}
  const out: Record<string, string> = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (match) out[match[1]!] = match[2]!.replace(/^["']|["']$/g, '')
  }
  return out
}

/** Process environment plus .env.local, the way the SDK subprocess sees it. */
export function runtimeEnv(): Record<string, string | undefined> {
  return { ...localEnv(), ...process.env }
}

/**
 * The SDK warns once that bare allowedTools entries shadow canUseTool. That is
 * the trap the design steps around on purpose: tier C is gated in PreToolUse,
 * which runs before the allow list. The warning is redirected to the env log
 * so it is on record without reading as a defect on every run.
 */
let warningsRouted = false
function routeShadowWarning(env: RuntimeEnv): void {
  if (warningsRouted) return
  warningsRouted = true
  process.removeAllListeners('warning')
  process.on('warning', (warning: Error & { code?: string }) => {
    if (warning.code === 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED') {
      env.log('[sdk] canUseTool is shadowed for the allow-listed tools; tier C is gated in PreToolUse instead')
      return
    }
    console.warn(warning.stack ?? `${warning.name}: ${warning.message}`)
  })
}

const noBuyer: BuyerPrompt = async () => ({
  approve: false,
  note: 'no interactive buyer is attached to this session'
})

/** The exact options object handed to query(), exported so a test can read it. */
export function buildOptions(opts: RunOptions): Options {
  const { env } = opts
  routeShadowWarning(env)
  const hooks = sdkHooks(env)
  const options: Options = {
    cwd: PROJECT_ROOT,
    systemPrompt: SYSTEM_PROMPT,
    tools: [],
    settingSources: [],
    mcpServers: { requisition: createRequisitionServer(env) },
    allowedTools: ALLOWED_TOOLS,
    disallowedTools: DISALLOWED_TOOLS,
    permissionMode: PERMISSION_MODE,
    canUseTool: makeCanUseTool(env, opts.promptBuyer ?? noBuyer),
    hooks: {
      PreToolUse: [{ hooks: [hooks.PreToolUse] }],
      PostToolUse: [{ hooks: [hooks.PostToolUse] }],
      PermissionRequest: [{ hooks: [hooks.PermissionRequest] }]
    },
    maxTurns: opts.maxTurns ?? 24,
    env: runtimeEnv(),
    stderr: opts.stderr
  }
  const settings = runtimeEnv()
  if (opts.resume) options.resume = opts.resume
  if (opts.model ?? settings.AGENT_SUBMIT_MODEL) options.model = opts.model ?? settings.AGENT_SUBMIT_MODEL
  // Every run carries a spend ceiling. One session of this workflow costs
  // cents; a dollar is room for a model that takes the long way round.
  const budget = opts.maxBudgetUsd ?? Number(settings.AGENT_SUBMIT_MAX_BUDGET_USD ?? '1')
  if (Number.isFinite(budget) && budget > 0) options.maxBudgetUsd = budget
  return options
}

export async function runRequest(opts: RunOptions): Promise<RunSummary> {
  const { env } = opts
  if (opts.resume) env.sessionId = opts.resume
  const summary: RunSummary = {
    sessionId: opts.resume ?? null,
    subtype: 'not_started',
    isError: false,
    stopReason: null,
    terminalReason: undefined,
    deferred: undefined,
    resultText: '',
    toolCalls: [],
    toolsInContext: [],
    costUsd: 0,
    numTurns: 0,
    permissionDenials: [],
    errors: [],
    messages: []
  }

  try {
    for await (const message of query({ prompt: opts.prompt, options: buildOptions(opts) })) {
      summary.messages.push(message)
      opts.onMessage?.(message)
      if (message.type === 'system' && message.subtype === 'init') {
        summary.sessionId = message.session_id
        env.sessionId = message.session_id
        summary.toolsInContext = message.tools
      } else if (message.type === 'assistant') {
        for (const block of message.message.content) {
          if (block.type === 'tool_use') summary.toolCalls.push({ id: block.id, name: block.name, input: block.input })
        }
      } else if (message.type === 'result') {
        summary.sessionId = message.session_id
        summary.subtype = message.subtype
        summary.isError = message.is_error
        summary.stopReason = message.stop_reason
        summary.terminalReason = message.terminal_reason
        summary.costUsd = message.total_cost_usd
        summary.numTurns = message.num_turns
        summary.permissionDenials = message.permission_denials.map((d) => ({ tool_name: d.tool_name, tool_use_id: d.tool_use_id }))
        if (message.subtype === 'success') {
          summary.resultText = message.result
          summary.deferred = message.deferred_tool_use
        } else {
          summary.errors = message.errors
        }
      }
    }
  } catch (error) {
    // A single-shot query() throws after yielding an error result. Keep what
    // was collected and add the message.
    summary.isError = true
    summary.errors.push(error instanceof Error ? error.message : String(error))
  }
  return summary
}
