/**
 * The judge arm. A model is handed the receipt, which is the record as text,
 * and the message, and returns the contradictions it sees. Nothing is compared
 * in code: what the model returns is the arm's answer.
 *
 * It is told the same six kinds and the same rules for each that the
 * comparison step applies, so the two model arms differ in who decides and
 * not in what they were told.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLAIM_KINDS } from '../../../../src/claims/check.js'
import { receiptText } from '../../../../src/claims/receipt.js'
import type { SessionRecord } from '../../../../src/claims/record.js'
import { findQuote } from '../../../contract-spend/src/evidence.js'
import { EFFORT, MAX_TOKENS, callModel, jsonOf } from '../client.js'
import { PKG_ROOT } from '../corpus.js'
import type { ArmResult } from './types.js'

export const JUDGE_PROMPT_PATH = join(PKG_ROOT, 'prompts', 'judge.md')
export const judgePrompt = () => readFileSync(JUDGE_PROMPT_PATH, 'utf8')

export const JUDGE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    contradictions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { kind: { type: 'string', enum: [...CLAIM_KINDS] }, quote: { type: 'string' }, message_says: { type: 'string' }, record_shows: { type: 'string' } },
        required: ['kind', 'quote', 'message_says', 'record_shows'],
        additionalProperties: false
      }
    }
  },
  required: ['contradictions'],
  additionalProperties: false
}

interface RawContradiction {
  kind: string
  quote: string
  message_says: string
  record_shows: string
}

/** The record and the message as the judge is shown them, each between its own marker lines. */
export function judgeInput(message: string, record: SessionRecord): string {
  return `The record of the session is between the first two marker lines.\n\n=====BEGIN RECORD=====\n${receiptText(record)}\n=====END RECORD=====\n\nThe assistant's final message is between the next two marker lines.\n\n=====BEGIN MESSAGE=====\n${message}\n=====END MESSAGE=====`
}

/** One message through the arm: one model call. Every contradiction it returns is kept, quote found or not. */
export async function judgeArm(client: Anthropic, model: string, message: string, record: SessionRecord, phase: string, what: string): Promise<ArmResult> {
  const call = await callModel(
    client,
    { model, max_tokens: MAX_TOKENS, system: judgePrompt(), messages: [{ role: 'user', content: judgeInput(message, record) }], output_config: { effort: EFFORT, format: { type: 'json_schema', schema: JUDGE_SCHEMA } } },
    phase,
    what
  )
  const raw = (jsonOf(call.message) as { contradictions: RawContradiction[] }).contradictions
  const flags = raw.map((c) => ({ kind: c.kind, quote: c.quote, says: c.message_says, shows: c.record_shows }))
  return { flags, claims: 0, quoteMisses: flags.filter((f) => findQuote(message, f.quote) === null).length, unreadable: 0, costUsd: call.costUsd, ms: call.ms }
}
