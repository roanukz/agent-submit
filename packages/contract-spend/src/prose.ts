/**
 * Contract and amendment text, rendered from the structured terms. Each price
 * term is written in one of several phrasing families; the family whose name
 * ends in -x is used in the test set only. Because this file writes the
 * sentence, it also knows the true term and the exact quote that states it,
 * and returns both beside the text.
 *
 * Every document says at its head that it is synthetic.
 */
import { FREIGHT_ITEM, type ContractDocument, type DocFact, type Extraction, type RawTerm, type Supplier, type Tier } from './terms.js'
import type { AmendmentSpec, ContractSpec, DateStyle, ItemSpec, MoneyStyle, PercentStyle } from './world.js'

export const BUYER_NAME = 'Marlow Test Works'
const HEAD = 'SYNTHETIC DOCUMENT. Generated for testing. Not a real agreement.'
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export interface Rendered {
  documents: ContractDocument[]
  /** The true terms and dates, each with the sentence that states it. */
  extraction: Extraction
}

function grouped(n: number, decimals: number): string {
  const [whole, frac] = n.toFixed(decimals).split('.') as [string, string | undefined]
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return frac ? `${withCommas}.${frac}` : withCommas
}

export function formatMoney(style: MoneyStyle, amount: number): string {
  const figure = grouped(amount, 2)
  if (style === 'code') return `USD ${figure}`
  if (style === 'prefixed') return `US$${figure}`
  return `$${figure}`
}

export function formatPercent(style: PercentStyle, value: number): string {
  return style === 'word' ? `${value} percent` : `${value}%`
}

export function formatDate(style: DateStyle, iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  const month = MONTHS[m - 1] as string
  if (style === 'long') return `${month} ${d}, ${y}`
  if (style === 'dmy') return `${d} ${month} ${y}`
  if (style === 'us') return `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}/${y}`
  return iso
}

/** A small stable number from the contract id, for wording choices that should not consume the generator's stream. */
function pickFrom<T>(id: string, salt: number, list: readonly T[]): T {
  let h = salt * 7919
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return list[h % list.length] as T
}

interface Wording {
  money: (x: number) => string
  pct: (x: number) => string
  date: (iso: string) => string
}

function wording(c: ContractSpec): Wording {
  return { money: (x) => formatMoney(c.style.money, x), pct: (x) => formatPercent(c.style.percent, x), date: (iso) => formatDate(c.style.date, iso) }
}

/** "each" or "case of 12", as the seen families and the table write it. */
function unitShort(item: ItemSpec): string {
  return item.uom === 'case' ? `case of ${item.caseSize}` : 'each'
}

/** The held-out families name the unit differently. */
function unitHeld(item: ItemSpec): string {
  return item.uom === 'case' ? `case of ${item.caseSize} units` : 'single unit'
}

function tierLabel(tiers: Tier[], index: number): string {
  const from = (tiers[index] as Tier).minQty
  const next = tiers[index + 1]
  return next ? `${grouped(from, 0)} to ${grouped(next.minQty - 1, 0)}` : `${grouped(from, 0)} or more`
}

interface Entry {
  /** The whole schedule entry as it appears in the document. */
  line: string
  /** The part of it that states the term. */
  quote: string
}

/** One schedule entry for an item, in the item's phrasing family. */
function scheduleEntry(ref: string, item: ItemSpec, w: Wording): Entry {
  const who = `${item.itemId} (${item.name})`
  const style = item.family.slice(item.family.lastIndexOf('-') + 1)
  const row = (cells: string[]): Entry => {
    const line = [ref, item.itemId, item.name, `Unit: ${unitShort(item)}`, ...cells].join(' | ')
    return { line, quote: line }
  }
  const prose = (text: string): Entry => ({ line: `${ref} ${text}`, quote: text })

  if (item.kind === 'fixed') {
    const price = w.money(item.price as number)
    if (style === 'table') return row([`Net unit price: ${price}`])
    if (style === 'a') return prose(`The net unit price for ${who} is ${price} per ${unitShort(item)}.`)
    return prose(`Buyer will pay, and Supplier will accept, ${price} for each ${unitHeld(item)} of ${who} delivered under this Agreement.`)
  }
  if (item.kind === 'discount') {
    const list = w.money(item.listPrice as number)
    const off = w.pct(item.discountPct as number)
    if (style === 'table') return row([`List price: ${list}`, `Discount: ${off}`])
    if (style === 'a') return prose(`${who} is priced at a discount of ${off} off its list price of ${list} per ${unitShort(item)}.`)
    return prose(`For ${who}, Supplier's published list price is ${list} for each ${unitHeld(item)}, and Buyer is entitled to a reduction of ${off} from that figure.`)
  }
  if (item.kind === 'tiered') {
    const tiers = item.tiers as Tier[]
    if (style === 'table') return row(tiers.map((t, i) => `${tierLabel(tiers, i)}: ${w.money(t.price)}`))
    if (style === 'a') return prose(`The net unit price for ${who} depends on the quantity on the order: ${tiers.map((t, i) => `${w.money(t.price)} per each for ${tierLabel(tiers, i)}`).join('; ')}.`)
    const [first, second, third] = tiers as [Tier, Tier, Tier]
    return prose(`${who} costs ${w.money(first.price)} for each single unit. Once the quantity on an order reaches ${grouped(second.minQty, 0)}, the price for every unit on that order drops to ${w.money(second.price)}, and once it reaches ${grouped(third.minQty, 0)} it drops to ${w.money(third.price)}.`)
  }
  const price = w.money(item.price as number)
  const cap = w.pct(item.capPct as number)
  if (style === 'table') return row([`Net unit price: ${price}`, `Annual increase cap: ${cap}`])
  if (style === 'a') return prose(`The net unit price for ${who} is ${price} per each. On each anniversary of the Effective Date, Supplier may increase this price by no more than ${cap}.`)
  return prose(`${who} is supplied at ${price} for each single unit during the first contract year. In each later contract year the price may go up, but never by more than ${cap} over the price of the year before.`)
}

function termFor(docId: string, clauseRef: string, item: ItemSpec, quote: string, family: string, override: { price?: number; discountPct?: number } = {}): RawTerm {
  const base = { docId, clauseRef, itemId: item.itemId, uom: item.uom, caseSize: item.uom === 'case' ? item.caseSize : null, quote, family }
  if (item.kind === 'fixed') return { ...base, kind: 'fixed', values: { price: override.price ?? item.price } }
  if (item.kind === 'discount') return { ...base, kind: 'discount', values: { listPrice: item.listPrice, discountPct: override.discountPct ?? item.discountPct } }
  if (item.kind === 'tiered') return { ...base, kind: 'tiered', values: { tiers: item.tiers } }
  return { ...base, kind: 'capped', values: { price: item.price, capPct: item.capPct } }
}

const FREIGHT_TEXT: Record<string, string> = {
  'freight-in-a': "The prices in Schedule A include delivery to Buyer's receiving dock. Supplier shall not invoice freight, shipping or handling as a separate charge.",
  'freight-in-b': 'Freight is included in the prices. No separate freight or delivery charge is payable by Buyer.',
  'freight-in-x': 'Supplier bears every cost of carriage to the delivery point and will not pass any of it on to Buyer.',
  'freight-bill-a': 'Freight is not included in the prices. Supplier may invoice the actual cost of freight as a separate line.',
  'freight-bill-b': 'Delivery is charged in addition to the prices in Schedule A and appears as a separate line on the invoice.',
  'freight-bill-x': "Carriage is for Buyer's account, and Supplier invoices it at cost alongside the goods."
}

const TITLES = ['Master Supply Agreement', 'Supply and Pricing Agreement', 'Purchase Agreement']
const STATES = ['Ohio', 'Colorado', 'Maine', 'Oregon', 'Georgia', 'Minnesota']

function termClauses(c: ContractSpec, w: Wording): { effective: string; expiry: string } {
  const from = w.date(c.effectiveDate)
  const to = w.date(c.expiryDate)
  if (c.style.variant === 0) return { effective: `This Agreement takes effect on ${from} (the "Effective Date").`, expiry: `Unless extended by a written amendment signed by both parties, this Agreement expires on ${to}.` }
  if (c.style.variant === 1) return { effective: `The Effective Date of this Agreement is ${from}.`, expiry: `This Agreement remains in force through ${to} and then ends, unless the parties extend it by written amendment.` }
  return { effective: `This Agreement commences on ${from} (the "Effective Date").`, expiry: `The term of this Agreement runs from the Effective Date through ${to}.` }
}

function renderMain(c: ContractSpec, supplier: Supplier, terms: RawTerm[], refs: Map<string, string>): { text: string; fact: DocFact } {
  const w = wording(c)
  const title = TITLES[c.style.variant] as string
  const term = termClauses(c, w)
  const lines: string[] = [HEAD, '', title.toUpperCase(), `Document ID: ${c.id}`, '']
  lines.push(`This ${title} (the "Agreement") is dated ${w.date(c.signedDate)} and is made between ${BUYER_NAME} ("Buyer"), a synthetic company, and ${supplier.name} of ${supplier.location} ("Supplier").`, '')

  lines.push('1. Term', `1.1 ${term.effective}`, `1.2 ${term.expiry}`, '1.3 Any extension of this Agreement must be made by a written amendment signed by both parties.')
  if (c.style.date === 'us') lines.push('1.4 Dates written in figures in this Agreement are in month/day/year order.')
  lines.push('')

  lines.push('2. Scope', '2.1 Supplier shall supply the items listed in Schedule A as Buyer orders them.', '2.2 This Agreement sets prices for the items listed in Schedule A and for no other item.', '')

  lines.push(
    '3. Orders and invoices',
    '3.1 Buyer places orders by purchase order. Each line of an invoice bills one order.',
    `3.2 Supplier may decline an order with a total value below ${w.money(pickFrom(c.id, 1, [100, 150, 250, 500]))}.`,
    `3.3 Supplier shall invoice after delivery, and Buyer shall pay undisputed amounts within ${pickFrom(c.id, 2, [30, 45, 60])} days of the invoice date.`,
    `3.4 Overdue amounts bear interest at ${w.pct(pickFrom(c.id, 3, [1, 1.5, 2]))} per month.`,
    ''
  )

  lines.push(
    '4. Prices',
    '4.1 The prices in Schedule A are in US dollars, exclude tax, and hold for the term except as Schedule A itself provides.',
    '4.2 Where Schedule A states prices by quantity, the quantity on a single order decides the price, and that price applies to every unit on the order.',
    '4.3 Where Schedule A allows an annual increase, the price may step up on each anniversary of the Effective Date, whether or not Supplier billed the earlier step. Each step is measured against the highest price this clause allowed for the year before and is rounded to the nearest cent. No step may be billed before its anniversary.',
    '4.4 Where Schedule A states a discount, the net unit price is the list price less the discount, rounded to the nearest cent.',
    '4.5 Where Schedule A prices an item by the case, a quantity invoiced in single units is priced at the case price divided by the number of units in the case.'
  )
  if (c.gap?.kind === 'contradictory') {
    const item = c.items.find((i) => i.itemId === c.gap?.itemId) as ItemSpec
    const quote = `${item.itemId} (${item.name}) is supplied at ${w.money(c.gap.secondPrice as number)} per each.`
    lines.push(`4.6 Agreed price. ${quote}`)
    terms.push(termFor(c.id, '4.6', item, quote, 'second-price', { price: c.gap.secondPrice }))
  }
  lines.push('')

  const freightQuote = FREIGHT_TEXT[c.freightFamily] as string
  lines.push('5. Delivery and freight', `5.1 ${freightQuote}`, '5.2 Risk in the goods passes to Buyer on delivery.', '')
  terms.push({ docId: c.id, clauseRef: '5.1', itemId: FREIGHT_ITEM, kind: 'freight', uom: 'each', caseSize: null, values: { freightIncluded: c.freight === 'included' }, quote: freightQuote, family: c.freightFamily })

  lines.push(
    '6. Returns',
    `6.1 Buyer may return unopened goods within ${pickFrom(c.id, 4, [14, 30, 45])} days of delivery. A restocking charge of ${w.pct(pickFrom(c.id, 5, [5, 10, 15]))} of the returned value applies.`,
    '',
    '7. Termination',
    `7.1 Either party may end this Agreement for a material breach that is not cured within ${pickFrom(c.id, 6, [15, 30])} days of written notice.`,
    '',
    '8. Confidentiality',
    '8.1 Each party shall keep the prices and terms of this Agreement confidential and shall use them only to perform it.',
    '',
    '9. Liability',
    '9.1 Neither party is liable for indirect or consequential loss. Each party\'s total liability is limited to the amounts paid under this Agreement in the 12 months before the claim.',
    '',
    '10. Governing law',
    `10.1 This Agreement is governed by the laws of the State of ${pickFrom(c.id, 7, STATES)}.`,
    '',
    '11. Entire agreement and amendments',
    '11.1 This Agreement and its Schedule are the entire agreement between the parties on its subject.',
    '11.2 This Agreement may be changed only by a written amendment signed by both parties. From its effective date an amendment prevails over the earlier text it changes.',
    ''
  )

  lines.push('SCHEDULE A: PRICE SCHEDULE', 'All prices are in US dollars and exclude tax.', '')
  // Table rows first, as one block under a header, then the entries written as prose.
  const ordered = [...c.items.filter((i) => i.family.endsWith('-table')), ...c.items.filter((i) => !i.family.endsWith('-table'))]
  const tableCount = c.items.filter((i) => i.family.endsWith('-table')).length
  if (tableCount > 0) lines.push('Ref | Item | Description | Unit | Pricing')
  ordered.forEach((item, index) => {
    const ref = `A.${index + 1}`
    const entry = scheduleEntry(ref, item, w)
    if (index === tableCount && tableCount > 0) lines.push('')
    lines.push(entry.line)
    refs.set(item.itemId, ref)
    terms.push(termFor(c.id, ref, item, entry.quote, item.family))
  })
  lines.push('')

  const fact: DocFact = { docId: c.id, role: 'contract', effectiveDate: c.effectiveDate, effectiveDateQuote: term.effective, expiryDate: c.expiryDate, expiryDateQuote: term.expiry }
  return { text: lines.join('\n'), fact }
}

/** The sentence that makes the change, in the amendment's phrasing family. */
function changeClause(c: ContractSpec, a: AmendmentSpec, refs: Map<string, string>, w: Wording): string {
  const style = a.family.slice(a.family.lastIndexOf('-') + 1)
  if (a.change.type === 'extend') {
    const to = w.date(a.change.newExpiry)
    if (style === 'a') return `The expiry date stated in clause 1.2 of the Agreement is changed to ${to}.`
    if (style === 'b') return `The term of the Agreement is extended, and the Agreement now expires on ${to}.`
    return `The Agreement, which would otherwise have come to an end on ${w.date(a.change.previousExpiry)}, will instead remain in force through ${to}.`
  }
  const change = a.change
  const item = c.items.find((i) => i.itemId === change.itemId) as ItemSpec
  const who = `${item.itemId} (${item.name})`
  const ref = refs.get(item.itemId) as string
  if (item.kind === 'fixed') {
    const price = w.money(change.newPrice as number)
    if (style === 'a') return `With effect from the effective date of this Amendment, the net unit price for ${who} is changed to ${price} per ${unitShort(item)}.`
    if (style === 'b') return `Schedule A entry ${ref} of the Agreement is deleted and replaced with the following: ${who}, net unit price ${price} per ${unitShort(item)}.`
    return `The parties have agreed a revised rate for ${who}. From the date this Amendment takes effect, Buyer pays ${price} for each ${unitHeld(item)} of that item, and the earlier rate no longer applies.`
  }
  const list = w.money(item.listPrice as number)
  const off = w.pct(change.newDiscountPct as number)
  if (style === 'a') return `With effect from the effective date of this Amendment, the discount for ${who} is changed to ${off} off its list price of ${list} per ${unitShort(item)}.`
  if (style === 'b') return `Schedule A entry ${ref} of the Agreement is deleted and replaced with the following: ${who}, list price ${list} per ${unitShort(item)}, discount ${off}.`
  return `The parties have agreed a revised reduction for ${who}. From the date this Amendment takes effect, Buyer is entitled to ${off} off the published list price of ${list} for each ${unitHeld(item)}, and the earlier reduction no longer applies.`
}

function renderAmendment(c: ContractSpec, a: AmendmentSpec, supplier: Supplier, refs: Map<string, string>, terms: RawTerm[]): { text: string; fact: DocFact } {
  const w = wording(c)
  const title = TITLES[c.style.variant] as string
  const effective = [`This Amendment takes effect on ${w.date(a.effectiveDate)}.`, `The changes in this Amendment apply from ${w.date(a.effectiveDate)}.`, `This Amendment is effective as of ${w.date(a.effectiveDate)}.`][c.style.variant] as string
  const change = changeClause(c, a, refs, w)
  const lines = [
    HEAD,
    '',
    `AMENDMENT NO. ${a.number} TO ${title.toUpperCase()}`,
    `Document ID: ${a.id}`,
    '',
    `This Amendment No. ${a.number} is signed on ${w.date(a.signedDate)} by ${BUYER_NAME} ("Buyer") and ${supplier.name} ("Supplier"). It amends the agreement between them with Document ID ${c.id} (the "Agreement").`,
    '',
    '1. Effective date',
    `1.1 ${effective}`
  ]
  if (c.style.date === 'us') lines.push('1.2 Dates written in figures in this Amendment are in month/day/year order.')
  lines.push('', '2. Change', `2.1 ${change}`, '', '3. Everything else', '3.1 Except as changed by this Amendment, the Agreement continues in force as written.', '')

  if (a.change.type === 'reprice') {
    const reprice = a.change
    const item = c.items.find((i) => i.itemId === reprice.itemId) as ItemSpec
    terms.push(termFor(a.id, '2.1', item, change, a.family, { price: reprice.newPrice, discountPct: reprice.newDiscountPct }))
  }
  const extends_ = a.change.type === 'extend'
  const fact: DocFact = { docId: a.id, role: 'amendment', effectiveDate: a.effectiveDate, effectiveDateQuote: effective, expiryDate: a.change.type === 'extend' ? a.change.newExpiry : null, expiryDateQuote: extends_ ? change : null }
  return { text: lines.join('\n'), fact }
}

/** The contract, its amendments, and the true reading of all of them. */
export function renderContract(c: ContractSpec, supplier: Supplier): Rendered {
  const terms: RawTerm[] = []
  const refs = new Map<string, string>()
  const main = renderMain(c, supplier, terms, refs)
  const documents: ContractDocument[] = [{ id: c.id, role: 'contract', text: main.text }]
  const facts: DocFact[] = [main.fact]
  for (const a of c.amendments) {
    const amendment = renderAmendment(c, a, supplier, refs, terms)
    documents.push({ id: a.id, role: 'amendment', text: amendment.text })
    facts.push(amendment.fact)
  }
  return { documents, extraction: { contractId: c.id, documents: facts, terms } }
}
