/**
 * The three model arms as they run at scale. The prompts are experiment 1's
 * files, unchanged, and each call is built the same way as in experiment 1:
 * the same system prompt, the same documents block, the same invoice line
 * format, the same answer schema and the same effort. What changes is the
 * output limit, which is the most the model allows, with the reply streamed.
 *
 * An answer cut off at that limit is a result. It is recorded as cut off and
 * is never retried in a different shape.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { AUDIT_SCHEMA, EXTRACTION_SCHEMA, documentsBlock, invoiceLinesBlock } from '../arms/schemas.js'
import { EFFORT, textOf, type Meter } from '../client.js'
import type { ArmInput, Invoice } from '../terms.js'
import { streamModel } from './client.js'
import { CHUNK_LINES, SCALE_MAX_TOKENS } from './plan.js'

export interface Answer {
  /** The parsed JSON, or null when there is no usable answer. */
  raw: unknown
  /** True when the reply stopped at the output limit. */
  cutOff: boolean
  stopReason: string | null
  outputTokens: number
  /** Set when the reply was neither usable nor cut off: a refusal or JSON that does not parse. */
  error?: string
}

function answerOf(message: Anthropic.Message): Answer {
  const base = { stopReason: message.stop_reason, outputTokens: message.usage.output_tokens }
  if (message.stop_reason === 'max_tokens') return { ...base, raw: null, cutOff: true }
  if (message.stop_reason === 'refusal') return { ...base, raw: null, cutOff: false, error: `refusal: ${message.stop_details?.category ?? 'no category'}` }
  try {
    return { ...base, raw: JSON.parse(textOf(message)), cutOff: false }
  } catch {
    return { ...base, raw: null, cutOff: false, error: 'the reply is not valid JSON' }
  }
}

const AUDIT_ASK = 'Audit every invoice line against the contract.'
const linesBlock = (input: ArmInput) => `<invoice_lines>\n${invoiceLinesBlock(input)}\n</invoice_lines>`

/** The pipeline's one extraction call for a contract and its amendments. */
export async function extractAtScale(client: Anthropic, model: string, system: string, input: ArmInput, meter: Meter): Promise<Answer> {
  const content = `${documentsBlock(input)}\n\nExtract the documents, the freight position and every price term.`
  const message = await streamModel(client, { model, max_tokens: SCALE_MAX_TOKENS, system, messages: [{ role: 'user', content }], output_config: { effort: EFFORT, format: { type: 'json_schema', schema: EXTRACTION_SCHEMA } } }, meter, system.length + content.length)
  return answerOf(message)
}

/** The whole-contract reader: every document and every invoice line in one call. */
export async function wholeContract(client: Anthropic, model: string, system: string, input: ArmInput, meter: Meter): Promise<Answer> {
  const content = `${documentsBlock(input)}\n\n${linesBlock(input)}\n\n${AUDIT_ASK}`
  const message = await streamModel(client, { model, max_tokens: SCALE_MAX_TOKENS, system, messages: [{ role: 'user', content }], output_config: { effort: EFFORT, format: { type: 'json_schema', schema: AUDIT_SCHEMA } } }, meter, system.length + content.length)
  return answerOf(message)
}

/** Split a contract's invoices into chunks of about 50 lines, keeping every invoice whole so a duplicated line stays beside its twin. */
export function chunkInvoices(invoices: Invoice[], size: number = CHUNK_LINES): Invoice[][] {
  const chunks: Invoice[][] = []
  let current: Invoice[] = []
  let lines = 0
  for (const invoice of invoices) {
    if (lines > 0 && lines + invoice.lines.length > size) {
      chunks.push(current)
      current = []
      lines = 0
    }
    current.push(invoice)
    lines += invoice.lines.length
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

/** One call of the chunked reader: the contract, marked for the prompt cache, and one chunk of invoice lines. */
export async function chunkCall(client: Anthropic, model: string, system: string, input: ArmInput, chunk: Invoice[], meter: Meter): Promise<Answer> {
  const documents = documentsBlock(input)
  const ask = `\n\n${linesBlock({ ...input, invoices: chunk })}\n\n${AUDIT_ASK}`
  const message = await streamModel(
    client,
    {
      model,
      max_tokens: SCALE_MAX_TOKENS,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: documents, cache_control: { type: 'ephemeral' } }, { type: 'text', text: ask }] }],
      output_config: { effort: EFFORT, format: { type: 'json_schema', schema: AUDIT_SCHEMA } }
    },
    meter,
    system.length + documents.length + ask.length
  )
  return answerOf(message)
}
