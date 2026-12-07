/**
 * The evidence validator. A term is kept only if two things hold:
 *
 *   1. its quote is a substring of the named document, after Unicode NFKC,
 *      whitespace collapse, quote flattening and case folding, and nothing else;
 *   2. every number the term claims appears in that quote in a recognized
 *      format: money as money, a percent as a percent, a quantity as a plain
 *      number.
 *
 * A document's own dates get the same treatment: the date must be written in
 * the sentence quoted for it. There is no fuzzy matching here and there must
 * never be. A term that fails is dropped and counted, not repaired.
 */
import type { ContractDocument, DocFact, Extraction, RawTerm, Tier } from './terms.js'

export type DropReason = 'unknown_document' | 'quote_not_found' | 'value_not_in_quote' | 'malformed_term' | 'document_dates_unverified'

export interface DroppedTerm {
  term: RawTerm
  reason: DropReason
  detail: string
}

export interface DroppedFact {
  docId: string
  field: 'effectiveDate' | 'expiryDate'
  reason: DropReason
  detail: string
}

export interface EvidencedTerm extends RawTerm {
  /** Offsets of the quote in the document text after NFKC. */
  quoteStart: number
  quoteEnd: number
}

export interface Validated {
  contractId: string
  /** The contract's own dates, when both passed. Null means no term can be dated. */
  contract: { docId: string; effectiveDate: string; expiryDate: string } | null
  amendments: { docId: string; effectiveDate: string; newExpiry: string | null }[]
  terms: EvidencedTerm[]
  droppedTerms: DroppedTerm[]
  droppedFacts: DroppedFact[]
}

/** Quote marks, by code point, that are flattened to a straight single or double quote. */
const SINGLE_QUOTES = [0x2018, 0x2019, 0x201a, 0x201b, 0x2032, 0x60]
const DOUBLE_QUOTES = [0x201c, 0x201d, 0x201e, 0x201f, 0xab, 0xbb]
const QUOTE_MARKS: Record<string, string> = Object.fromEntries([...SINGLE_QUOTES.map((c) => [String.fromCharCode(c), "'"]), ...DOUBLE_QUOTES.map((c) => [String.fromCharCode(c), '"'])])

/**
 * The four allowed normalizations, with a map from each character of the
 * result back to its place in the NFKC text, so a match can be reported as
 * offsets a reader can check.
 */
export function normalizeWithMap(text: string): { norm: string; map: number[] } {
  const source = text.normalize('NFKC')
  let norm = ''
  const map: number[] = []
  let pendingSpace = false
  for (let i = 0; i < source.length; i++) {
    const ch = source[i] as string
    if (/\s/.test(ch)) {
      pendingSpace = norm.length > 0
      continue
    }
    if (pendingSpace) {
      norm += ' '
      map.push(i - 1)
      pendingSpace = false
    }
    const folded = (QUOTE_MARKS[ch] ?? ch).toLowerCase()
    for (const out of folded) {
      norm += out
      map.push(i)
    }
  }
  return { norm, map }
}

export function normalize(text: string): string {
  return normalizeWithMap(text).norm
}

/** Where the quote sits in the document, as offsets into the NFKC text, or null if it is not there. */
export function findQuote(documentText: string, quote: string): { start: number; end: number } | null {
  const needle = normalize(quote)
  if (needle.length === 0) return null
  const hay = normalizeWithMap(documentText)
  const at = hay.norm.indexOf(needle)
  if (at < 0) return null
  return { start: hay.map[at] as number, end: (hay.map[at + needle.length - 1] as number) + 1 }
}

export interface NumbersInQuote {
  money: number[]
  percent: number[]
  plain: number[]
}

const NUMBER = /(us\$\s?|usd\s?|\$\s?)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(\s?%|\s?percent\b|\s?pct\b|\s?per cent\b|\s?dollars\b|\s?usd\b)?/g

/** Every number in a quote, sorted by how it is written: with a currency mark, with a percent mark, or bare. */
export function numbersIn(quote: string): NumbersInQuote {
  const out: NumbersInQuote = { money: [], percent: [], plain: [] }
  for (const m of normalize(quote).matchAll(NUMBER)) {
    const value = Number((m[2] as string).replace(/,/g, ''))
    const suffix = (m[3] ?? '').trim()
    if (m[1] || suffix === 'dollars' || suffix === 'usd') out.money.push(value)
    else if (suffix) out.percent.push(value)
    else out.plain.push(value)
  }
  return out
}

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MONTH_PATTERN = MONTH_NAMES.join('|')

function iso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Every date in a quote, in the four formats the validator recognizes. Figures with slashes read month first. */
export function datesIn(quote: string): string[] {
  const text = normalize(quote)
  const found: (string | null)[] = []
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) found.push(iso(Number(m[1]), Number(m[2]), Number(m[3])))
  for (const m of text.matchAll(new RegExp(`\\b(${MONTH_PATTERN}) (\\d{1,2}), ?(\\d{4})\\b`, 'g'))) found.push(iso(Number(m[3]), MONTH_NAMES.indexOf(m[1] as string) + 1, Number(m[2])))
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2}) (${MONTH_PATTERN}) (\\d{4})\\b`, 'g'))) found.push(iso(Number(m[3]), MONTH_NAMES.indexOf(m[2] as string) + 1, Number(m[1])))
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) found.push(iso(Number(m[3]), Number(m[1]), Number(m[2])))
  return found.filter((d): d is string => d !== null)
}

const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) < tolerance
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0

/** Is the term a complete statement of its kind? Returns a description of what is wrong, or null. */
export function malformed(term: RawTerm): string | null {
  const v = term.values
  if (!term.itemId || !term.quote) return 'no item or no quote'
  if (term.uom === 'case' && !(Number.isInteger(term.caseSize) && (term.caseSize as number) >= 2)) return 'case with no case size'
  if (term.kind === 'fixed' && !positive(v.price)) return 'fixed term with no price'
  if (term.kind === 'discount' && !(positive(v.listPrice) && positive(v.discountPct) && (v.discountPct as number) < 100)) return 'discount term with no list price or percent'
  if (term.kind === 'capped' && !(positive(v.price) && typeof v.capPct === 'number' && v.capPct >= 0)) return 'capped term with no price or cap'
  if (term.kind === 'freight' && typeof v.freightIncluded !== 'boolean') return 'freight term that takes no position'
  if (term.kind === 'tiered') {
    const tiers = v.tiers ?? []
    if (tiers.length < 2) return 'tiered term with fewer than two tiers'
    const ordered = tiers.every((t: Tier, i: number) => positive(t.price) && Number.isInteger(t.minQty) && t.minQty >= 1 && (i === 0 || t.minQty > (tiers[i - 1] as Tier).minQty))
    if (!ordered) return 'tiers out of order or without prices'
  }
  return null
}

/** The first number the term claims that the quote does not show, or null when all are there. */
export function missingValue(term: RawTerm): string | null {
  const seen = numbersIn(term.quote)
  const money = (x: number) => seen.money.some((m) => near(m, x, 0.005))
  const percent = (x: number) => seen.percent.some((p) => near(p, x, 1e-6))
  const plain = (x: number) => seen.plain.some((p) => p === x)
  const v = term.values
  if (term.uom === 'case' && !plain(term.caseSize as number)) return `case size ${term.caseSize}`
  if ((term.kind === 'fixed' || term.kind === 'capped') && !money(v.price as number)) return `price ${v.price}`
  if (term.kind === 'capped' && !percent(v.capPct as number)) return `cap ${v.capPct}`
  if (term.kind === 'discount' && !money(v.listPrice as number)) return `list price ${v.listPrice}`
  if (term.kind === 'discount' && !percent(v.discountPct as number)) return `discount ${v.discountPct}`
  if (term.kind === 'tiered') {
    for (const tier of v.tiers as Tier[]) {
      if (!money(tier.price)) return `tier price ${tier.price}`
      // A first tier that starts at one unit is the default and needs no number of its own.
      if (tier.minQty > 1 && !plain(tier.minQty)) return `tier break ${tier.minQty}`
    }
  }
  return null
}

function checkDate(doc: ContractDocument, field: DroppedFact['field'], date: string, quote: string | null): DroppedFact | null {
  const fail = (reason: DropReason, detail: string): DroppedFact => ({ docId: doc.id, field, reason, detail })
  if (!quote || !findQuote(doc.text, quote)) return fail('quote_not_found', quote ?? 'no quote given')
  if (!datesIn(quote).includes(date)) return fail('value_not_in_quote', `date ${date}`)
  return null
}

/** Run both checks on everything a reader extracted. Whatever fails is listed, with the reason. */
export function validateExtraction(extraction: Extraction, documents: ContractDocument[]): Validated {
  const byId = new Map(documents.map((d) => [d.id, d]))
  const out: Validated = { contractId: extraction.contractId, contract: null, amendments: [], terms: [], droppedTerms: [], droppedFacts: [] }
  const datedDocs = new Set<string>()

  for (const fact of extraction.documents) {
    const doc = byId.get(fact.docId)
    if (!doc) {
      out.droppedFacts.push({ docId: fact.docId, field: 'effectiveDate', reason: 'unknown_document', detail: fact.docId })
      continue
    }
    const effective = checkDate(doc, 'effectiveDate', fact.effectiveDate, fact.effectiveDateQuote)
    const expiry = fact.expiryDate === null ? null : checkDate(doc, 'expiryDate', fact.expiryDate, fact.expiryDateQuote)
    if (effective) out.droppedFacts.push(effective)
    if (expiry) out.droppedFacts.push(expiry)
    if (doc.role === 'contract') {
      // A contract needs both of its dates. Without them nothing it states can be placed in time.
      if (!effective && !expiry && fact.expiryDate !== null && out.contract === null) {
        out.contract = { docId: doc.id, effectiveDate: fact.effectiveDate, expiryDate: fact.expiryDate }
        datedDocs.add(doc.id)
      }
    } else if (!effective && !out.amendments.some((a) => a.docId === doc.id)) {
      out.amendments.push({ docId: doc.id, effectiveDate: fact.effectiveDate, newExpiry: expiry ? null : fact.expiryDate })
      datedDocs.add(doc.id)
    }
  }
  // An amendment cannot be placed without the contract it amends.
  if (out.contract === null) {
    datedDocs.clear()
    out.amendments = []
  }

  for (const term of extraction.terms) {
    const drop = (reason: DropReason, detail: string) => out.droppedTerms.push({ term, reason, detail })
    const doc = byId.get(term.docId)
    if (!doc) {
      drop('unknown_document', term.docId)
      continue
    }
    const shape = malformed(term)
    if (shape) {
      drop('malformed_term', shape)
      continue
    }
    const span = findQuote(doc.text, term.quote)
    if (!span) {
      drop('quote_not_found', term.quote.slice(0, 120))
      continue
    }
    const missing = missingValue(term)
    if (missing) {
      drop('value_not_in_quote', missing)
      continue
    }
    if (!datedDocs.has(doc.id)) {
      drop('document_dates_unverified', doc.id)
      continue
    }
    out.terms.push({ ...term, quoteStart: span.start, quoteEnd: span.end })
  }
  return out
}

/** Does a free-standing quote appear in any of the documents? Used to grade the arms that have no validator. */
export function quoteAppears(quote: string, documents: ContractDocument[], docId?: string): boolean {
  const named = docId ? documents.filter((d) => d.id === docId) : []
  return (named.length > 0 ? named : documents).some((d) => findQuote(d.text, quote) !== null)
}

export type { DocFact }
