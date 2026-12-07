import { describe, expect, it } from 'vitest'
import { datesIn, findQuote, missingValue, normalize, numbersIn, validateExtraction } from '../src/evidence.js'
import type { ContractDocument, Extraction, RawTerm } from '../src/terms.js'

const TEXT = [
  'SUPPLY AGREEMENT',
  '1.1 This Agreement takes effect on March 4, 2025 (the "Effective Date").',
  '1.2 This Agreement expires on March 3, 2027.',
  '3.4 Overdue amounts bear interest at 1.5% per month.',
  'A.1 The net unit price for ITM-0001 (Hex bolt, M8 zinc) is $0.42 per each.',
  'A.2 | ITM-0002 | Copy paper | Unit: case of 10 | List price: USD 1,480.00 | Discount: 12.5 percent',
  'A.3 ITM-0003 costs $5.00 for each single unit. Once the quantity on an order reaches 100, the price drops to $4.60, and once it reaches 1,000 it drops to $4.20.'
].join('\n')
const DOC: ContractDocument = { id: 'CT-X', role: 'contract', text: TEXT }

const fixed: RawTerm = { docId: 'CT-X', clauseRef: 'A.1', itemId: 'ITM-0001', kind: 'fixed', uom: 'each', caseSize: null, values: { price: 0.42 }, quote: 'The net unit price for ITM-0001 (Hex bolt, M8 zinc) is $0.42 per each.' }
const discount: RawTerm = { docId: 'CT-X', clauseRef: 'A.2', itemId: 'ITM-0002', kind: 'discount', uom: 'case', caseSize: 10, values: { listPrice: 1480, discountPct: 12.5 }, quote: 'A.2 | ITM-0002 | Copy paper | Unit: case of 10 | List price: USD 1,480.00 | Discount: 12.5 percent' }
const tiered: RawTerm = { docId: 'CT-X', clauseRef: 'A.3', itemId: 'ITM-0003', kind: 'tiered', uom: 'each', caseSize: null, values: { tiers: [{ minQty: 1, price: 5 }, { minQty: 100, price: 4.6 }, { minQty: 1000, price: 4.2 }] }, quote: 'ITM-0003 costs $5.00 for each single unit. Once the quantity on an order reaches 100, the price drops to $4.60, and once it reaches 1,000 it drops to $4.20.' }

const reading = (terms: RawTerm[], patch: Partial<Extraction['documents'][number]> = {}): Extraction => ({
  contractId: 'CT-X',
  documents: [{ docId: 'CT-X', role: 'contract', effectiveDate: '2025-03-04', effectiveDateQuote: 'This Agreement takes effect on March 4, 2025', expiryDate: '2027-03-03', expiryDateQuote: 'This Agreement expires on March 3, 2027.', ...patch }],
  terms
})

/** Curly double quotes, built from code points so the file stays plain ASCII. */
const LEFT = String.fromCharCode(0x201c)
const RIGHT = String.fromCharCode(0x201d)

describe('the four normalizations and no others', () => {
  it('folds case, collapses whitespace, flattens quote marks and applies NFKC', () => {
    expect(normalize(`  The  ${LEFT}Effective\n\tDate${RIGHT}  `)).toBe('the "effective date"')
    expect(normalize(`${String.fromCharCode(0xfb01)}xed price`)).toBe('fixed price')
    expect(normalize(`Buyer${String.fromCharCode(0x2019)}s dock`)).toBe("buyer's dock")
  })

  it('finds a quote across a line break and reports offsets that give the quote back', () => {
    const span = findQuote(TEXT, `takes effect on march 4, 2025 (THE ${LEFT}Effective Date${RIGHT}). 1.2 This Agreement   expires`)
    expect(span).not.toBeNull()
    expect(TEXT.slice(span!.start, span!.end)).toBe('takes effect on March 4, 2025 (the "Effective Date").\n1.2 This Agreement expires')
  })

  it('does not match on anything looser: a changed character, a different dash or a missing word all fail', () => {
    expect(findQuote(TEXT, 'The net unit price for ITM-0001 (Hex bolt, M8 zinc) is $0.43 per each.')).toBeNull()
    // An en dash where the document has a hyphen. Built from its code point so this file holds no long dash.
    expect(findQuote(TEXT, `The net unit price for ITM${String.fromCharCode(0x2013)}0001`)).toBeNull()
    expect(findQuote(TEXT, 'The unit price for ITM-0001')).toBeNull()
    expect(findQuote(TEXT, '')).toBeNull()
  })
})

describe('numbers and dates in a quote', () => {
  it('sorts numbers by how they are written', () => {
    const n = numbersIn('USD 1,480.00 less 12.5 percent, or US$7.25, or 30 dollars; case of 10, 3% cap, 1,000 units')
    expect(n.money).toEqual([1480, 7.25, 30])
    expect(n.percent).toEqual([12.5, 3])
    expect(n.plain).toEqual([10, 1000])
  })

  it('reads the four date formats and treats slashed figures as month first', () => {
    expect(datesIn('on March 4, 2025')).toEqual(['2025-03-04'])
    expect(datesIn('on 4 March 2025')).toEqual(['2025-03-04'])
    expect(datesIn('on 2025-03-04')).toEqual(['2025-03-04'])
    expect(datesIn('on 03/04/2025')).toEqual(['2025-03-04'])
    expect(datesIn('some time in spring')).toEqual([])
  })
})

describe('the value-in-quote check', () => {
  it('passes a term whose every number is in its quote', () => {
    for (const term of [fixed, discount, tiered]) expect(missingValue(term), term.itemId).toBeNull()
  })

  it('names the first number the quote does not show', () => {
    expect(missingValue({ ...fixed, values: { price: 0.41 } })).toBe('price 0.41')
    expect(missingValue({ ...discount, values: { listPrice: 1480, discountPct: 15 } })).toBe('discount 15')
    expect(missingValue({ ...discount, caseSize: 12 })).toBe('case size 12')
    expect(missingValue({ ...tiered, values: { tiers: [{ minQty: 1, price: 5 }, { minQty: 250, price: 4.6 }] } })).toBe('tier break 250')
  })

  it('does not accept a percent where money is claimed, or money where a quantity is claimed', () => {
    expect(missingValue({ ...fixed, quote: 'ITM-0001 at 0.42 percent', values: { price: 0.42 } })).toBe('price 0.42')
    expect(missingValue({ ...tiered, quote: 'ITM-0003 costs $5.00, then $4.60 at $100, then $4.20 at $1,000' })).toBe('tier break 100')
  })
})

describe('validateExtraction', () => {
  it('keeps evidenced terms and records where each quote sits', () => {
    const v = validateExtraction(reading([fixed, discount, tiered]), [DOC])
    expect(v.droppedTerms).toEqual([])
    expect(v.contract).toEqual({ docId: 'CT-X', effectiveDate: '2025-03-04', expiryDate: '2027-03-03' })
    for (const t of v.terms) expect(normalize(TEXT.slice(t.quoteStart, t.quoteEnd))).toBe(normalize(t.quote))
  })

  it('drops a term, and says why, for each way it can fail', () => {
    const bad: RawTerm[] = [
      { ...fixed, docId: 'CT-Y' },
      { ...fixed, values: {} },
      { ...fixed, quote: 'The net unit price for ITM-0001 is about forty cents.' },
      { ...fixed, values: { price: 0.4 } }
    ]
    const v = validateExtraction(reading(bad), [DOC])
    expect(v.terms).toEqual([])
    expect(v.droppedTerms.map((d) => d.reason)).toEqual(['unknown_document', 'malformed_term', 'quote_not_found', 'value_not_in_quote'])
  })

  it('keeps no term from a contract whose own dates are not in the sentences quoted for them', () => {
    const v = validateExtraction(reading([fixed], { expiryDate: '2028-03-03' }), [DOC])
    expect(v.contract).toBeNull()
    expect(v.terms).toEqual([])
    expect(v.droppedTerms.map((d) => d.reason)).toEqual(['document_dates_unverified'])
    expect(v.droppedFacts.map((d) => `${d.field} ${d.reason}`)).toEqual(['expiryDate value_not_in_quote'])
  })
})
