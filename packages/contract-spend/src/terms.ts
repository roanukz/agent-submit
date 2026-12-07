/**
 * Every shape the package passes around: what a contract states, what an
 * invoice bills, what the planting code knows to be true, and what an arm
 * reports. No logic lives here beyond a few small helpers on dates and money.
 */

/** The fixed as-of date. Nothing in the package reads the clock for a result. */
export const AS_OF = '2026-12-01'

/** The invoice line item id that carries a freight charge. */
export const FREIGHT_ITEM = 'FREIGHT'

export type PriceKind = 'fixed' | 'discount' | 'tiered' | 'capped'
export type TermKind = PriceKind | 'freight'
export type Uom = 'each' | 'case'

export interface Tier {
  /** The smallest quantity on one order that earns this price. */
  minQty: number
  price: number
}

/** The numbers a term claims. Which fields are set depends on the kind. */
export interface TermValues {
  /** fixed: the net unit price. capped: the price for the first contract year. */
  price?: number
  /** discount: the list price the discount comes off. */
  listPrice?: number
  /** discount: percent off the list price. */
  discountPct?: number
  /** tiered: per-order quantity tiers, lowest quantity first. */
  tiers?: Tier[]
  /** capped: the largest increase allowed at each anniversary, in percent. */
  capPct?: number
  /** freight: true when delivery is inside the prices and may not be billed. */
  freightIncluded?: boolean
}

/** One thing a reader says a document states. The reader is a model, or the generator for the true terms. */
export interface RawTerm {
  docId: string
  clauseRef: string
  itemId: string
  kind: TermKind
  uom: Uom
  /** Units in a case when uom is case, otherwise null. */
  caseSize: number | null
  values: TermValues
  /** The verbatim sentence or row that states the term. */
  quote: string
  /** Phrasing family, known for true terms only. */
  family?: string
}

/** The dates a document states about itself, each with the sentence that states it. */
export interface DocFact {
  docId: string
  role: 'contract' | 'amendment'
  effectiveDate: string
  effectiveDateQuote: string
  /** A contract's expiry, or the new expiry an amendment sets. Null when the document sets none. */
  expiryDate: string | null
  expiryDateQuote: string | null
}

/** Everything read out of one contract and its amendments. */
export interface Extraction {
  contractId: string
  documents: DocFact[]
  terms: RawTerm[]
}

/** A term that passed evidence and has been dated through the amendment chain. */
export interface PriceTerm {
  id: string
  itemId: string
  kind: TermKind
  values: TermValues
  uom: Uom
  caseSize: number | null
  effectiveFrom: string
  effectiveTo: string
  /** The contract effective date, which the capped kind counts anniversaries from. */
  anchorDate: string
  sourceDocId: string
  clauseRef: string
  quote: string
  /** Character offsets of the quote in the source document. */
  quoteStart: number
  quoteEnd: number
  family?: string
}

export interface ContractDocument {
  id: string
  role: 'contract' | 'amendment'
  text: string
}

export interface InvoiceLine {
  id: string
  itemId: string
  description: string
  quantity: number
  uom: Uom
  unitPrice: number
  /** quantity times unitPrice, rounded to the cent. */
  extended: number
}

export interface Invoice {
  id: string
  supplierId: string
  date: string
  lines: InvoiceLine[]
}

export interface Supplier {
  id: string
  name: string
  location: string
}

export interface Item {
  id: string
  name: string
  category: string
  /** List price per single unit, in USD. */
  listPrice: number
}

export const OVERCHARGE_TYPES = [
  'price_above_contract',
  'tier_not_applied',
  'increase_above_cap',
  'increase_before_anniversary',
  'discount_not_applied',
  'freight_charged',
  'each_at_case_price',
  'duplicate_line',
  'old_price_after_amendment'
] as const
export type OverchargeType = (typeof OVERCHARGE_TYPES)[number]

export const DECOY_TYPES = ['higher_price_after_amendment', 'qty_just_under_tier', 'increase_at_cap', 'case_price_per_case'] as const
export type DecoyType = (typeof DECOY_TYPES)[number]

export const GAP_KINDS = ['never_priced', 'contradictory', 'expired'] as const
export type GapKind = (typeof GAP_KINDS)[number]

/** What the planting code knows about one invoice line. */
export interface TruthLine {
  lineId: string
  contractId: string
  label: 'clean' | 'overcharge' | 'decoy' | 'gap'
  /** Set for an overcharge. */
  overchargeType?: OverchargeType
  /** The planted overcharge in USD. Zero for every other label. */
  dollars: number
  decoyType?: DecoyType
  gapKind?: GapKind
  /** The contract unit price for this line in the line's unit of measure, where one exists. */
  correctUnitPrice: number | null
  /** Phrasing family of the clause that governs the line, where one does. */
  family: string | null
  /** True when that family appears in the test set only. */
  heldOutFamily: boolean
  /** True when the line was billed below the contract price. */
  undercharge: boolean
}

export type FindingStatus = 'flag' | 'abstain' | 'review'

/** Why a line has no single governing term. */
export type NoTermReason = 'never_priced' | 'contradictory' | 'expired' | 'not_yet_effective' | 'unit_mismatch' | 'model_undetermined'

export interface FindingEvidence {
  quote?: string
  docId?: string
  clauseRef?: string
  /** Both line ids, for a duplicate. */
  lineIds?: string[]
  /** Every competing clause, when more than one term claims the line. */
  candidates?: { quote: string; docId: string; clauseRef: string }[]
}

/** One schema for all five arms, so one scorer reads them. */
export interface Finding {
  lineId: string
  /** An overcharge type from the reconcile engine, or model_claim for the model-only arms. */
  type: OverchargeType | 'model_claim' | 'no_governing_term'
  expected: number | null
  charged: number
  overchargeDollars: number
  status: FindingStatus
  /** Set when status is abstain or review. */
  reason?: NoTermReason
  /** The arm's own words, for the model-only arms. */
  note?: string
  evidence: FindingEvidence
}

/** What every arm is handed for one contract. Nothing here carries a label. */
export interface ArmInput {
  contractId: string
  supplier: Supplier
  documents: ContractDocument[]
  invoices: Invoice[]
}

/** Round to the cent, with the usual nudge so 1.005 goes up. */
export function round2(x: number): number {
  return Math.round((x + Number.EPSILON) * 100) / 100
}

/** Days since the epoch for an ISO date, in UTC so no time zone leaks in. */
export function dayNumber(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000)
}

export function isoFromDay(day: number): string {
  return new Date(day * 86400000).toISOString().slice(0, 10)
}

export function addDays(iso: string, days: number): string {
  return isoFromDay(dayNumber(iso) + days)
}

/** The same month and day, a number of years later. February 29 falls back to the 28th. */
export function addYears(iso: string, years: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  const target = new Date(Date.UTC(y + years, m - 1, d))
  if (target.getUTCMonth() !== m - 1) return new Date(Date.UTC(y + years, m - 1, 28)).toISOString().slice(0, 10)
  return target.toISOString().slice(0, 10)
}

/** How many anniversaries of the anchor have arrived on or before the date. */
export function anniversariesPassed(anchor: string, date: string): number {
  let n = 0
  while (addYears(anchor, n + 1) <= date) n++
  return n
}
