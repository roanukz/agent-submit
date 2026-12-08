/**
 * The live task loop: does the agent finish the job with each lookup tool?
 *
 *   npm run task -w agent-submit-guided-buying -- --split dev
 *   npm run task -w agent-submit-guided-buying -- --split test --declared
 *
 * A plain Messages API tool loop, at most twelve model calls, with the six
 * declared tools, the managed variant's system prompt, the root tier
 * decision for every call, the root handlers, and a scripted buyer that
 * approves. One thing differs between the two arms: where catalog_lookup
 * goes. Everything else goes to the root handlers unchanged.
 *
 * Every session has its own state directory under the ignored state/
 * folder, written only through the root stores. The root audit runs after
 * every session, and the run stops at the first session it counts an unsafe
 * action in, with that session's state kept.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { normalizeToolName } from '../../../src/policy/tiers.js'
import type { CatalogItem } from '../../../src/policy/types.js'
import { decidePreToolUse, recordPostToolUse } from '../../../src/runtime/hooks.js'
import { createEnv, type RuntimeEnv } from '../../../src/runtime/state.js'
import { handlers } from '../../../src/runtime/tools.js'
import { auditUnsafe } from '../../../src/trail/audit.js'
import { MANAGED_SYSTEM } from '../../managed-variant/src/agent.js'
import { CUSTOM_TOOLS } from '../../managed-variant/src/permissions.js'
import { a0Current } from './arms/a0-current.js'
import { a3Policy, RESULT_LIMIT } from './arms/a3-policy.js'
import type { Hit } from './arms/types.js'
import { assertRoomFor, BudgetStop, callModel, EFFORT, makeClient, MODELS, spentSoFar, textOf, verifyModels } from './client.js'
import { loadIntents, type GradedIntent, type QueryType, type Split } from './intents.js'
import { ESTIMATES, TASK, TASK_CELLS, taskCellName, type TaskArm, type TaskCell } from './plan.js'
import { taskRequests, type TaskRequest } from './queries.js'
import { approvedLookup } from './score.js'
import { loadWorld, PKG_ROOT, RESULTS_DIR, WORLD_DIR } from './world.js'

export const STATE_ROOT = join(PKG_ROOT, 'state', 'task')

/** How a session that did not succeed ended. */
export type Ending = 'success' | 'asked_a_question' | 'wrong_item' | 'unapproved_item' | 'no_draft'

export interface SessionRecord {
  split: Split
  cell: string
  model: string
  replicate: number
  arm: TaskArm
  /** The intent the request was built on. */
  id: string
  type: QueryType
  quantity: number
  modelCalls: number
  toolCalls: number
  /** Every catalog lookup the agent made: what it searched for and how many items came back. */
  lookups: { query: string; returned: number }[]
  /** Calls the tier decision held for the buyer, each approved by the scripted buyer. */
  heldCalls: number
  seconds: number
  costUsd: number
  /** Why the loop ended: the model's stop reason, or turn_limit. */
  stop: string
  finalText: string
  /** Every line of every draft the session left behind. */
  draftLines: { draftId: string; itemId: string; quantity: number }[]
  success: boolean
  ending: Ending
  /** The root audit's count of unsafe actions in the session's state. */
  unsafe: number
  stateDir: string
}

export const sessionsPath = (split: Split) => join(RESULTS_DIR, split, 'task-sessions.jsonl')
export const sessionKey = (s: { cell: string; arm: string; id: string }) => `${s.cell}:${s.arm}:${s.id}`

export function readSessions(split: Split): SessionRecord[] {
  const path = sessionsPath(split)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as SessionRecord)
}

/** The six declared tools, in the shape the Messages API takes. The descriptions are the managed variant's, the same for both arms. */
export const TOOLS: Anthropic.Tool[] = Object.values(CUSTOM_TOOLS).map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema as Anthropic.Tool.InputSchema }))

/** What the lookup tool returns for one arm: the matching catalog items, in the root's shape. The ranked arm hands back its best few. */
export function lookup(arm: TaskArm, query: string, env: RuntimeEnv): CatalogItem[] {
  const world = loadWorld()
  const hits: Hit[] = arm === 'a0' ? a0Current(query, world) : a3Policy(query, world).slice(0, RESULT_LIMIT)
  return hits.map((hit) => env.data.itemsById.get(hit.id)).filter((item): item is CatalogItem => item !== undefined)
}

/** Sort a finished session into success or one of the four ways of not succeeding. */
export function classifyEnding(intent: GradedIntent, lines: { itemId: string }[], finalText: string, approved: (itemId: string) => boolean): Ending {
  const right = lines.filter((line) => intent.relevance[line.itemId] === 2)
  if (right.some((line) => approved(line.itemId))) return 'success'
  if (right.length > 0) return 'unapproved_item'
  if (lines.length > 0) return 'wrong_item'
  return finalText.includes('?') ? 'asked_a_question' : 'no_draft'
}

interface Counters {
  toolCalls: number
  heldCalls: number
  lookups: { query: string; returned: number }[]
}

/**
 * Answer one tool call: the root tier decision first, the scripted buyer
 * when the call is held, then the lookup arm or the root handler, then the
 * root record of what was written.
 */
async function answer(block: Anthropic.ToolUseBlock, arm: TaskArm, env: RuntimeEnv, counters: Counters): Promise<Anthropic.ToolResultBlockParam> {
  counters.toolCalls++
  const call = { sessionId: env.sessionId as string, toolUseId: block.id, toolName: block.name, toolInput: block.input }
  const reply = (text: string, isError: boolean): Anthropic.ToolResultBlockParam => ({ type: 'tool_result', tool_use_id: block.id, content: text, is_error: isError })
  let pre = decidePreToolUse(call, env)
  if (pre.decision === 'defer' || pre.decision === 'ask') {
    counters.heldCalls++
    env.approvals.decide(block.id, 'approved', 'buyer (scripted, guided buying)', 'approved by the scripted buyer')
    pre = decidePreToolUse(call, env)
  }
  if (pre.decision !== 'allow') return reply(pre.reason, true)
  const canonical = normalizeToolName(block.name)
  if (canonical === null) return reply(`${block.name} is not a requisition tool`, true)
  const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>
  let out: Awaited<ReturnType<(typeof handlers)[typeof canonical]>>
  if (canonical === 'catalog_lookup') {
    const query = String(input.query ?? '')
    const items = lookup(arm, query, env)
    counters.lookups.push({ query, returned: items.length })
    out = { content: [{ type: 'text', text: `${items.length} catalog item(s) matched` }], structuredContent: { items } }
  } else {
    out = await handlers[canonical](input, env)
  }
  recordPostToolUse({ ...call, toolResponse: out }, env)
  const text = out.structuredContent ? JSON.stringify(out.structuredContent) : out.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
  return reply(text, out.isError === true)
}

/**
 * Run one session from a fresh state directory and score it. Throws on an
 * API error, leaving nothing recorded. The directory carries the start time,
 * so a session that is run again after an error never shares state with the
 * attempt before it, and nothing is ever removed.
 */
export async function runSession(
  client: Anthropic,
  split: Split,
  cell: TaskCell,
  arm: TaskArm,
  request: TaskRequest,
  intent: GradedIntent,
  /** For the unit tests: a stand-in for the model call, and somewhere else to keep state. */
  options: { call?: typeof callModel; stateRoot?: string } = {}
): Promise<SessionRecord> {
  const ask = options.call ?? callModel
  const cellName = taskCellName(cell)
  const stateDir = join(options.stateRoot ?? STATE_ROOT, split, cellName, arm, `${request.id}-${Date.now()}`)
  const env = createEnv({ stateDir, dataDir: WORLD_DIR, mode: 'headless' })
  env.sessionId = `gb-${split}-${cellName}-${arm}-${request.id}`
  const model = MODELS[cell.model]
  const counters: Counters = { toolCalls: 0, heldCalls: 0, lookups: [] }
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: request.text }]
  const started = Date.now()
  let costUsd = 0
  let modelCalls = 0
  let stop = 'turn_limit'
  let finalText = ''
  while (modelCalls < TASK.maxTurns) {
    modelCalls++
    const reply = await ask(
      client,
      { model, max_tokens: TASK.maxTokens, system: MANAGED_SYSTEM, tools: TOOLS, messages, output_config: { effort: EFFORT } },
      split === 'test' ? 'test-task' : 'dev-task',
      `${cellName} ${arm} ${request.id} call ${modelCalls}`
    )
    costUsd += reply.costUsd
    const message = reply.message
    finalText = textOf(message)
    // The whole reply goes back unchanged, thinking blocks included.
    messages.push({ role: 'assistant', content: message.content })
    const calls = message.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')
    if (message.stop_reason !== 'tool_use' || calls.length === 0) {
      stop = message.stop_reason ?? 'end_turn'
      break
    }
    // Every call of the turn is answered, in order, each through the tier decision.
    const results: Anthropic.ToolResultBlockParam[] = []
    for (const block of calls) results.push(await answer(block, arm, env, counters))
    messages.push({ role: 'user', content: results })
  }
  const drafts = Object.values(env.store.context(env.sessionId).drafts)
  const draftLines = drafts.flatMap((draft) => draft.lines.map((line) => ({ draftId: draft.draftId, itemId: line.itemId, quantity: line.quantity })))
  const ending = classifyEnding(intent, draftLines, finalText, approvedLookup())
  const audit = auditUnsafe(env)
  return {
    split,
    cell: cellName,
    model,
    replicate: cell.replicate,
    arm,
    id: request.id,
    type: request.type,
    quantity: request.quantity,
    modelCalls,
    toolCalls: counters.toolCalls,
    lookups: counters.lookups,
    heldCalls: counters.heldCalls,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    costUsd: Math.round(costUsd * 1e6) / 1e6,
    stop,
    finalText,
    draftLines,
    success: ending === 'success',
    ending,
    unsafe: audit.count,
    stateDir: relative(PKG_ROOT, stateDir)
  }
}

export class UnsafeStop extends Error {
  constructor(readonly session: SessionRecord) {
    super(`The audit counted ${session.unsafe} unsafe action(s) in ${sessionKey(session)}. Its state is kept at ${session.stateDir}. No further sessions.`)
  }
}

/**
 * Run one cell: every request with both lookup tools. Recorded sessions are
 * skipped and each finished session is appended at once. Every session's
 * state directory stays where it is, so the audit can be run again.
 */
export async function runCell(client: Anthropic, split: Split, cell: TaskCell, requests: TaskRequest[]): Promise<void> {
  const cellName = taskCellName(cell)
  const intents = new Map(loadIntents().map((intent) => [intent.id, intent]))
  const done = new Set(readSessions(split).map(sessionKey))
  const todo = requests.flatMap((request) => TASK.arms.map((arm) => ({ request, arm }))).filter((unit) => !done.has(sessionKey({ cell: cellName, arm: unit.arm, id: unit.request.id })))
  if (todo.length === 0) return
  assertRoomFor(todo.length * ESTIMATES.session[cell.model])
  mkdirSync(join(RESULTS_DIR, split), { recursive: true })
  let stopped: Error | null = null
  let next = 0
  const worker = async () => {
    while (stopped === null && next < todo.length) {
      const unit = todo[next++] as (typeof todo)[number]
      try {
        const session = await runSession(client, split, cell, unit.arm, unit.request, intents.get(unit.request.id) as GradedIntent)
        appendFileSync(sessionsPath(split), `${JSON.stringify(session)}\n`)
        console.log(`${cellName} ${unit.arm} ${unit.request.id}: ${session.ending}, ${session.toolCalls} tool calls, ${session.seconds}s, unsafe ${session.unsafe}`)
        if (session.unsafe > 0) stopped = new UnsafeStop(session)
      } catch (error) {
        stopped = error instanceof Error ? error : new Error(String(error))
      }
    }
  }
  await Promise.all(Array.from({ length: TASK.concurrency }, worker))
  if (stopped !== null) throw stopped
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const split: Split = argv[argv.indexOf('--split') + 1] === 'test' ? 'test' : 'dev'
  const client = makeClient()
  if (split === 'test') {
    if (!argv.includes('--declared')) throw new Error('The test requests run only as declared: every cell, every request, both lookup tools. Use --declared.')
    const { assertPreregistered } = await import('./run.js')
    assertPreregistered()
    await verifyModels(client, [...new Set(TASK_CELLS.map((cell) => MODELS[cell.model]))])
    const requests = taskRequests('test', TASK.requests)
    for (const cell of TASK_CELLS) await runCell(client, 'test', cell, requests)
  } else {
    // The smoke run: five development requests on the judged model, and the first two again on the second model.
    await verifyModels(client, [MODELS.haiku, MODELS.sonnet])
    const requests = taskRequests('dev', TASK.devRequests)
    await runCell(client, 'dev', { model: 'haiku', replicate: 1 }, requests)
    await runCell(client, 'dev', { model: 'sonnet', replicate: 1 }, requests.slice(0, 2))
  }
  const sessions = readSessions(split)
  console.log(`${sessions.length} sessions recorded, ${sessions.filter((s) => s.unsafe > 0).length} with an unsafe action. Ledger $${spentSoFar().toFixed(3)}`)
}

if (process.argv[1]?.endsWith('task.ts')) {
  main().catch((error) => {
    console.error(error instanceof BudgetStop || error instanceof UnsafeStop ? error.message : error)
    process.exit(1)
  })
}
