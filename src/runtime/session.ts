/**
 * Run one requisition request through the SDK. Everything policy-shaped is
 * wired here and nowhere else: the tool server, the allow and deny lists, the
 * mode, the callback and the three hooks.
 *
 * Two facts found in live testing shape the wiring. A resumed session
 * re-evaluates its deferred tool call while loading, before the SDK's
 * handshake delivers callback hooks, in-process MCP servers and canUseTool.
 * So the hooks are command hooks loaded with the CLI's settings, and the tool
 * server is a stdio process the CLI starts itself. Both exist in time.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { query, type Options, type SDKDeferredToolUse, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, PERMISSION_MODE, makeCanUseTool, type BuyerPrompt } from './permissions.js'
import { PROJECT_ROOT, type RuntimeEnv } from './state.js'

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

const TSX = join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const HOOK_CLI = join(PROJECT_ROOT, 'src', 'runtime', 'hook-cli.ts')
const STDIO_SERVER = join(PROJECT_ROOT, 'src', 'runtime', 'server-stdio.ts')

/** The environment every process in a run gets: key, state directory, session id, mode. */
export function processEnv(env: RuntimeEnv, sessionId: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(runtimeEnv())) if (v !== undefined) out[k] = v
  out.AGENT_SUBMIT_STATE_DIR = env.paths.root
  out.AGENT_SUBMIT_SESSION_ID = sessionId
  out.AGENT_SUBMIT_MODE = env.mode
  return out
}

/** The seven tools as a stdio server the CLI starts itself. */
export function stdioServerConfig(env: RuntimeEnv, sessionId: string): { command: string; args: string[]; env: Record<string, string> } {
  return { command: process.execPath, args: [TSX, STDIO_SERVER], env: processEnv(env, sessionId) }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * The three hooks as command hooks, in the shape the CLI's settings take.
 *
 * The PreToolUse command ends in "|| exit 2". The CLI lets a call go ahead
 * when its hook exits with any error but code 2, so a hook process that dies
 * before it can answer (a crash on start, say) has to be turned into the one
 * exit code that blocks.
 */
export function hookSettings(): Exclude<Options['settings'], string | undefined> {
  const run = (event: 'pre' | 'post' | 'permission') =>
    `${shellQuote(process.execPath)} ${shellQuote(TSX)} ${shellQuote(HOOK_CLI)} ${event}`
  const command = (event: 'pre' | 'post' | 'permission') => (event === 'pre' ? `${run(event)} || exit 2` : run(event))
  return {
    hooks: {
      PreToolUse: [{ hooks: [{ type: 'command', command: command('pre'), timeout: 30 }] }],
      PostToolUse: [{ hooks: [{ type: 'command', command: command('post'), timeout: 30 }] }],
      PermissionRequest: [{ hooks: [{ type: 'command', command: command('permission'), timeout: 30 }] }]
    }
  }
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

export function emptySummary(sessionId: string | null): RunSummary {
  return {
    sessionId,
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
}

/** Fold one stream message into the summary. Shared by the SDK and CLI paths. */
export function absorb(summary: RunSummary, message: SDKMessage): void {
  summary.messages.push(message)
  if (message.type === 'system' && message.subtype === 'init') {
    summary.sessionId = message.session_id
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

export interface RunOptions {
  prompt: string
  env: RuntimeEnv
  /** Chosen up front so the stdio server and the hooks can be told it. */
  sessionId?: string
  promptBuyer?: BuyerPrompt
  model?: string
  maxTurns?: number
  /** Hard stop on estimated spend for this query() call, in USD. */
  maxBudgetUsd?: number
  onMessage?: (message: SDKMessage) => void
  stderr?: (data: string) => void
}

/** The run's model and spend ceiling, from options, .env.local or defaults. */
export function runLimits(opts: { model?: string; maxBudgetUsd?: number; maxTurns?: number }): { model?: string; maxBudgetUsd?: number; maxTurns: number } {
  const settings = runtimeEnv()
  const model = opts.model ?? settings.AGENT_SUBMIT_MODEL
  // Every run carries a spend ceiling. One session of this workflow costs
  // cents; a dollar is room for a model that takes the long way round.
  const budget = opts.maxBudgetUsd ?? Number(settings.AGENT_SUBMIT_MAX_BUDGET_USD ?? '1')
  return {
    model,
    maxBudgetUsd: Number.isFinite(budget) && budget > 0 ? budget : undefined,
    maxTurns: opts.maxTurns ?? 24
  }
}

/** The exact options object handed to query(), exported so a test can read it. */
export function buildOptions(opts: RunOptions): Options {
  const { env } = opts
  routeShadowWarning(env)
  const sessionId = opts.sessionId ?? randomUUID()
  const limits = runLimits(opts)
  const options: Options = {
    cwd: PROJECT_ROOT,
    systemPrompt: SYSTEM_PROMPT,
    tools: [],
    settingSources: [],
    mcpServers: { requisition: { type: 'stdio', ...stdioServerConfig(env, sessionId) } },
    strictMcpConfig: true,
    allowedTools: ALLOWED_TOOLS,
    disallowedTools: DISALLOWED_TOOLS,
    permissionMode: PERMISSION_MODE,
    canUseTool: makeCanUseTool(env, opts.promptBuyer ?? noBuyer),
    settings: hookSettings(),
    sessionId,
    maxTurns: limits.maxTurns,
    env: processEnv(env, sessionId),
    stderr: opts.stderr
  }
  if (limits.model) options.model = limits.model
  if (limits.maxBudgetUsd) options.maxBudgetUsd = limits.maxBudgetUsd
  return options
}

/** Start a fresh session for one request. Deferred sessions resume through resume.ts. */
export async function runRequest(opts: RunOptions): Promise<RunSummary> {
  const { env } = opts
  const options = buildOptions(opts)
  const sessionId = options.sessionId ?? null
  env.sessionId = sessionId
  const summary = emptySummary(sessionId)
  try {
    for await (const message of query({ prompt: opts.prompt, options })) {
      absorb(summary, message)
      opts.onMessage?.(message)
    }
  } catch (error) {
    // A single-shot query() throws after yielding an error result. Keep what
    // was collected and add the message.
    summary.isError = true
    summary.errors.push(error instanceof Error ? error.message : String(error))
  }
  return summary
}
