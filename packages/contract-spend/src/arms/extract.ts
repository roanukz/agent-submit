/**
 * The pipeline's one model call per contract: the contract and its
 * amendments go in, structured terms with a verbatim quote for each come out.
 * Everything after this call is code.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { EFFORT, MAX_TOKENS, callModel, jsonOf, type Meter } from '../client.js'
import type { ArmInput } from '../terms.js'
import { EXTRACTION_SCHEMA, documentsBlock } from './schemas.js'

export async function extract(client: Anthropic, model: string, system: string, input: ArmInput, meter: Meter): Promise<unknown> {
  const message = await callModel(client, {
    model,
    max_tokens: MAX_TOKENS,
    system,
    messages: [{ role: 'user', content: `${documentsBlock(input)}\n\nExtract the documents, the freight position and every price term.` }],
    output_config: { effort: EFFORT, format: { type: 'json_schema', schema: EXTRACTION_SCHEMA } }
  }, meter)
  return jsonOf(message)
}
