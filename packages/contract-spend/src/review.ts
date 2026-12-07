/**
 * The review CLI and the action end of the package.
 *
 *   npm run --workspace packages/contract-spend review -- list [--supplier SUP-001]
 *   ... review -- approve <lineId> --reviewer "Name" [--note "..."]
 *   ... review -- reject <lineId> --reviewer "Name" [--note "..."]
 *   ... review -- draft <supplierId>
 *
 * list shows each finding with the clause, the invoice line and the
 * arithmetic on one screen. approve and reject record a named reviewer's
 * decision in an append-only file. draft writes a dispute letter for one
 * supplier, from approved findings only, as a text file on disk.
 *
 * That is the whole surface. There is no command that sends a dispute, short
 * pays an invoice or issues a debit note, and no code here that could: the
 * letter is a file a person reads and decides what to do with. A test holds
 * the command list to these four.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MODELS } from './client.js'
import { PKG_ROOT, loadSet, type DataSet } from './data.js'
import { JUDGED_MODEL, JUDGED_REPLICATE } from './plan.js'
import { BUYER_NAME } from './prose.js'
import { loadRun, outcomeOf } from './results.js'
import type { Finding, InvoiceLine } from './terms.js'
import type { SetName } from './world.js'

export const COMMANDS = ['list', 'approve', 'reject', 'draft'] as const
export type Command = (typeof COMMANDS)[number]

/** Decisions and drafts live under state/, which the repository ignores. */
export const REVIEW_DIR = join(PKG_ROOT, 'state', 'review')

export interface Decision {
  at: string
  lineId: string
  decision: 'approve' | 'reject'
  reviewer: string
  note: string
  /** A digest of the finding as it stood when it was decided. A finding that later changes is undecided again. */
  findingDigest: string
}

export interface ReviewItem {
  finding: Finding
  line: InvoiceLine
  invoiceId: string
  date: string
  supplierId: string
  supplierName: string
  contractId: string
}

const money = (x: number) => `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** A unit price: to the cent when it is a whole number of cents, to four places when a case price was divided. */
const price = (x: number) => (Math.abs(x * 100 - Math.round(x * 100)) < 1e-7 ? money(x) : `$${x.toFixed(4)}`)

export function digest(finding: Finding): string {
  return createHash('sha256').update(JSON.stringify(finding)).digest('hex').slice(0, 16)
}

/** Join each finding to its invoice line and supplier. */
export function reviewItems(data: DataSet, findings: Finding[]): ReviewItem[] {
  const where = new Map<string, Omit<ReviewItem, 'finding'>>()
  for (const input of data.inputs) for (const invoice of input.invoices) for (const line of invoice.lines) where.set(line.id, { line, invoiceId: invoice.id, date: invoice.date, supplierId: input.supplier.id, supplierName: input.supplier.name, contractId: input.contractId })
  return findings.filter((f) => where.has(f.lineId)).map((finding) => ({ finding, ...(where.get(finding.lineId) as Omit<ReviewItem, 'finding'>) }))
}

/** The pipeline's findings on the judged replicate, which is what a reviewer is shown. */
export function loadReviewItems(set: SetName): ReviewItem[] {
  const data = loadSet(set)
  const run = loadRun(set, 'pipeline', JUDGED_MODEL, JUDGED_REPLICATE)
  if (!run) throw new Error(`No recorded pipeline run on ${MODELS[JUDGED_MODEL]} for the ${set} set. Run it first.`)
  return reviewItems(data, outcomeOf(data, run).findings)
}

/** The sum behind a finding, written out so a reviewer can check it by eye. */
export function arithmetic(item: ReviewItem): string {
  const { finding: f, line } = item
  if (f.type === 'duplicate_line') return `billed twice on ${item.invoiceId}: lines ${(f.evidence.lineIds ?? []).join(' and ')} are the same, so the second is ${line.quantity} x ${price(line.unitPrice)} = ${money(f.overchargeDollars)} over`
  if (f.type === 'freight_charged') return `freight is inside the contract prices, so the whole ${money(line.extended)} is over`
  return `${line.quantity} ${line.uom} x (${price(f.charged)} charged - ${price(f.expected ?? 0)} contract) = ${money(f.overchargeDollars)} over`
}

export function readDecisions(dir: string = REVIEW_DIR): Decision[] {
  const path = join(dir, 'decisions.jsonl')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((row) => JSON.parse(row) as Decision)
}

/** The decision in force for a finding: the last one recorded for its line that was made on the finding as it now stands. */
export function decisionFor(item: ReviewItem, decisions: Decision[]): Decision | null {
  const mine = decisions.filter((d) => d.lineId === item.finding.lineId && d.findingDigest === digest(item.finding))
  return mine[mine.length - 1] ?? null
}

/** Record a decision. The file is only ever appended to; a change of mind is a new line. */
export function decide(items: ReviewItem[], lineId: string, decision: 'approve' | 'reject', reviewer: string, note = '', dir: string = REVIEW_DIR, at: string = new Date().toISOString()): Decision {
  const item = items.find((i) => i.finding.lineId === lineId)
  if (!item) throw new Error(`No finding on line ${lineId}.`)
  if (item.finding.status !== 'flag') throw new Error(`Line ${lineId} is not a claim. Its status is ${item.finding.status} (${item.finding.reason}); there is nothing to approve.`)
  if (!reviewer.trim()) throw new Error('A decision needs a named reviewer. Pass --reviewer "Name".')
  const row: Decision = { at, lineId, decision, reviewer: reviewer.trim(), note, findingDigest: digest(item.finding) }
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, 'decisions.jsonl'), `${JSON.stringify(row)}\n`)
  return row
}

/** Findings by supplier: the claims first, each with its clause, line and arithmetic, then the lines nothing governs. */
export function listing(items: ReviewItem[], decisions: Decision[], supplierId?: string): string {
  const out: string[] = []
  const suppliers = [...new Set(items.map((i) => i.supplierId))].sort().filter((s) => !supplierId || s === supplierId)
  for (const id of suppliers) {
    const mine = items.filter((i) => i.supplierId === id)
    const claims = mine.filter((i) => i.finding.status === 'flag')
    const open = mine.filter((i) => i.finding.status !== 'flag')
    out.push(`${id}  ${mine[0]?.supplierName}  contract ${mine[0]?.contractId}`, `  ${claims.length} claim(s) totaling ${money(claims.reduce((n, i) => n + i.finding.overchargeDollars, 0))}; ${open.length} line(s) with no single governing term`, '')
    for (const item of claims) {
      const d = decisionFor(item, decisions)
      const e = item.finding.evidence
      out.push(
        `  ${item.finding.lineId}  ${item.finding.type}  ${money(item.finding.overchargeDollars)}  [${d ? `${d.decision}d by ${d.reviewer}` : 'undecided'}]`,
        `    line:    ${item.date}  ${item.line.quantity} ${item.line.uom} of ${item.line.itemId} ${item.line.description} at ${price(item.line.unitPrice)}, extended ${money(item.line.extended)}`,
        `    sum:     ${arithmetic(item)}`,
        e.quote ? `    clause:  ${e.docId} ${e.clauseRef}: "${e.quote}"` : `    clause:  none needed; the evidence is the two invoice lines`,
        ''
      )
    }
    for (const item of open) {
      const clauses = (item.finding.evidence.candidates ?? []).map((c) => `${c.docId} ${c.clauseRef}: "${c.quote}"`)
      out.push(`  ${item.finding.lineId}  ${item.finding.status}: ${item.finding.reason}. Nothing claimed.  ${item.date}  ${item.line.quantity} ${item.line.uom} of ${item.line.itemId} at ${price(item.line.unitPrice)}`, ...clauses.map((c) => `    competing clause: ${c}`))
    }
    out.push('')
  }
  return out.join('\n')
}

/** The dispute letter for one supplier, from approved findings only. Returns null when nothing is approved. */
export function disputeLetter(items: ReviewItem[], decisions: Decision[], supplierId: string): string | null {
  const approved = items.filter((i) => i.supplierId === supplierId && i.finding.status === 'flag' && decisionFor(i, decisions)?.decision === 'approve')
  if (approved.length === 0) return null
  const first = approved[0] as ReviewItem
  const total = approved.reduce((n, i) => n + i.finding.overchargeDollars, 0)
  const reviewers = [...new Set(approved.map((i) => (decisionFor(i, decisions) as Decision).reviewer))]
  const out: string[] = [
    'DRAFT. NOT SENT. This file is a draft for a person to review. Nothing in this tool can send it.',
    'SYNTHETIC. Every party, contract, invoice and amount below is generated test data.',
    '',
    `To: ${first.supplierName}`,
    `From: ${BUYER_NAME}`,
    `Re: Invoice lines billed above contract ${first.contractId}`,
    '',
    `We have compared your invoices with the prices agreed in contract ${first.contractId} and its amendments. The ${approved.length} line(s) below were billed above the contract. For each we give the invoice line, the clause we rely on and the arithmetic. We ask for a credit of ${money(total)} in total, or your reasons where you disagree.`,
    ''
  ]
  approved.forEach((item, n) => {
    const e = item.finding.evidence
    out.push(
      `${n + 1}. Invoice ${item.invoiceId} dated ${item.date}, line ${item.finding.lineId}`,
      `   Billed: ${item.line.quantity} ${item.line.uom} of ${item.line.itemId} ${item.line.description} at ${price(item.line.unitPrice)}, ${money(item.line.extended)} in total.`,
      `   Difference: ${arithmetic(item)}.`,
      e.quote ? `   Contract: ${e.docId}, ${e.clauseRef}: "${e.quote}"` : '   Contract: not needed. The same line appears twice on the invoice.',
      ''
    )
  })
  out.push(`Total requested: ${money(total)}`, '', `Approved for dispute by: ${reviewers.join(', ')}`, '')
  return out.join('\n')
}

/** Write the letter to a text file and return its path, or null when the supplier has no approved finding. */
export function draft(items: ReviewItem[], decisions: Decision[], supplierId: string, dir: string = REVIEW_DIR): string | null {
  const letter = disputeLetter(items, decisions, supplierId)
  if (letter === null) return null
  mkdirSync(join(dir, 'drafts'), { recursive: true })
  const path = join(dir, 'drafts', `dispute-${supplierId}.txt`)
  writeFileSync(path, letter)
  return path
}

function option(argv: string[], flag: string): string | undefined {
  const at = argv.indexOf(flag)
  return at >= 0 ? argv[at + 1] : undefined
}

/** Dispatch one command. Anything outside the four is refused by name. */
export function runCommand(argv: string[], dir: string = REVIEW_DIR, load: (set: SetName) => ReviewItem[] = loadReviewItems): string {
  const [command, target] = argv
  if (!(COMMANDS as readonly string[]).includes(command ?? '')) throw new Error(`Unknown command "${command ?? ''}". The commands are: ${COMMANDS.join(', ')}. There is no command that sends, pays or issues anything.`)
  const items = load(option(argv, '--set') === 'dev' ? 'dev' : 'test')
  if (command === 'list') return listing(items, readDecisions(dir), option(argv, '--supplier'))
  if (command === 'draft') {
    if (!target) throw new Error('Name the supplier: draft <supplierId>.')
    const path = draft(items, readDecisions(dir), target, dir)
    return path ? `Draft written to ${path}. It has not been sent, and this tool cannot send it.` : `No approved findings for ${target}. Nothing written.`
  }
  if (!target) throw new Error(`Name the line: ${command} <lineId> --reviewer "Name".`)
  const row = decide(items, target, command as 'approve' | 'reject', option(argv, '--reviewer') ?? '', option(argv, '--note') ?? '', dir)
  return `Recorded: ${row.lineId} ${row.decision}d by ${row.reviewer}.`
}

if (process.argv[1]?.endsWith('review.ts')) {
  try {
    console.log(runCommand(process.argv.slice(2)))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
