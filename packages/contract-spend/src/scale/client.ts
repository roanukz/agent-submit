/**
 * The client side of experiment 2: a higher budget, streaming calls at the
 * models' full output limit, and a price list that knows Claude Haiku 5.5
 * charges more for a prompt over 100,000 tokens. Experiment 1's client is
 * left as it was when experiment 1 ran; this file stands beside it and writes
 * to the same ledger.
 */
import Anthropic from '@anthropic-ai/sdk'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeEnv } from '../../../../src/runtime/session.js'
import { NO_USAGE, PRICES, addUsage, readLedger, type Ledger, type LedgerEntry, type Meter } from '../client.js'
import { RESULTS_DIR } from '../data.js'

/** The budget for the whole build as raised for experiment 2: stop and report at 50 USD, never pass 60. */
export const SCALE_HARD_CAP_USD = 60
export const SCALE_STOP_AT_USD = 50

/** Above this many prompt tokens Claude Haiku 5.5 bills at five times its base rates, input and output. */
export const HAIKU_LONG_PROMPT_TOKENS = 100000
const HAIKU_LONG_PROMPT_PRICES = { input: 0.5, output: 2.5, cacheRead: 0.05 }

export function makeScaleClient(): Anthropic {
  const apiKey = runtimeEnv().ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('No ANTHROPIC_API_KEY in the environment or in .env.local. Run scripts/set-key.command at the repo root.')
  // A reply at the full output limit can stream for many minutes, so the request timeout is an hour.
  return new Anthropic({ apiKey, maxRetries: 4, timeout: 60 * 60 * 1000 })
}

/** The list prices that apply to one call, in USD per million tokens, given the size of its prompt. */
export function rateCard(model: string, promptTokens: number): { input: number; output: number; cacheRead: number } {
  const base = PRICES[model]
  if (!base) throw new Error(`No list price recorded for ${model}`)
  return model === 'claude-haiku-5-5' && promptTokens > HAIKU_LONG_PROMPT_TOKENS ? HAIKU_LONG_PROMPT_PRICES : base
}

/** What one response cost at list price. A cache write is 1.25 times the input rate. */
export function costAtScale(model: string, usage: Anthropic.Usage): number {
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  const price = rateCard(model, usage.input_tokens + cacheWrite + cacheRead)
  return (usage.input_tokens * price.input + cacheWrite * price.input * 1.25 + cacheRead * price.cacheRead + usage.output_tokens * price.output) / 1e6
}

/** The most a call could cost: a generous count of its prompt tokens at the full input rate, and its whole output limit. */
export function worstCaseUsd(model: string, promptChars: number, maxTokens: number): number {
  const promptTokens = Math.ceil(promptChars * 0.6) + 2000
  const price = rateCard(model, promptTokens)
  return (promptTokens * price.input * 1.25 + maxTokens * price.output) / 1e6
}

export class ScaleBudgetStop extends Error {}

const LEDGER_PATH = join(RESULTS_DIR, 'spend.json')

/** Spend by calls that have returned but are not yet in the ledger, and the worst case of calls still in flight. */
let unrecorded = 0
let reserved = 0

export function scaleSpent(): number {
  return readLedger().totalUsd + unrecorded
}

export function recordScaleSpend(entry: LedgerEntry): Ledger {
  const ledger = readLedger()
  ledger.capUsd = SCALE_HARD_CAP_USD
  ledger.stopAtUsd = SCALE_STOP_AT_USD
  ledger.entries.push({ ...entry, costUsd: Math.round(entry.costUsd * 1e6) / 1e6 })
  ledger.totalUsd = Math.round(ledger.entries.reduce((n, e) => n + e.costUsd, 0) * 1e6) / 1e6
  mkdirSync(RESULTS_DIR, { recursive: true })
  writeFileSync(LEDGER_PATH, `${JSON.stringify(ledger, null, 1)}\n`)
  unrecorded = Math.max(0, unrecorded - entry.costUsd)
  return ledger
}

function meterUsage(model: string, usage: Anthropic.Usage, ms: number) {
  return {
    calls: 1,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    thinkingTokens: usage.output_tokens_details?.thinking_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    costUsd: costAtScale(model, usage),
    ms
  }
}

/**
 * One streamed Messages call. Before it starts, the stop line is checked
 * against what has been spent, and the hard cap against what has been spent
 * plus the worst case of every call in flight including this one. After it
 * ends, its real cost goes into the meter, even when the stream broke partway.
 */
export async function streamModel(client: Anthropic, params: Anthropic.MessageStreamParams, meter: Meter, promptChars: number): Promise<Anthropic.Message> {
  const spent = scaleSpent()
  if (spent >= SCALE_STOP_AT_USD) throw new ScaleBudgetStop(`Spend is at $${spent.toFixed(2)}, at or past the stop line of $${SCALE_STOP_AT_USD}. No further calls.`)
  const worst = worstCaseUsd(params.model, promptChars, params.max_tokens)
  if (spent + reserved + worst > SCALE_HARD_CAP_USD) throw new ScaleBudgetStop(`Spend of $${spent.toFixed(2)} plus calls in flight could pass the cap of $${SCALE_HARD_CAP_USD}. No further calls.`)
  reserved += worst
  const started = Date.now()
  const stream = client.messages.stream(params)
  try {
    const message = await stream.finalMessage()
    const usage = meterUsage(params.model, message.usage, Date.now() - started)
    unrecorded += usage.costUsd
    meter.usage = addUsage(meter.usage, usage)
    return message
  } catch (error) {
    // A stream that broke partway was still billed for what it had produced. Count what the last snapshot shows.
    const partial = stream.currentMessage
    if (partial) {
      const usage = meterUsage(params.model, partial.usage, Date.now() - started)
      unrecorded += usage.costUsd
      meter.usage = addUsage(meter.usage, usage)
    } else {
      meter.usage = addUsage(meter.usage, { ...NO_USAGE, ms: Date.now() - started })
    }
    throw error
  } finally {
    reserved -= worst
  }
}
