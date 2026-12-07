/**
 * The reconcile engine. Pure: the same graph gives the same findings, and
 * nothing here reads a file, a clock or a model.
 *
 * For each invoice line it finds the governing term, works out the unit price
 * the contract expects for that date, quantity and unit of measure, and
 * compares it with the price charged, allowing one cent per unit. A line with
 * no single governing term claims nothing: it abstains, or goes to review
 * when more than one term competes. Undercharges are counted and not flagged.
 */
import { GraphIndex, governingTerm, type Graph, type GraphEdge } from './graph.js'
import { FREIGHT_ITEM, anniversariesPassed, round2, type Finding, type InvoiceLine, type OverchargeType, type PriceTerm, type Tier } from './terms.js'

/** One cent of tolerance per unit. */
export const TOLERANCE = 0.01
const SLACK = 1e-9

export interface Undercharge {
  lineId: string
  dollars: number
}

export interface ReconcileResult {
  findings: Finding[]
  /** One governed_by edge for every line a single term governs. */
  governedBy: GraphEdge[]
  undercharges: Undercharge[]
  linesChecked: number
}

/** The term's price in its own unit of measure, for the date and for a quantity counted in that unit. */
export function termPrice(term: PriceTerm, date: string, quantity: number): number {
  const v = term.values
  if (term.kind === 'fixed') return v.price as number
  if (term.kind === 'discount') return round2((v.listPrice as number) * (1 - (v.discountPct as number) / 100))
  if (term.kind === 'tiered') {
    const tiers = v.tiers as Tier[]
    let price = (tiers[0] as Tier).price
    for (const tier of tiers) if (quantity >= tier.minQty) price = tier.price
    return price
  }
  if (term.kind === 'capped') {
    // One step per anniversary that has arrived, each on top of the last and rounded to the cent.
    let price = v.price as number
    for (let year = 0; year < anniversariesPassed(term.anchorDate, date); year++) price = round2(price * (1 + (v.capPct as number) / 100))
    return price
  }
  return 0
}

/** How many of the line's units make one of the term's units, or null when the contract does not say. */
function unitsPerTermUnit(term: PriceTerm, line: InvoiceLine): number | null {
  if (line.uom === term.uom) return 1
  if (term.uom === 'case' && line.uom === 'each') return term.caseSize as number
  return null
}

/** The expected unit price in the line's unit of measure, or null when the units cannot be reconciled. */
export function expectedUnitPrice(term: PriceTerm, line: InvoiceLine, date: string): number | null {
  const per = unitsPerTermUnit(term, line)
  if (per === null) return null
  return termPrice(term, date, line.quantity / per) / per
}

const near = (a: number, b: number | null) => b !== null && Math.abs(a - b) < TOLERANCE + 0.001

/** Name the mistake, from what the charged price happens to equal. */
function classify(term: PriceTerm, superseded: PriceTerm[], line: InvoiceLine, date: string): OverchargeType {
  const charged = line.unitPrice
  if (term.uom === 'case' && line.uom === 'each' && near(charged, termPrice(term, date, line.quantity / (term.caseSize as number)))) return 'each_at_case_price'
  if (superseded.some((old) => near(charged, expectedUnitPrice(old, line, date)))) return 'old_price_after_amendment'
  if (term.kind === 'discount' && near(charged, (term.values.listPrice as number) / (unitsPerTermUnit(term, line) ?? 1))) return 'discount_not_applied'
  if (term.kind === 'tiered' && (term.values.tiers as Tier[]).some((t) => near(charged, t.price))) return 'tier_not_applied'
  if (term.kind === 'capped') return anniversariesPassed(term.anchorDate, date) === 0 ? 'increase_before_anniversary' : 'increase_above_cap'
  return 'price_above_contract'
}

function quoteOf(term: PriceTerm) {
  return { quote: term.quote, docId: term.sourceDocId, clauseRef: term.clauseRef }
}

export function reconcile(graph: Graph): ReconcileResult {
  const index = new GraphIndex(graph)
  const findings: Finding[] = []
  const governedBy: GraphEdge[] = []
  const undercharges: Undercharge[] = []
  let linesChecked = 0

  for (const invoice of index.nodesOf('invoice')) {
    const supplierId = (index.from(invoice.id, 'billed_by')[0] as GraphEdge).to
    const earlier: { id: string; line: InvoiceLine }[] = []
    for (const edge of index.to(invoice.id, 'line_of')) {
      const node = index.byId.get(edge.from) as { type: 'line'; id: string; date: string; line: InvoiceLine }
      const line = node.line
      linesChecked++

      // A second copy of a line on the same invoice is billed twice whatever the contract says.
      const twin = earlier.find((e) => e.line.itemId === line.itemId && e.line.quantity === line.quantity && e.line.uom === line.uom && e.line.unitPrice === line.unitPrice)
      earlier.push({ id: node.id, line })
      if (twin) {
        findings.push({ lineId: node.id, type: 'duplicate_line', expected: 0, charged: line.unitPrice, overchargeDollars: line.extended, status: 'flag', evidence: { lineIds: [twin.id, node.id] } })
        continue
      }

      const governing = governingTerm(index, supplierId, line.itemId, invoice.date)
      if (governing.kind === 'none') {
        findings.push({ lineId: node.id, type: 'no_governing_term', expected: null, charged: line.unitPrice, overchargeDollars: 0, status: 'abstain', reason: governing.reason, evidence: {} })
        continue
      }
      if (governing.kind === 'ambiguous') {
        findings.push({ lineId: node.id, type: 'no_governing_term', expected: null, charged: line.unitPrice, overchargeDollars: 0, status: 'review', reason: 'contradictory', evidence: { candidates: governing.candidates.map(quoteOf) } })
        continue
      }
      const term = governing.term
      governedBy.push({ type: 'governed_by', from: node.id, to: term.id })

      if (line.itemId === FREIGHT_ITEM) {
        if (term.values.freightIncluded) findings.push({ lineId: node.id, type: 'freight_charged', expected: 0, charged: line.unitPrice, overchargeDollars: line.extended, status: 'flag', evidence: quoteOf(term) })
        continue
      }

      const expected = expectedUnitPrice(term, line, invoice.date)
      if (expected === null) {
        findings.push({ lineId: node.id, type: 'no_governing_term', expected: null, charged: line.unitPrice, overchargeDollars: 0, status: 'abstain', reason: 'unit_mismatch', evidence: quoteOf(term) })
        continue
      }
      const difference = line.unitPrice - expected
      if (difference > TOLERANCE + SLACK) {
        findings.push({ lineId: node.id, type: classify(term, governing.superseded, line, invoice.date), expected, charged: line.unitPrice, overchargeDollars: round2(line.quantity * difference), status: 'flag', evidence: quoteOf(term) })
      } else if (-difference > TOLERANCE + SLACK) {
        undercharges.push({ lineId: node.id, dollars: round2(line.quantity * -difference) })
      }
    }
  }
  return { findings, governedBy, undercharges, linesChecked }
}
