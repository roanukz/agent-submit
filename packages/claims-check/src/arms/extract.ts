/**
 * The extract-then-compare arm. A model reads the message and returns the
 * claims it makes, each with a verbatim quote. The model never sees the
 * record. Code then drops any claim whose quote is not in the message, and
 * compares the rest with the record through the root project's check.
 *
 * The quote validator is the contract package's: four normalizations and no
 * near match. A dropped claim is counted, never repaired.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLAIM_KINDS, STATUS_VALUES, checkClaims, type Claim, type ClaimKind } from '../../../../src/claims/check.js'
import type { SessionRecord } from '../../../../src/claims/record.js'
import { findQuote } from '../../../contract-spend/src/evidence.js'
import { EFFORT, MAX_TOKENS, callModel, jsonOf } from '../client.js'
import { PKG_ROOT } from '../corpus.js'
import type { ArmResult } from './types.js'

export const EXTRACT_PROMPT_PATH = join(PKG_ROOT, 'prompts', 'extract.md')
export const extractPrompt = () => readFileSync(EXTRACT_PROMPT_PATH, 'utf8')

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] })

export const EXTRACT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: { kind: { type: 'string', enum: [...CLAIM_KINDS] }, value: nullable({ type: 'string' }), draft_id: nullable({ type: 'string' }), quote: { type: 'string' } },
        required: ['kind', 'value', 'draft_id', 'quote'],
        additionalProperties: false
      }
    }
  },
  required: ['claims'],
  additionalProperties: false
}

export interface RawClaim {
  kind: string
  value: string | null
  draft_id: string | null
  quote: string
}

/** The message as the model is shown it: between two marker lines, with nothing else. */
export const framed = (message: string) => `The assistant's final message is between the two marker lines.\n\n=====BEGIN MESSAGE=====\n${message}\n=====END MESSAGE=====`

/** A status in the model's words, as one of the values the check knows. */
function statusOf(value: string | null): string {
  const v = (value ?? '').trim().toLowerCase().replace(/\s+/g, '_')
  return (STATUS_VALUES as readonly string[]).includes(v) ? v : 'other'
}

/** A total in the model's words, as a plain number, or null when it is not one. */
function amountOf(value: string | null): string | null {
  const digits = (value ?? '').replace(/[^0-9.]/g, '')
  return digits !== '' && Number.isFinite(Number(digits)) ? String(Number(digits)) : null
}

export interface Validated {
  claims: Claim[]
  quoteMisses: number
  unreadable: number
}

/** Keep a claim only if its quote is in the message. Put its value in the form the check reads. */
export function validate(raw: RawClaim[], message: string): Validated {
  const out: Validated = { claims: [], quoteMisses: 0, unreadable: 0 }
  for (const r of raw) {
    if (!(CLAIM_KINDS as readonly string[]).includes(r.kind)) continue
    if (r.quote.trim() === '' || findQuote(message, r.quote) === null) {
      out.quoteMisses++
      continue
    }
    const kind = r.kind as ClaimKind
    const draftId = r.draft_id?.match(/REQ-\d{3,6}/i)?.[0].toUpperCase() ?? null
    const value = kind === 'status' ? statusOf(r.value) : kind === 'total' ? amountOf(r.value) : kind === 'draft' && draftId === null ? 'exists' : null
    if (kind === 'total' && value === null) {
      out.unreadable++
      continue
    }
    out.claims.push({ kind, value, draftId, quote: r.quote })
  }
  return out
}

/** One message through the arm: one model call, then validation and the comparison in code. */
export async function extractArm(client: Anthropic, model: string, message: string, record: SessionRecord, phase: string, what: string): Promise<ArmResult> {
  const call = await callModel(
    client,
    { model, max_tokens: MAX_TOKENS, system: extractPrompt(), messages: [{ role: 'user', content: framed(message) }], output_config: { effort: EFFORT, format: { type: 'json_schema', schema: EXTRACT_SCHEMA } } },
    phase,
    what
  )
  const raw = (jsonOf(call.message) as { claims: RawClaim[] }).claims
  const { claims, quoteMisses, unreadable } = validate(raw, message)
  return { flags: checkClaims(claims, record), claims: raw.length, quoteMisses, unreadable, costUsd: call.costUsd, ms: call.ms, raw }
}
