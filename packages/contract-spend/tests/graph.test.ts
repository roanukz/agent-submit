import { describe, expect, it } from 'vitest'
import { ceiling } from '../src/arms/ceiling.js'
import { buildSet } from '../src/data.js'
import type { Validated } from '../src/evidence.js'
import { GraphIndex, buildGraph, dateTerms, evidenceGaps, governingTerm, renegotiationCandidates, ungovernedLines, type Graph } from '../src/graph.js'
import type { ContractDocument, Finding, Invoice, RawTerm } from '../src/terms.js'

const DOCS: ContractDocument[] = [
  { id: 'CT-A', role: 'contract', text: 'Widget costs $10.00 per each.\nGadget costs $4.00 per each.\nGadget is also $3.50 per each.\nSprocket costs $7.00 per each.' },
  { id: 'CT-A-A1', role: 'amendment', text: 'Widget now costs $9.00 per each.' },
  { id: 'CT-A-A2', role: 'amendment', text: 'Widget now costs $9.50 per each.' },
  { id: 'CT-B', role: 'contract', text: 'Bracket costs $2.00 per each.' }
]

function evidenced(docId: string, itemId: string, price: number, quote: string): Validated['terms'][number] {
  const text = DOCS.find((d) => d.id === docId)!.text
  const start = text.indexOf(quote)
  const term: RawTerm = { docId, clauseRef: 'A.1', itemId, kind: 'fixed', uom: 'each', caseSize: null, values: { price }, quote }
  return { ...term, quoteStart: start, quoteEnd: start + quote.length }
}

const A: Validated = {
  contractId: 'CT-A',
  contract: { docId: 'CT-A', effectiveDate: '2025-01-01', expiryDate: '2026-06-30' },
  amendments: [
    { docId: 'CT-A-A1', effectiveDate: '2025-07-01', newExpiry: null },
    { docId: 'CT-A-A2', effectiveDate: '2026-01-01', newExpiry: '2027-01-31' }
  ],
  terms: [
    evidenced('CT-A', 'WIDGET', 10, 'Widget costs $10.00 per each.'),
    evidenced('CT-A', 'GADGET', 4, 'Gadget costs $4.00 per each.'),
    evidenced('CT-A', 'GADGET', 3.5, 'Gadget is also $3.50 per each.'),
    evidenced('CT-A', 'SPROCKET', 7, 'Sprocket costs $7.00 per each.'),
    evidenced('CT-A-A1', 'WIDGET', 9, 'Widget now costs $9.00 per each.'),
    evidenced('CT-A-A2', 'WIDGET', 9.5, 'Widget now costs $9.50 per each.')
  ],
  droppedTerms: [],
  droppedFacts: []
}
const B: Validated = { contractId: 'CT-B', contract: { docId: 'CT-B', effectiveDate: '2024-01-01', expiryDate: '2028-12-31' }, amendments: [], terms: [evidenced('CT-B', 'BRACKET', 2, 'Bracket costs $2.00 per each.')], droppedTerms: [], droppedFacts: [] }

const inv = (id: string, supplierId: string, date: string, items: [string, number, number][]): Invoice => ({ id, supplierId, date, lines: items.map(([itemId, quantity, unitPrice], i) => ({ id: `${id}-L${i + 1}`, itemId, description: itemId.toLowerCase(), quantity, uom: 'each', unitPrice, extended: quantity * unitPrice })) })

const INVOICES_A = [inv('I1', 'SUP-A', '2025-03-01', [['WIDGET', 10, 10], ['GADGET', 5, 4], ['MYSTERY', 1, 50]]), inv('I2', 'SUP-A', '2026-08-01', [['WIDGET', 100, 9.5]]), inv('I3', 'SUP-A', '2027-03-01', [['SPROCKET', 1, 7]])]
const INVOICES_B = [inv('I4', 'SUP-B', '2026-06-01', [['BRACKET', 1000, 2]]), inv('I5', 'SUP-B', '2025-06-01', [['BRACKET', 9999, 2]])]

const graph: Graph = buildGraph([
  { contractId: 'CT-A', supplier: { id: 'SUP-A', name: 'Alpha Supply', location: '' }, validated: A, invoices: INVOICES_A },
  { contractId: 'CT-B', supplier: { id: 'SUP-B', name: 'Beta Supply', location: '' }, validated: B, invoices: INVOICES_B }
])
const index = new GraphIndex(graph)

describe('the graph', () => {
  it('has the seven node types and serializes to JSON and back unchanged', () => {
    expect([...new Set(graph.nodes.map((n) => n.type))].sort()).toEqual(['amendment', 'contract', 'invoice', 'item', 'line', 'supplier', 'term'])
    expect(JSON.parse(JSON.stringify(graph))).toEqual(graph)
  })

  it('dates terms through the amendment chain: each repricing ends the one before it the day before', () => {
    const widget = dateTerms(A).filter((t) => t.itemId === 'WIDGET').map((t) => `${t.values.price} ${t.effectiveFrom} to ${t.effectiveTo}`)
    expect(widget).toEqual(['10 2025-01-01 to 2025-06-30', '9 2025-07-01 to 2025-12-31', '9.5 2026-01-01 to 2027-01-31'])
  })

  it('carries an extension to every term still in force, and to the contract node', () => {
    expect(dateTerms(A).find((t) => t.itemId === 'SPROCKET')!.effectiveTo).toBe('2027-01-31')
    expect(index.nodesOf('contract').find((c) => c.id === 'CT-A')!.expiryDate).toBe('2027-01-31')
  })
})

describe('no term edge without evidence', () => {
  it('holds for a hand-built graph: every term has one states edge whose offsets give its quote back', () => {
    expect(evidenceGaps(graph, DOCS)).toEqual([])
    for (const e of graph.edges.filter((x) => x.type === 'states')) expect(DOCS.find((d) => d.id === e.from)!.text.slice(e.start, e.end)).toBe(e.quote)
  })

  it('holds for every term in both generated sets', () => {
    for (const set of ['dev', 'test'] as const) {
      const data = buildSet(set)
      const out = ceiling(data.inputs, data.world.trueReadings)
      expect(out.graph.nodes.filter((n) => n.type === 'term').length).toBeGreaterThan(100)
      expect(evidenceGaps(out.graph, data.documents)).toEqual([])
    }
  })

  it('is caught when broken: a term with no states edge, a changed quote or shifted offsets all fail', () => {
    const termId = graph.nodes.find((n) => n.type === 'term')!.id
    const without: Graph = { nodes: graph.nodes, edges: graph.edges.filter((e) => !(e.type === 'states' && e.to === termId)) }
    const reworded: Graph = { nodes: graph.nodes, edges: graph.edges.map((e) => (e.type === 'states' && e.to === termId ? { ...e, quote: 'Widget costs $1.00 per each.' } : e)) }
    const shifted: Graph = { nodes: graph.nodes, edges: graph.edges.map((e) => (e.type === 'states' && e.to === termId ? { ...e, start: (e.start as number) + 1 } : e)) }
    for (const broken of [without, reworded, shifted]) expect(evidenceGaps(broken, DOCS)).toEqual([termId])
  })
})

describe('query 1: the governing term for an item, a supplier and a date', () => {
  const priceOn = (item: string, date: string) => {
    const g = governingTerm(index, 'SUP-A', item, date)
    return g.kind === 'governed' ? g.term.values.price : `${g.kind} ${g.reason}`
  }

  it('follows the amendment chain by date', () => {
    expect(['2025-06-30', '2025-07-01', '2025-12-31', '2026-01-01', '2026-12-01'].map((d) => priceOn('WIDGET', d))).toEqual([10, 9, 9, 9.5, 9.5])
  })

  it('reports the terms an amendment replaced', () => {
    const g = governingTerm(index, 'SUP-A', 'WIDGET', '2026-02-01')
    expect(g.kind === 'governed' && g.superseded.map((t) => t.values.price)).toEqual([10, 9])
  })

  it('says why when nothing governs: never priced, expired, not yet in effect, contradictory', () => {
    expect(priceOn('MYSTERY', '2025-03-01')).toBe('none never_priced')
    expect(priceOn('SPROCKET', '2027-03-01')).toBe('none expired')
    expect(priceOn('SPROCKET', '2024-12-31')).toBe('none not_yet_effective')
    expect(priceOn('GADGET', '2025-03-01')).toBe('ambiguous contradictory')
  })

  it('does not reach across suppliers', () => {
    expect(governingTerm(index, 'SUP-B', 'WIDGET', '2025-03-01')).toEqual({ kind: 'none', reason: 'never_priced' })
  })
})

describe('query 2: invoice lines with no governing term, and why', () => {
  it('lists them with the reason', () => {
    expect(ungovernedLines(index).map((u) => `${u.lineId} ${u.itemId} ${u.reason}`)).toEqual(['I1-L2 GADGET contradictory', 'I1-L3 MYSTERY never_priced', 'I3-L1 SPROCKET expired'])
  })
})

describe('query 3: renegotiation candidates', () => {
  const findings: Finding[] = [
    { lineId: 'I2-L1', type: 'price_above_contract', expected: 9, charged: 9.5, overchargeDollars: 50, status: 'flag', evidence: {} },
    { lineId: 'I1-L3', type: 'no_governing_term', expected: null, charged: 50, overchargeDollars: 0, status: 'abstain', reason: 'never_priced', evidence: {} }
  ]

  it('returns contracts expiring within 90 days of the as-of date, with trailing spend and the overcharges found', () => {
    const out = renegotiationCandidates(index, findings, '2026-12-01')
    expect(out).toEqual([{ contractId: 'CT-A', supplierId: 'SUP-A', supplierName: 'Alpha Supply', expiryDate: '2027-01-31', daysToExpiry: 61, trailingSpend: 950, overchargeCount: 1, overchargeDollars: 50, flaggedLineIds: ['I2-L1'] }])
  })

  it('ranks by trailing spend, counting only the twelve months before the as-of date', () => {
    const out = renegotiationCandidates(index, findings, '2026-12-01', 800)
    expect(out.map((c) => [c.contractId, c.trailingSpend])).toEqual([['CT-B', 2000], ['CT-A', 950]])
  })

  it('leaves out a contract that has already expired', () => {
    expect(renegotiationCandidates(index, findings, '2027-02-15')).toEqual([])
  })
})
