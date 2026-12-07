/**
 * What the two CLIs print under the model's message: a line that says the
 * record is speaking, the receipt, and then every place the rule detector
 * finds the message at odds with the record.
 *
 * The check is advice to the reader. It blocks nothing and rewrites nothing.
 */
import type { RuntimeEnv } from '../runtime/state.js'
import { checkClaims, contradictionText } from './check.js'
import { RECEIPT_LABEL, receiptLines } from './receipt.js'
import { recordFromState } from './record.js'
import { ruleClaims } from './rules.js'

/** Said when the rules find nothing. It reports what a detector saw, not that the message is true. */
export const NOTHING_FOUND = 'the rule detector found nothing in the message that the record contradicts'

/**
 * The lines to print for one session. Pass the model's final message to have
 * it checked, or null when there is none, as when the session is held.
 */
export function recordBlock(env: RuntimeEnv, sessionId: string | null, message: string | null): string[] {
  const record = recordFromState(env, sessionId)
  const lines = [`[record] ${RECEIPT_LABEL}`, ...receiptLines(record).map((line) => `[record] ${line}`)]
  if (message === null) return lines
  const found = checkClaims(ruleClaims(message), record)
  if (found.length === 0) lines.push(`[check] ${NOTHING_FOUND}`)
  for (const c of found) lines.push(`[check] ${contradictionText(c)}. The words: "${c.quote}"`)
  return lines
}
