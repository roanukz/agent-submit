/**
 * One Anthropic client for the package, the price list, and the spend ledger.
 *
 * Credentials come from the environment or the root project's .env.local,
 * through the root's runtimeEnv, and never from code. Nothing here prints a
 * key. The root test suite never calls a function in this file that touches
 * the network.
 *
 * Every model call goes through callModel, which refuses to start once the
 * ledger reaches the stop line and writes what the call cost, at list price,
 * to results/spend.json before it returns.
 */
import Anthropic from '@anthropic-ai/sdk'
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeEnv } from '../../../src/runtime/session.js'
import { RESULTS_DIR } from './world.js'

export const MODELS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5' } as const
export type ModelKey = keyof typeof MODELS

/** The budget for this build, raised on 2026-12-07: stop and report at 32 USD, never pass 40. */
export const HARD_CAP_USD = 40
export const STOP_AT_USD = 32

/** The same effort level for every call, so a comparison is of arms and not of settings. */
export const EFFORT = 'medium' as const
export const MAX_TOKENS = 8000

/**
 * List prices in USD per million tokens, from the claude-api skill's model
 * table dated 2026-11-03. Cache writes are 1.25 times input. The Haiku rate is
 * the one for prompts of 100,000 tokens or fewer, which every prompt here is.
 */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 }
}

export function makeClient(): Anthropic {
  const apiKey = runtimeEnv().ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('No ANTHROPIC_API_KEY in the environment or in .env.local. Run scripts/set-key.command at the repo root.')
  // The SDK retries rate limits, overloads and dropped connections itself; a few more tries than its default of two.
  return new Anthropic({ apiKey, maxRetries: 5 })
}

/** Confirm the model ids exist on this key before spending anything. */
export async function verifyModels(client: Anthropic, ids: string[]): Promise<void> {
  const available = new Set<string>()
  for await (const model of client.models.list()) available.add(model.id)
  const missing = ids.filter((id) => !available.has(id))
  if (missing.length > 0) throw new Error(`Model ids not available on this key: ${missing.join(', ')}`)
}

/** What one response cost at list price. */
export function costOf(model: string, usage: Anthropic.Usage): number {
  const price = PRICES[model]
  if (!price) throw new Error(`No list price recorded for ${model}`)
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  return (usage.input_tokens * price.input + cacheWrite * price.input * 1.25 + cacheRead * price.cacheRead + usage.output_tokens * price.output) / 1e6
}

/** One line of the ledger: one model call. */
export interface LedgerEntry {
  at: string
  /** writer, dev, test-offline or test-task. */
  phase: string
  /** What the call was for: an arm and a query, or a session and its turn. */
  what: string
  model: string
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  costUsd: number
}

export interface Ledger {
  capUsd: number
  stopAtUsd: number
  totalUsd: number
  entries: LedgerEntry[]
}

export const LEDGER_PATH = join(RESULTS_DIR, 'spend.json')

export function readLedger(): Ledger {
  if (!existsSync(LEDGER_PATH)) return { capUsd: HARD_CAP_USD, stopAtUsd: STOP_AT_USD, totalUsd: 0, entries: [] }
  return JSON.parse(readFileSync(LEDGER_PATH, 'utf8')) as Ledger
}

/**
 * Hold a lock directory while the ledger is read and rewritten, so two
 * processes that spend at the same time cannot lose each other's lines. A lock
 * left behind by a process that died is taken over after about ten seconds.
 */
function withLedgerLock<T>(work: () => T): T {
  mkdirSync(RESULTS_DIR, { recursive: true })
  const lock = `${LEDGER_PATH}.lock`
  const pause = new Int32Array(new SharedArrayBuffer(4))
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(lock)
      break
    } catch {
      if (tries > 400) rmdirSync(lock)
      else Atomics.wait(pause, 0, 0, 25)
    }
  }
  try {
    return work()
  } finally {
    rmdirSync(lock)
  }
}

/** Append one entry and rewrite the file. Called once per model call. */
export function recordSpend(entry: LedgerEntry): Ledger {
  return withLedgerLock(() => {
    const ledger = readLedger()
    ledger.capUsd = HARD_CAP_USD
    ledger.stopAtUsd = STOP_AT_USD
    ledger.entries.push({ ...entry, costUsd: Math.round(entry.costUsd * 1e6) / 1e6 })
    ledger.totalUsd = Math.round(ledger.entries.reduce((n, e) => n + e.costUsd, 0) * 1e6) / 1e6
    // Written beside the ledger and moved into place, so a reader never sees half a file.
    writeFileSync(`${LEDGER_PATH}.next`, `${JSON.stringify(ledger, null, 1)}\n`)
    renameSync(`${LEDGER_PATH}.next`, LEDGER_PATH)
    return ledger
  })
}

export class BudgetStop extends Error {
  constructor(readonly spentUsd: number, readonly neededUsd: number = 0) {
    super(`Spend is at $${spentUsd.toFixed(2)} and the next step needs about $${neededUsd.toFixed(2)}: that reaches the stop line of $${STOP_AT_USD}. No further calls.`)
  }
}

export function spentSoFar(): number {
  return readLedger().totalUsd
}

/** Refuse a step whose estimated cost would carry the ledger to the stop line. */
export function assertRoomFor(estimateUsd: number): void {
  const spent = spentSoFar()
  if (spent + estimateUsd >= STOP_AT_USD) throw new BudgetStop(spent, estimateUsd)
}

export interface CallResult {
  message: Anthropic.Message
  costUsd: number
  ms: number
}

/** One Messages call: the stop line is checked first and the cost is in the ledger before this returns. */
export async function callModel(client: Anthropic, params: Anthropic.MessageCreateParamsNonStreaming, phase: string, what: string): Promise<CallResult> {
  assertRoomFor(0)
  const started = Date.now()
  const message = await client.messages.create(params)
  const ms = Date.now() - started
  const costUsd = costOf(params.model, message.usage)
  const cached = (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0)
  recordSpend({ at: new Date().toISOString(), phase, what, model: params.model, inputTokens: message.usage.input_tokens, cachedInputTokens: cached, outputTokens: message.usage.output_tokens, costUsd })
  return { message, costUsd, ms }
}

/** The text of a reply, read by block type because a reply may open with thinking blocks. */
export function textOf(message: Anthropic.Message): string {
  return message.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('')
}

/** Parse a structured-output reply. Throws with the stop reason when the reply is not usable JSON. */
export function jsonOf(message: Anthropic.Message): unknown {
  if (message.stop_reason === 'refusal') throw new Error(`refusal: ${message.stop_details?.category ?? 'no category'}`)
  if (message.stop_reason === 'max_tokens') throw new Error('reply cut off at max_tokens')
  return JSON.parse(textOf(message))
}

/** An answer the model gave that cannot be used: a refusal, a reply cut off, or JSON that does not parse. */
export const unusable = (error: unknown) => error instanceof SyntaxError || (error instanceof Error && /^(refusal|reply cut off)/.test(error.message))
