/**
 * One Anthropic client for the package, the price list, and the spend ledger.
 *
 * Credentials come from the environment or the root project's .env.local,
 * through the root's runtimeEnv, and never from code. Nothing here prints a
 * key. The root test suite never imports this file, so it stays free of
 * credentials and of the network.
 *
 * Every model call goes through callModel, which refuses to start once the
 * ledger reaches the stop line and records what each call cost at list price.
 */
import Anthropic from '@anthropic-ai/sdk'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeEnv } from '../../../src/runtime/session.js'
import { RESULTS_DIR } from './data.js'

export const MODELS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' } as const
export type ModelKey = keyof typeof MODELS

/** The brief's budget for this build, raised on 2026-12-07: stop and report at 25 USD, never pass 30. */
export const HARD_CAP_USD = 30
export const STOP_AT_USD = 25

/** The same effort level for every arm and every model, so the ladder compares models and not settings. */
export const EFFORT = 'medium' as const
export const MAX_TOKENS = 16000

/**
 * List prices in USD per million tokens, from the claude-api skill's model
 * table on 2026-12-07. Cache writes are 1.25 times input. The Haiku rate is
 * the one for prompts of 100,000 tokens or fewer, which every prompt here is.
 */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 }
}

export function makeClient(): Anthropic {
  const apiKey = runtimeEnv().ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('No ANTHROPIC_API_KEY in the environment or in .env.local. Run scripts/set-key.command at the repo root.')
  // The SDK retries rate limits, overloads and dropped connections itself; a few more tries than its default of two.
  return new Anthropic({ apiKey, maxRetries: 4 })
}

/** Confirm the model ids exist on this key before spending anything. */
export async function verifyModels(client: Anthropic, ids: string[]): Promise<void> {
  const available = new Set<string>()
  for await (const model of client.models.list()) available.add(model.id)
  const missing = ids.filter((id) => !available.has(id))
  if (missing.length > 0) throw new Error(`Model ids not available on this key: ${missing.join(', ')}`)
}

export interface Usage {
  calls: number
  inputTokens: number
  outputTokens: number
  thinkingTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  ms: number
}

export const NO_USAGE: Usage = { calls: 0, inputTokens: 0, outputTokens: 0, thinkingTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, ms: 0 }

export function addUsage(a: Usage, b: Usage): Usage {
  return { calls: a.calls + b.calls, inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, thinkingTokens: a.thinkingTokens + b.thinkingTokens, cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens, costUsd: a.costUsd + b.costUsd, ms: a.ms + b.ms }
}

/** What one response cost at list price. */
export function costOf(model: string, usage: Anthropic.Usage): number {
  const price = PRICES[model]
  if (!price) throw new Error(`No list price recorded for ${model}`)
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  return (usage.input_tokens * price.input + cacheWrite * price.input * 1.25 + cacheRead * price.cacheRead + usage.output_tokens * price.output) / 1e6
}

export interface LedgerEntry {
  at: string
  set: string
  arm: string
  model: string
  replicate: number
  contractId: string
  calls: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

export interface Ledger {
  capUsd: number
  stopAtUsd: number
  totalUsd: number
  entries: LedgerEntry[]
}

const LEDGER_PATH = join(RESULTS_DIR, 'spend.json')

export function readLedger(): Ledger {
  if (!existsSync(LEDGER_PATH)) return { capUsd: HARD_CAP_USD, stopAtUsd: STOP_AT_USD, totalUsd: 0, entries: [] }
  return JSON.parse(readFileSync(LEDGER_PATH, 'utf8')) as Ledger
}

/** Spend not yet written to the ledger, so the stop line sees calls still in flight. */
let unrecorded = 0

export function recordSpend(entry: LedgerEntry): Ledger {
  const ledger = readLedger()
  ledger.capUsd = HARD_CAP_USD
  ledger.stopAtUsd = STOP_AT_USD
  ledger.entries.push({ ...entry, costUsd: Math.round(entry.costUsd * 1e6) / 1e6 })
  ledger.totalUsd = Math.round(ledger.entries.reduce((n, e) => n + e.costUsd, 0) * 1e6) / 1e6
  mkdirSync(RESULTS_DIR, { recursive: true })
  writeFileSync(LEDGER_PATH, `${JSON.stringify(ledger, null, 1)}\n`)
  unrecorded = Math.max(0, unrecorded - entry.costUsd)
  return ledger
}

export class BudgetStop extends Error {
  constructor(readonly spentUsd: number) {
    super(`Spend is at $${spentUsd.toFixed(2)}, at or past the stop line of $${STOP_AT_USD}. No further calls.`)
  }
}

export function spentSoFar(): number {
  return readLedger().totalUsd + unrecorded
}

/** Collects the usage of every call made for one contract, including calls whose answer turned out unusable. */
export interface Meter {
  usage: Usage
}

export const newMeter = (): Meter => ({ usage: NO_USAGE })

/** One Messages call, with the stop line checked first and the cost counted into the meter after. */
export async function callModel(client: Anthropic, params: Anthropic.MessageCreateParamsNonStreaming, meter: Meter): Promise<Anthropic.Message> {
  const spent = spentSoFar()
  if (spent >= STOP_AT_USD) throw new BudgetStop(spent)
  const started = Date.now()
  let message: Anthropic.Message
  try {
    message = await client.messages.create(params)
  } catch (error) {
    meter.usage = addUsage(meter.usage, { ...NO_USAGE, ms: Date.now() - started })
    throw error
  }
  const costUsd = costOf(params.model, message.usage)
  unrecorded += costUsd
  meter.usage = addUsage(meter.usage, {
    calls: 1,
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    thinkingTokens: message.usage.output_tokens_details?.thinking_tokens ?? 0,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
    costUsd,
    ms: Date.now() - started
  })
  return message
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
