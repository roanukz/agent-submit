/**
 * The graph: plain typed nodes and edges, serialized to JSON as they are.
 *
 * Nodes: supplier, contract, amendment, term, item, invoice, line.
 * Edges: party_to (supplier to contract), amended_by (contract to amendment),
 * states (document to term, carrying the quote and its character offsets),
 * prices (term to item), billed_by (invoice to supplier), line_of (line to
 * invoice), for (line to item), governed_by (line to term).
 *
 * The only way a term enters the graph is through buildGraph, which takes
 * validated terms and writes the states edge in the same step. There is no
 * term edge without evidence, and evidenceGaps checks that from the outside.
 */
import type { EvidencedTerm, Validated } from './evidence.js'
import { findQuote } from './evidence.js'
import { AS_OF, addDays, dayNumber, type ContractDocument, type Finding, type Invoice, type InvoiceLine, type NoTermReason, type PriceTerm, type Supplier } from './terms.js'

export type GraphNode =
  | { type: 'supplier'; id: string; name: string }
  | { type: 'contract'; id: string; effectiveDate: string; expiryDate: string }
  | { type: 'amendment'; id: string; effectiveDate: string; newExpiry: string | null }
  | { type: 'term'; id: string; term: PriceTerm }
  | { type: 'item'; id: string; name: string }
  | { type: 'invoice'; id: string; date: string }
  | { type: 'line'; id: string; date: string; line: InvoiceLine }

export type EdgeType = 'party_to' | 'amended_by' | 'states' | 'prices' | 'billed_by' | 'line_of' | 'for' | 'governed_by'

export interface GraphEdge {
  type: EdgeType
  from: string
  to: string
  /** On a states edge: the verbatim quote and where it sits in the document. */
  quote?: string
  start?: number
  end?: number
}

export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/** One contract's worth of input: who the supplier is, what passed evidence, and what was invoiced. */
export interface GraphInput {
  contractId: string
  supplier: Supplier
  validated: Validated
  invoices: Invoice[]
}

/** The contract's expiry after every validated extension: the latest extension to take effect sets it. */
export function finalExpiry(validated: Validated): string | null {
  if (!validated.contract) return null
  const extensions = validated.amendments.filter((a) => a.newExpiry !== null).sort((x, y) => x.effectiveDate.localeCompare(y.effectiveDate))
  const last = extensions[extensions.length - 1]
  return last ? (last.newExpiry as string) : validated.contract.expiryDate
}

/** Give every evidenced term its dates. A later document's term for an item ends the earlier one the day before. */
export function dateTerms(validated: Validated): PriceTerm[] {
  const contract = validated.contract
  const expiry = finalExpiry(validated)
  if (!contract || !expiry) return []
  const startOf = new Map<string, string>([[contract.docId, contract.effectiveDate], ...validated.amendments.map((a) => [a.docId, a.effectiveDate] as [string, string])])

  const dated: PriceTerm[] = []
  const seen = new Set<string>()
  validated.terms.forEach((t: EvidencedTerm, index: number) => {
    const from = startOf.get(t.docId)
    if (!from) return
    // The same statement extracted twice is one term.
    const key = JSON.stringify([t.itemId, t.kind, t.values, t.uom, t.caseSize, from])
    if (seen.has(key)) return
    seen.add(key)
    dated.push({ id: `${t.docId}#t${index + 1}`, itemId: t.itemId, kind: t.kind, values: t.values, uom: t.uom, caseSize: t.caseSize, effectiveFrom: from, effectiveTo: expiry, anchorDate: contract.effectiveDate, sourceDocId: t.docId, clauseRef: t.clauseRef, quote: t.quote, quoteStart: t.quoteStart, quoteEnd: t.quoteEnd, family: t.family })
  })
  for (const term of dated) {
    const laterStarts = dated.filter((o) => o.itemId === term.itemId && o.effectiveFrom > term.effectiveFrom).map((o) => o.effectiveFrom).sort()
    if (laterStarts.length > 0) term.effectiveTo = addDays(laterStarts[0] as string, -1)
  }
  return dated
}

export function buildGraph(inputs: GraphInput[]): Graph {
  const nodes = new Map<string, GraphNode>()
  const edges: GraphEdge[] = []
  const add = (node: GraphNode) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node)
  }
  for (const input of inputs) {
    const { supplier, validated } = input
    add({ type: 'supplier', id: supplier.id, name: supplier.name })
    if (validated.contract) {
      const terms = dateTerms(validated)
      add({ type: 'contract', id: validated.contract.docId, effectiveDate: validated.contract.effectiveDate, expiryDate: finalExpiry(validated) as string })
      edges.push({ type: 'party_to', from: supplier.id, to: validated.contract.docId })
      for (const a of validated.amendments) {
        add({ type: 'amendment', id: a.docId, effectiveDate: a.effectiveDate, newExpiry: a.newExpiry })
        edges.push({ type: 'amended_by', from: validated.contract.docId, to: a.docId })
      }
      for (const term of terms) {
        add({ type: 'term', id: term.id, term })
        add({ type: 'item', id: term.itemId, name: term.itemId })
        edges.push({ type: 'states', from: term.sourceDocId, to: term.id, quote: term.quote, start: term.quoteStart, end: term.quoteEnd })
        edges.push({ type: 'prices', from: term.id, to: term.itemId })
      }
    }
    for (const invoice of input.invoices) {
      add({ type: 'invoice', id: invoice.id, date: invoice.date })
      edges.push({ type: 'billed_by', from: invoice.id, to: supplier.id })
      for (const line of invoice.lines) {
        add({ type: 'line', id: line.id, date: invoice.date, line })
        const item = nodes.get(line.itemId)
        if (!item) add({ type: 'item', id: line.itemId, name: line.description })
        else if (item.type === 'item' && item.name === item.id) item.name = line.description
        edges.push({ type: 'line_of', from: line.id, to: invoice.id })
        edges.push({ type: 'for', from: line.id, to: line.itemId })
      }
    }
  }
  return { nodes: [...nodes.values()], edges }
}

/** The graph with the governed_by edges the reconcile engine found added to it. */
export function withGoverning(graph: Graph, governedBy: GraphEdge[]): Graph {
  return { nodes: graph.nodes, edges: [...graph.edges.filter((e) => e.type !== 'governed_by'), ...governedBy] }
}

/** Lookups over a graph, built once and reused by the queries and the reconcile engine. */
export class GraphIndex {
  readonly byId = new Map<string, GraphNode>()
  private readonly out = new Map<string, GraphEdge[]>()
  private readonly into = new Map<string, GraphEdge[]>()

  constructor(readonly graph: Graph) {
    for (const node of graph.nodes) this.byId.set(node.id, node)
    for (const edge of graph.edges) {
      this.out.set(edge.from, [...(this.out.get(edge.from) ?? []), edge])
      this.into.set(edge.to, [...(this.into.get(edge.to) ?? []), edge])
    }
  }
  from(id: string, type: EdgeType): GraphEdge[] {
    return (this.out.get(id) ?? []).filter((e) => e.type === type)
  }
  to(id: string, type: EdgeType): GraphEdge[] {
    return (this.into.get(id) ?? []).filter((e) => e.type === type)
  }
  nodesOf<T extends GraphNode['type']>(type: T): Extract<GraphNode, { type: T }>[] {
    return this.graph.nodes.filter((n): n is Extract<GraphNode, { type: T }> => n.type === type)
  }
  term(id: string): PriceTerm {
    return (this.byId.get(id) as Extract<GraphNode, { type: 'term' }>).term
  }
  /** Every term stated by the supplier's contracts and their amendments. */
  termsOfSupplier(supplierId: string): PriceTerm[] {
    const contracts = this.from(supplierId, 'party_to').map((e) => e.to)
    const documents = contracts.flatMap((id) => [id, ...this.from(id, 'amended_by').map((e) => e.to)])
    return documents.flatMap((id) => this.from(id, 'states').map((e) => this.term(e.to)))
  }
  supplierOfLine(lineId: string): string {
    const invoice = (this.from(lineId, 'line_of')[0] as GraphEdge).to
    return (this.from(invoice, 'billed_by')[0] as GraphEdge).to
  }
}

export type Governing =
  | { kind: 'governed'; term: PriceTerm; superseded: PriceTerm[] }
  | { kind: 'ambiguous'; reason: 'contradictory'; candidates: PriceTerm[] }
  | { kind: 'none'; reason: Exclude<NoTermReason, 'contradictory' | 'unit_mismatch' | 'model_undetermined'> }

/**
 * Query 1. The term governing an item for a supplier on a date, through the
 * amendment chain. The chain is in the dates: a term replaced by an amendment
 * stops being in effect the day before the amendment starts.
 */
export function governingTerm(index: GraphIndex, supplierId: string, itemId: string, date: string): Governing {
  const terms = index.termsOfSupplier(supplierId).filter((t) => t.itemId === itemId)
  if (terms.length === 0) return { kind: 'none', reason: 'never_priced' }
  const inEffect = terms.filter((t) => t.effectiveFrom <= date && date <= t.effectiveTo)
  if (inEffect.length === 0) return { kind: 'none', reason: terms.every((t) => date < t.effectiveFrom) ? 'not_yet_effective' : 'expired' }
  if (inEffect.length > 1) return { kind: 'ambiguous', reason: 'contradictory', candidates: inEffect }
  const term = inEffect[0] as PriceTerm
  return { kind: 'governed', term, superseded: terms.filter((t) => t.effectiveTo < term.effectiveFrom) }
}

export interface UngovernedLine {
  lineId: string
  supplierId: string
  itemId: string
  date: string
  reason: NoTermReason
}

/** Query 2. Invoice lines with no single governing term, and why. */
export function ungovernedLines(index: GraphIndex): UngovernedLine[] {
  const out: UngovernedLine[] = []
  for (const node of index.nodesOf('line')) {
    const supplierId = index.supplierOfLine(node.id)
    const governing = governingTerm(index, supplierId, node.line.itemId, node.date)
    if (governing.kind !== 'governed') out.push({ lineId: node.id, supplierId, itemId: node.line.itemId, date: node.date, reason: governing.reason })
  }
  return out
}

export interface RenegotiationCandidate {
  contractId: string
  supplierId: string
  supplierName: string
  expiryDate: string
  daysToExpiry: number
  /** Invoiced dollars in the twelve months up to the as-of date. */
  trailingSpend: number
  overchargeCount: number
  overchargeDollars: number
  flaggedLineIds: string[]
}

/**
 * Query 3. Contracts expiring within 90 days of the as-of date, ranked by
 * trailing spend, each with the overcharges found against it.
 */
export function renegotiationCandidates(index: GraphIndex, findings: Finding[], asOf: string = AS_OF, windowDays = 90): RenegotiationCandidate[] {
  const today = dayNumber(asOf)
  const flagged = new Map(findings.filter((f) => f.status === 'flag').map((f) => [f.lineId, f]))
  const out: RenegotiationCandidate[] = []
  for (const contract of index.nodesOf('contract')) {
    const daysToExpiry = dayNumber(contract.expiryDate) - today
    if (daysToExpiry < 0 || daysToExpiry > windowDays) continue
    const supplierId = (index.to(contract.id, 'party_to')[0] as GraphEdge).from
    const supplier = index.byId.get(supplierId) as Extract<GraphNode, { type: 'supplier' }>
    let trailingSpend = 0
    let overchargeDollars = 0
    const flaggedLineIds: string[] = []
    for (const invoiceEdge of index.to(supplierId, 'billed_by')) {
      const invoice = index.byId.get(invoiceEdge.from) as Extract<GraphNode, { type: 'invoice' }>
      const age = today - dayNumber(invoice.date)
      for (const lineEdge of index.to(invoice.id, 'line_of')) {
        const line = index.byId.get(lineEdge.from) as Extract<GraphNode, { type: 'line' }>
        if (age >= 0 && age <= 365) trailingSpend += line.line.extended
        const finding = flagged.get(line.id)
        if (finding) {
          overchargeDollars += finding.overchargeDollars
          flaggedLineIds.push(line.id)
        }
      }
    }
    out.push({ contractId: contract.id, supplierId, supplierName: supplier.name, expiryDate: contract.expiryDate, daysToExpiry, trailingSpend: Math.round(trailingSpend * 100) / 100, overchargeCount: flaggedLineIds.length, overchargeDollars: Math.round(overchargeDollars * 100) / 100, flaggedLineIds })
  }
  return out.sort((x, y) => y.trailingSpend - x.trailingSpend || x.contractId.localeCompare(y.contractId))
}

/**
 * The invariant, checked from outside: every term has exactly one states
 * edge, the edge carries a quote, and the offsets on the edge really do find
 * that quote in the source document. Returns the ids of terms that fail.
 */
export function evidenceGaps(graph: Graph, documents: ContractDocument[]): string[] {
  const byId = new Map(documents.map((d) => [d.id, d.text.normalize('NFKC')]))
  const bad: string[] = []
  for (const node of graph.nodes) {
    if (node.type !== 'term') continue
    const states = graph.edges.filter((e) => e.type === 'states' && e.to === node.id)
    const edge = states[0]
    const text = edge ? byId.get(edge.from) : undefined
    const span = edge?.quote && text ? findQuote(text, edge.quote) : null
    const ok = states.length === 1 && edge !== undefined && text !== undefined && span !== null && span.start === edge.start && span.end === edge.end && text.slice(span.start, span.end).length > 0
    if (!ok) bad.push(node.id)
  }
  return bad
}
