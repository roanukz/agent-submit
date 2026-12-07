import { describe, expect, it } from 'vitest'
import type { Validated } from '../src/evidence.js'
import { buildGraph } from '../src/graph.js'
import { expectedUnitPrice, reconcile, termPrice } from '../src/reconcile.js'
import type { Invoice, InvoiceLine, PriceTerm, RawTerm, TermValues } from '../src/terms.js'

const SUPPLIER = { id: 'SUP-X', name: 'Example Supply', location: 'Dayton, OH' }

function term(itemId: string, kind: RawTerm['kind'], values: TermValues, extra: Partial<RawTerm> = {}) {
  return { docId: 'CT-X', clauseRef: 'A.1', itemId, kind, uom: 'each' as const, caseSize: null, values, quote: `${itemId} quote`, quoteStart: 0, quoteEnd: 5, ...extra }
}

function line(id: string, itemId: string, quantity: number, unitPrice: number, uom: InvoiceLine['uom'] = 'each'): InvoiceLine {
  return { id, itemId, description: itemId, quantity, uom, unitPrice, extended: Math.round(quantity * unitPrice * 100) / 100 }
}

function world(terms: ReturnType<typeof term>[], invoices: Invoice[], amendments: Validated['amendments'] = []) {
  const validated: Validated = { contractId: 'CT-X', contract: { docId: 'CT-X', effectiveDate: '2025-01-01', expiryDate: '2026-12-31' }, amendments, terms, droppedTerms: [], droppedFacts: [] }
  return buildGraph([{ contractId: 'CT-X', supplier: SUPPLIER, validated, invoices }])
}

const invoice = (id: string, date: string, lines: InvoiceLine[]): Invoice => ({ id, supplierId: 'SUP-X', date, lines })

describe('expected price by term kind', () => {
  const dated = (kind: PriceTerm['kind'], values: TermValues, extra: Partial<PriceTerm> = {}): PriceTerm => ({ id: 't', itemId: 'I', kind, values, uom: 'each', caseSize: null, effectiveFrom: '2025-01-01', effectiveTo: '2027-12-31', anchorDate: '2025-01-01', sourceDocId: 'CT-X', clauseRef: 'A.1', quote: 'q', quoteStart: 0, quoteEnd: 1, ...extra })

  it('fixed: the stated price', () => {
    expect(termPrice(dated('fixed', { price: 4.2 }), '2025-06-01', 10)).toBe(4.2)
  })
  it('discount: list less the percent, rounded to the cent', () => {
    expect(termPrice(dated('discount', { listPrice: 11.78, discountPct: 20 }), '2025-06-01', 10)).toBe(9.42)
  })
  it('tiered: the quantity on the order picks the tier, and one below a break stays in the tier below', () => {
    const t = dated('tiered', { tiers: [{ minQty: 1, price: 5 }, { minQty: 100, price: 4.6 }, { minQty: 500, price: 4.2 }] })
    expect([1, 99, 100, 499, 500, 5000].map((q) => termPrice(t, '2025-06-01', q))).toEqual([5, 5, 4.6, 4.6, 4.2, 4.2])
  })
  it('capped: no step before the first anniversary, one step per anniversary after, each rounded to the cent', () => {
    const t = dated('capped', { price: 18, capPct: 3 })
    expect(termPrice(t, '2025-12-31', 1)).toBe(18)
    expect(termPrice(t, '2026-01-01', 1)).toBe(18.54)
    expect(termPrice(t, '2027-01-01', 1)).toBe(19.1)
  })
  it('converts a case price to single units, and refuses a case billed against a price per each', () => {
    const perCase = dated('fixed', { price: 36 }, { uom: 'case', caseSize: 12 })
    expect(expectedUnitPrice(perCase, line('L', 'I', 24, 3, 'each'), '2025-06-01')).toBe(3)
    expect(expectedUnitPrice(perCase, line('L', 'I', 2, 36, 'case'), '2025-06-01')).toBe(36)
    expect(expectedUnitPrice(dated('fixed', { price: 3 }), line('L', 'I', 2, 36, 'case'), '2025-06-01')).toBeNull()
  })
})

describe('reconcile', () => {
  it('flags a price above contract with the dollars, and leaves a correct line alone', () => {
    const g = world([term('I1', 'fixed', { price: 10 })], [invoice('INV-1', '2025-03-01', [line('L1', 'I1', 5, 10), line('L2', 'I1', 4, 11.5)])])
    const r = reconcile(g)
    expect(r.findings).toHaveLength(1)
    expect(r.findings[0]).toMatchObject({ lineId: 'L2', type: 'price_above_contract', status: 'flag', expected: 10, charged: 11.5, overchargeDollars: 6, evidence: { quote: 'I1 quote', docId: 'CT-X', clauseRef: 'A.1' } })
    expect(r.governedBy.map((e) => e.from)).toEqual(['L1', 'L2'])
  })

  it('allows one cent per unit and no more', () => {
    const g = world([term('I1', 'fixed', { price: 10 })], [invoice('INV-1', '2025-03-01', [line('L1', 'I1', 100, 10.01)]), invoice('INV-2', '2025-03-02', [line('L2', 'I1', 100, 10.02)])])
    expect(reconcile(g).findings.map((f) => f.lineId)).toEqual(['L2'])
  })

  it('counts an undercharge and does not flag it', () => {
    const r = reconcile(world([term('I1', 'fixed', { price: 10 })], [invoice('INV-1', '2025-03-01', [line('L1', 'I1', 10, 9.5)])]))
    expect(r.findings).toEqual([])
    expect(r.undercharges).toEqual([{ lineId: 'L1', dollars: 5 }])
  })

  it('names each mistake from the price that was charged', () => {
    const terms = [
      term('TIER', 'tiered', { tiers: [{ minQty: 1, price: 5 }, { minQty: 100, price: 4.6 }] }),
      term('DISC', 'discount', { listPrice: 40, discountPct: 10 }),
      term('CAP', 'capped', { price: 20, capPct: 5 }),
      term('CASE', 'fixed', { price: 36 }, { uom: 'case', caseSize: 12 }),
      term('FREIGHT', 'freight', { freightIncluded: true }),
      term('OLD', 'fixed', { price: 9 }),
      term('OLD', 'fixed', { price: 8 }, { docId: 'CT-X-A1' })
    ]
    const g = world(
      terms,
      [
        invoice('INV-1', '2025-06-01', [line('L1', 'TIER', 150, 5), line('L2', 'DISC', 3, 40), line('L3', 'CAP', 2, 21), line('L4', 'CASE', 12, 36, 'each'), line('L5', 'FREIGHT', 1, 75)]),
        invoice('INV-2', '2026-02-01', [line('L6', 'CAP', 2, 22), line('L7', 'OLD', 10, 9), line('L8', 'CAP', 2, 21)])
      ],
      [{ docId: 'CT-X-A1', effectiveDate: '2025-09-01', newExpiry: null }]
    )
    const byLine = Object.fromEntries(reconcile(g).findings.map((f) => [f.lineId, `${f.type} ${f.overchargeDollars}`]))
    expect(byLine).toEqual({
      L1: 'tier_not_applied 60',
      L2: 'discount_not_applied 12',
      L3: 'increase_before_anniversary 2',
      L4: 'each_at_case_price 396',
      L5: 'freight_charged 75',
      L6: 'increase_above_cap 2',
      L7: 'old_price_after_amendment 10'
    })
  })

  it('flags the second copy of a line on one invoice, with both line ids as the evidence', () => {
    const g = world([term('I1', 'fixed', { price: 10 })], [invoice('INV-1', '2025-03-01', [line('L1', 'I1', 5, 10), line('L2', 'I1', 5, 10)]), invoice('INV-2', '2025-04-01', [line('L3', 'I1', 5, 10)])])
    const r = reconcile(g)
    expect(r.findings).toEqual([{ lineId: 'L2', type: 'duplicate_line', expected: 0, charged: 10, overchargeDollars: 50, status: 'flag', evidence: { lineIds: ['L1', 'L2'] } }])
  })

  it('abstains with the reason and claims nothing when no term governs', () => {
    const g = world([term('I1', 'fixed', { price: 10 })], [invoice('INV-1', '2025-03-01', [line('L1', 'UNLISTED', 5, 99)]), invoice('INV-2', '2027-02-01', [line('L2', 'I1', 5, 99)]), invoice('INV-3', '2024-06-01', [line('L3', 'I1', 5, 99)])])
    expect(reconcile(g).findings.map((f) => `${f.lineId} ${f.status} ${f.reason} ${f.overchargeDollars}`)).toEqual(['L1 abstain never_priced 0', 'L2 abstain expired 0', 'L3 abstain not_yet_effective 0'])
  })

  it('sends a line to review, with every competing clause, when two terms price the same item', () => {
    const g = world([term('I1', 'fixed', { price: 10 }), term('I1', 'fixed', { price: 9.5 }, { clauseRef: '4.6', quote: 'second quote' })], [invoice('INV-1', '2025-03-01', [line('L1', 'I1', 5, 10)])])
    const [f] = reconcile(g).findings
    expect(f).toMatchObject({ status: 'review', reason: 'contradictory', overchargeDollars: 0 })
    expect(f!.evidence.candidates?.map((c) => c.clauseRef)).toEqual(['A.1', '4.6'])
  })

  it('is pure: the same graph gives the same answer and is not changed by being read', () => {
    const g = world([term('I1', 'fixed', { price: 10 })], [invoice('INV-1', '2025-03-01', [line('L1', 'I1', 5, 12)])])
    const before = JSON.stringify(g)
    const first = JSON.stringify(reconcile(g))
    expect(JSON.stringify(reconcile(g))).toBe(first)
    expect(JSON.stringify(g)).toBe(before)
  })
})
