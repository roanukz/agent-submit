/**
 * The agent with tools: the same model in a loop of at most 12 turns per
 * contract, with tools to read a document, list invoice lines and do
 * arithmetic. It answers in the same shape as the single-shot reader.
 */
import type Anthropic from '@anthropic-ai/sdk'
import { EFFORT, MAX_TOKENS, callModel, jsonOf, type Meter } from '../client.js'
import type { ArmInput } from '../terms.js'
import { AUDIT_SCHEMA, invoiceLinesBlock } from './schemas.js'

export const MAX_TURNS = 12

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'read_document',
    description: 'Return the full text of the contract or of one amendment. Use the document ids given in the task.',
    strict: true,
    input_schema: { type: 'object', properties: { doc_id: { type: 'string', description: 'The document id, for example the contract id or an amendment id.' } }, required: ['doc_id'], additionalProperties: false }
  },
  {
    name: 'list_invoice_lines',
    description: "Return the supplier's invoice lines, one JSON object per line, each with its line id, invoice id, invoice date, item id, description, quantity, unit of measure, unit price and extended amount. Pass an item id to get the lines for that item only, or null for every line.",
    strict: true,
    input_schema: { type: 'object', properties: { item_id: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'An item id, or null for all lines.' } }, required: ['item_id'], additionalProperties: false }
  },
  {
    name: 'calculate',
    description: 'Evaluate one arithmetic expression and return the number. Supports + - * / and parentheses, decimal numbers, and round(x, places).',
    strict: true,
    input_schema: { type: 'object', properties: { expression: { type: 'string', description: 'For example 24 * (36.00 - 36.00 / 12) or round(18 * 1.03, 2).' } }, required: ['expression'], additionalProperties: false }
  }
]

/** A small arithmetic evaluator. It parses the expression itself and never hands text to the language to run. */
export function calculate(expression: string): number {
  const src = expression.replace(/[\s$]/g, '')
  let at = 0
  const peek = () => src[at]
  const eat = (ch: string) => {
    if (src[at] !== ch) throw new Error(`expected ${ch} at position ${at}`)
    at++
  }
  const number = (): number => {
    // Digits, with thousands separators allowed: 1,480.00 is one number.
    const m = /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?|^\.\d+/.exec(src.slice(at))
    if (!m) throw new Error(`expected a number at position ${at}`)
    at += m[0].length
    return Number(m[0].replace(/,/g, ''))
  }
  const factor = (): number => {
    if (peek() === '-') {
      at++
      return -factor()
    }
    if (peek() === '(') {
      at++
      const v = sum()
      eat(')')
      return v
    }
    if (src.startsWith('round(', at)) {
      at += 6
      const v = sum()
      let places = 0
      if (peek() === ',') {
        at++
        places = sum()
      }
      eat(')')
      const scale = Math.pow(10, places)
      return Math.round((v + Number.EPSILON) * scale) / scale
    }
    return number()
  }
  const product = (): number => {
    let v = factor()
    while (peek() === '*' || peek() === '/') {
      const op = src[at++]
      const right = factor()
      v = op === '*' ? v * right : v / right
    }
    return v
  }
  function sum(): number {
    let v = product()
    while (peek() === '+' || peek() === '-') {
      const op = src[at++]
      const right = product()
      v = op === '+' ? v + right : v - right
    }
    return v
  }
  const value = sum()
  if (at !== src.length) throw new Error(`unexpected ${src[at]} at position ${at}`)
  if (!Number.isFinite(value)) throw new Error('not a finite number')
  return value
}

/** Run one tool call and return what the model is told. A bad call gets an error result, not an exception. */
export function runTool(input: ArmInput, name: string, args: Record<string, unknown>): { content: string; isError: boolean } {
  try {
    if (name === 'read_document') {
      const doc = input.documents.find((d) => d.id === args.doc_id)
      if (!doc) return { content: `No document with id ${String(args.doc_id)}. Available: ${input.documents.map((d) => d.id).join(', ')}`, isError: true }
      return { content: doc.text, isError: false }
    }
    if (name === 'list_invoice_lines') {
      const rows = invoiceLinesBlock(input, typeof args.item_id === 'string' ? args.item_id : null)
      return { content: rows || 'No invoice lines for that item id.', isError: false }
    }
    if (name === 'calculate') return { content: String(calculate(String(args.expression))), isError: false }
    return { content: `Unknown tool ${name}`, isError: true }
  } catch (error) {
    return { content: `Error: ${error instanceof Error ? error.message : String(error)}`, isError: true }
  }
}

export interface AgentRun {
  raw: unknown
  turns: number
  toolCalls: Record<string, number>
}

export async function agent(client: Anthropic, model: string, system: string, input: ArmInput, meter: Meter): Promise<AgentRun> {
  const lineCount = input.invoices.reduce((n, i) => n + i.lines.length, 0)
  const [contract, ...amendments] = input.documents
  const kickoff = `Supplier: ${input.supplier.name}. Contract document id: ${contract?.id}. Amendment document ids: ${amendments.length > 0 ? amendments.map((d) => d.id).join(', ') : 'none'}. The supplier has ${lineCount} invoice lines on ${input.invoices.length} invoices. Audit every line against the contract.`
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: kickoff }]
  const toolCalls: Record<string, number> = {}

  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const message = await callModel(client, {
      model,
      max_tokens: MAX_TOKENS,
      system,
      tools: TOOLS,
      // On the last turn the tools are withheld, so the model has to answer with what it has.
      ...(turn === MAX_TURNS ? { tool_choice: { type: 'none' as const } } : {}),
      messages,
      output_config: { effort: EFFORT, format: { type: 'json_schema', schema: AUDIT_SCHEMA } }
    }, meter)
    const calls = message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')
    if (message.stop_reason !== 'tool_use' || calls.length === 0) return { raw: jsonOf(message), turns: turn, toolCalls }

    messages.push({ role: 'assistant', content: message.content })
    const results: Anthropic.ToolResultBlockParam[] = calls.map((call) => {
      toolCalls[call.name] = (toolCalls[call.name] ?? 0) + 1
      const out = runTool(input, call.name, call.input as Record<string, unknown>)
      return { type: 'tool_result', tool_use_id: call.id, content: out.content, is_error: out.isError }
    })
    messages.push({ role: 'user', content: results })
  }
  throw new Error(`no answer within ${MAX_TURNS} turns`)
}
