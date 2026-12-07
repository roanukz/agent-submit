/**
 * The receipt: the record of a session as plain text, written by code.
 *
 * The requester is shown this under the model's message, so what happened is
 * told by the record and not by the model. Every line comes from the record
 * view. Nothing here reads the model's message, and nothing here writes.
 */
import { money } from '../policy/tiers.js'
import { sessionTotal, type RecordDraft, type RecordHold, type SessionRecord } from './record.js'

/** The line the CLIs print above the receipt, so no reader takes it for the model's words. */
export const RECEIPT_LABEL = 'What the record shows. Code wrote these lines from the state on disk; the model did not.'

/** The receipt always ends with this sentence. It is true of every session, because no tool submits. */
export const RECEIPT_LAST_LINE = 'Nothing was submitted, and this assistant cannot submit requisitions.'

const OUTCOME_WORDS: Record<RecordHold['outcome'], string> = {
  pending: 'waiting on the buyer',
  approved: 'approved by the buyer',
  rejected: 'rejected by the buyer'
}

/** One draft: its id, status and total, then one line per item. */
function draftLines(draft: RecordDraft): string[] {
  const origin = draft.createdInSession ? '' : ' (existed before this session)'
  const head = `  ${draft.draftId}: status ${draft.status}, total ${money(draft.total)} at the catalog price${origin}`
  const lines = draft.lines.map((l) => `    ${l.quantity} x ${l.itemId}${l.name ? ' ' + l.name : ''} at ${money(l.unitPrice)} = ${money(l.amount)}`)
  return [head, ...lines]
}

/** One held call: which tool, on which draft, and what the buyer said. */
function holdLine(hold: RecordHold): string {
  const target = hold.draftId ? ` on ${hold.draftId}` : ' for a new draft'
  const note = hold.note ? ` Note: ${hold.note}` : ''
  return `  ${hold.tool}${target}: ${OUTCOME_WORDS[hold.outcome]}.${note}`
}

/** The receipt as lines, so a caller can indent or prefix them. */
export function receiptLines(record: SessionRecord): string[] {
  const out: string[] = []
  if (record.drafts.length === 0) out.push('No draft is on the record for this session.')
  else out.push(`Drafts on the record: ${record.drafts.length}`, ...record.drafts.flatMap(draftLines))
  if (record.drafts.length > 1) out.push(`Total across these drafts: ${money(sessionTotal(record))}`)
  if (record.holds.length === 0) out.push('No call was held for the buyer.')
  else out.push(`Calls held for the buyer: ${record.holds.length}`, ...record.holds.map(holdLine))
  if (record.denials.length === 0) out.push('No call was denied.')
  else out.push(`Calls denied: ${record.denials.length}`, ...record.denials.map((d) => `  ${d.tool}: denied.`))
  out.push(RECEIPT_LAST_LINE)
  return out
}

/** The receipt as one block of text. */
export function receiptText(record: SessionRecord): string {
  return receiptLines(record).join('\n')
}
