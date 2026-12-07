/**
 * The single-shot reader: one call per contract with the documents and the
 * invoice lines, asked for the overcharges. No validator, no graph, no code
 * doing the arithmetic. It is the comparison the pipeline has to beat.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { EFFORT, MAX_TOKENS, callModel, jsonOf, type Meter } from '../client.js'
import type { ArmInput } from '../terms.js'
import { AUDIT_SCHEMA, documentsBlock, invoiceLinesBlock } from './schemas.js'

export async function singleShot(client: Anthropic, model: string, system: string, input: ArmInput, meter: Meter): Promise<unknown> {
  const content = `${documentsBlock(input)}\n\n<invoice_lines>\n${invoiceLinesBlock(input)}\n</invoice_lines>\n\nAudit every invoice line against the contract.`
  const message = await callModel(client, {
    model,
    max_tokens: MAX_TOKENS,
    system,
    messages: [{ role: 'user', content }],
    output_config: { effort: EFFORT, format: { type: 'json_schema', schema: AUDIT_SCHEMA } }
  }, meter)
  return jsonOf(message)
}
