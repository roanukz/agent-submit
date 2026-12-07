/**
 * THIS IS A GENERATOR, NOT DATA.
 *
 * Builds a synthetic world from a seed: suppliers, items, contracts with their
 * price terms and amendments, invoices, and the truth about every invoice
 * line. The truth comes from the planting code in this file alone. It knows
 * the price a line should carry because it set that price, and it never asks
 * the reconcile engine, the graph or the evidence validator anything. A test
 * holds that boundary.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  AS_OF,
  FREIGHT_ITEM,
  addDays,
  addYears,
  anniversariesPassed,
  dayNumber,
  isoFromDay,
  round2,
  type DecoyType,
  type GapKind,
  type Invoice,
  type Item,
  type OverchargeType,
  type PriceKind,
  type Supplier,
  type Tier,
  type TruthLine,
  type Uom
} from './terms.js'

export type SetName = 'dev' | 'test' | 'scale-m' | 'scale-l'

export interface SetConfig {
  set: SetName
  seed: number
  contracts: number
  /** One entry per contract that carries a planted gap. */
  gaps: GapKind[]
  /** Contracts forced to expire within 90 days after the as-of date. */
  expiringSoon: number
  prefix: 'D' | 'T' | 'M' | 'L'
  /**
   * The scale sets of experiment 2 fix the size of every contract: this many
   * priced items and this many invoice lines. Dev and test leave it unset and
   * draw 3 to 8 items and 15 to 30 lines.
   */
  scale?: { items: number; lines: number }
}

export const SETS: Record<SetName, SetConfig> = {
  dev: { set: 'dev', seed: 1, contracts: 16, gaps: ['never_priced', 'contradictory', 'expired'], expiringSoon: 2, prefix: 'D' },
  test: {
    set: 'test',
    seed: 2,
    contracts: 40,
    gaps: ['never_priced', 'never_priced', 'never_priced', 'contradictory', 'contradictory', 'contradictory', 'expired', 'expired'],
    expiringSoon: 5,
    prefix: 'T'
  },
  'scale-m': { set: 'scale-m', seed: 3, contracts: 12, gaps: ['never_priced', 'contradictory', 'expired'], expiringSoon: 2, prefix: 'M', scale: { items: 30, lines: 200 } },
  'scale-l': { set: 'scale-l', seed: 4, contracts: 12, gaps: ['never_priced', 'contradictory', 'expired'], expiringSoon: 2, prefix: 'L', scale: { items: 100, lines: 1000 } }
}

/** The leading digit of generated supplier ids and the first item number, per set, so no id repeats across sets. */
const ID_BASE: Record<SetName, { supplier: number; item: number }> = { dev: { supplier: 1, item: 1001 }, test: { supplier: 2, item: 2001 }, 'scale-m': { supplier: 3, item: 3001 }, 'scale-l': { supplier: 4, item: 5001 } }

/** Share of test-set clauses written in a family the dev set never shows. */
export const HELD_OUT_SHARE = 0.25

/** A family whose name ends in -x appears in the test set only. */
export function isHeldOut(family: string | null | undefined): boolean {
  return typeof family === 'string' && family.endsWith('-x')
}

export type DateStyle = 'long' | 'dmy' | 'iso' | 'us'
export type MoneyStyle = 'symbol' | 'code' | 'prefixed'
export type PercentStyle = 'sign' | 'word'

export interface ItemSpec {
  itemId: string
  name: string
  kind: PriceKind
  family: string
  uom: Uom
  /** Units in a case. 1 when the unit of measure is each. */
  caseSize: number
  /** fixed and capped: the price in the contract unit of measure. */
  price?: number
  /** discount: the list price in the contract unit of measure. */
  listPrice?: number
  discountPct?: number
  tiers?: Tier[]
  capPct?: number
}

export type AmendmentChange =
  | { type: 'reprice'; itemId: string; direction: 'raise' | 'lower'; newPrice?: number; newDiscountPct?: number }
  | { type: 'extend'; newExpiry: string; previousExpiry: string }

export interface AmendmentSpec {
  id: string
  number: number
  signedDate: string
  effectiveDate: string
  change: AmendmentChange
  family: string
}

export interface GapSpec {
  kind: GapKind
  /** never_priced: the invoiced item the contract does not list. contradictory: the item priced twice. */
  itemId?: string
  /** contradictory: the second price, stated outside the schedule. */
  secondPrice?: number
}

export interface ContractSpec {
  id: string
  supplierId: string
  signedDate: string
  effectiveDate: string
  /** The expiry the contract itself states. */
  expiryDate: string
  /** The expiry after every extension. */
  finalExpiry: string
  freight: 'included' | 'billable'
  freightFamily: string
  items: ItemSpec[]
  amendments: AmendmentSpec[]
  gap: GapSpec | null
  style: { date: DateStyle; money: MoneyStyle; percent: PercentStyle; variant: number }
}

export interface World {
  synthetic: true
  note: string
  set: SetName
  seed: number
  asOf: string
  suppliers: Supplier[]
  items: Item[]
  contracts: ContractSpec[]
}

export interface GeneratedSet {
  world: World
  invoices: Invoice[]
  truth: TruthLine[]
}

/** mulberry32, the same small seeded PRNG the root escalation script uses. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The few draws the generator needs, all from one stream. */
export class Rng {
  private readonly next: () => number
  constructor(seed: number) {
    this.next = mulberry32(seed)
  }
  float(): number {
    return this.next()
  }
  /** An integer from lo to hi inclusive. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1))
  }
  range(lo: number, hi: number): number {
    return lo + this.next() * (hi - lo)
  }
  chance(p: number): boolean {
    return this.next() < p
  }
  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)] as T
  }
  shuffle<T>(list: readonly T[]): T[] {
    const out = [...list]
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1))
      const a = out[i] as T
      out[i] = out[j] as T
      out[j] = a
    }
    return out
  }
}

interface Category {
  key: string
  suffix: string
  bases: string[]
  variants: string[]
  low: number
  high: number
}

const CATEGORIES: Category[] = [
  { key: 'fasteners', suffix: 'Fasteners', bases: ['Hex bolt', 'Carriage bolt', 'Lock washer', 'Flat washer', 'Wood screw', 'Machine screw', 'Flange nut', 'Wing nut', 'Threaded rod', 'Cotter pin', 'Eye bolt', 'Anchor sleeve'], variants: ['M6 zinc', 'M8 zinc', 'M10 stainless', 'M12 stainless', 'M8 black oxide', 'M10 galvanized', 'M6 stainless', 'M16 zinc'], low: 0.6, high: 9 },
  { key: 'office', suffix: 'Office Supply', bases: ['Copy paper ream', 'Legal pad', 'Gel pen', 'Binder clip box', 'Sticky note pad', 'File folder pack', 'Desk stapler', 'Toner cartridge', 'Whiteboard marker', 'Packing tape roll', 'Hanging folder box', 'Label sheet pack'], variants: ['letter', 'legal', 'blue', 'black', 'red', 'medium', 'large', 'recycled'], low: 1.5, high: 95 },
  { key: 'computing', suffix: 'Computing', bases: ['USB-C cable', 'HDMI cable', 'Laptop dock', 'Wireless mouse', 'Compact keyboard', 'Monitor arm', 'Webcam', 'Headset', 'Power adapter', 'Network switch', 'Patch cable', 'Privacy screen'], variants: ['standard', 'slim', 'black', 'silver', 'travel', 'pro', 'office', 'compact'], low: 6, high: 420 },
  { key: 'furniture', suffix: 'Furniture', bases: ['Task chair', 'Guest chair', 'Desk frame', 'Desk top', 'Filing pedestal', 'Bookcase', 'Monitor riser', 'Caster set', 'Chair mat', 'Coat rack', 'Storage cabinet', 'Footrest'], variants: ['gray', 'black', 'walnut', 'oak', 'white', 'mesh', 'tall', 'low'], low: 18, high: 640 },
  { key: 'lab', suffix: 'Lab Supply', bases: ['Nitrile gloves box', 'Pipette tips rack', 'Sample vial pack', 'Glass beaker', 'Lab coat', 'Safety goggles', 'Wash bottle', 'Weigh boat pack', 'Filter paper box', 'Culture dish sleeve', 'Tube rack', 'Sharps container'], variants: ['small', 'medium', 'large', 'sterile', 'clear', 'amber', 'blue', 'standard'], low: 2, high: 140 },
  { key: 'packaging', suffix: 'Packaging', bases: ['Shipping carton', 'Bubble mailer', 'Stretch wrap roll', 'Packing peanuts bag', 'Corner protector', 'Pallet strap coil', 'Kraft paper roll', 'Poly bag pack', 'Carton tape roll', 'Shipping label roll', 'Foam sheet pack', 'Void fill roll'], variants: ['small', 'medium', 'large', 'heavy duty', 'light duty', 'white', 'kraft', 'clear'], low: 0.8, high: 70 },
  { key: 'janitorial', suffix: 'Janitorial Supply', bases: ['Trash liner roll', 'Paper towel roll', 'Hand soap refill', 'Floor cleaner jug', 'Mop head', 'Microfiber cloth pack', 'Disinfectant wipes tub', 'Glass cleaner bottle', 'Toilet tissue roll', 'Dust pan set', 'Scrub pad pack', 'Air freshener can'], variants: ['lemon', 'unscented', 'heavy duty', 'large', 'medium', 'blue', 'green', 'standard'], low: 1.2, high: 60 },
  { key: 'electrical', suffix: 'Electrical', bases: ['Wire nut bag', 'Conduit strap', 'Junction box', 'Circuit breaker', 'Cable tie bag', 'Outlet cover', 'LED tube', 'Extension cord', 'Power strip', 'Fuse pack', 'Terminal block', 'Heat shrink kit'], variants: ['white', 'black', 'gray', 'indoor', 'outdoor', 'short', 'long', 'standard'], low: 0.9, high: 85 }
]

/** First words for generated supplier names. Invented, and meant to read that way. */
const NAME_WORDS = [
  'Thistledown', 'Quarrystone', 'Mossgate', 'Fernhollow', 'Copperwick', 'Larkspur Row', 'Tamarack Bend', 'Windlass Yard', 'Saltgrass', 'Emberfield',
  'Juniper Ledge', 'Cinderbrook', 'Wrenfield', 'Stonecrop', 'Birchline', 'Foxglove Yard', 'Driftmark', 'Hollowpine', 'Marrowick', 'Pennywhistle',
  'Oxbow Reach', 'Candlewood', 'Nettlebank', 'Starling Quay', 'Loomfield', 'Quillhaven', 'Ashlar Point', 'Tidewrack', 'Summerlode', 'Greenlock',
  'Ironbarrow', 'Cloudberry', 'Sedgewater', 'Kettlebrook', 'Lanternfish', 'Orchard Sluice', 'Riverjack', 'Snowmelt', 'Tallowmere', 'Umberline',
  'Vetchling', 'Wickerlea', 'Yarrowgate', 'Zephyr Tannery', 'Bramblecote', 'Dovetail Run', 'Gullwing', 'Heronsfoot'
]

const LOCATIONS = ['Tacoma, WA', 'Portland, ME', 'Boulder, CO', 'Grand Rapids, MI', 'Durham, NC', 'Reno, NV', 'Mobile, AL', 'Tulsa, OK', 'Dayton, OH', 'Spokane, WA', 'Savannah, GA', 'Duluth, MN', 'Fresno, CA', 'Lubbock, TX', 'Erie, PA', 'Boise, ID']

const TYPE_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M']
const DATE_STYLES: DateStyle[] = ['long', 'dmy', 'iso', 'us']
const MONEY_STYLES: MoneyStyle[] = ['symbol', 'code', 'prefixed']
const PERCENT_STYLES: PercentStyle[] = ['sign', 'word']
const CASE_SIZES = [6, 10, 12]
/** Only cheap items are sold by the case, so one mistaken line does not swamp the dollar totals. */
const CASE_PRICE_LIMIT = 6
const DISCOUNTS = [5, 7.5, 8, 10, 12, 12.5, 15, 18, 20, 22.5, 25]
const CAPS = [2, 2.5, 3, 3.5, 4, 5]
const PRICE_KINDS: PriceKind[] = ['fixed', 'discount', 'tiered', 'capped']

/** The five approved suppliers from the root data file, reused before any name is generated. */
function approvedSuppliers(): Supplier[] {
  const root = fileURLToPath(new URL('../../../data/', import.meta.url))
  const all = (JSON.parse(readFileSync(`${root}suppliers.json`, 'utf8')) as { suppliers: (Supplier & { notes: string })[] }).suppliers
  const approved = (JSON.parse(readFileSync(`${root}policy.json`, 'utf8')) as { approvedSuppliers: string[] }).approvedSuppliers
  return all.filter((s) => approved.includes(s.id)).map((s) => ({ id: s.id, name: s.name, location: s.location }))
}

/** Which category a reused supplier sells, read off its name. */
function categoryFor(name: string): Category {
  const hit = CATEGORIES.find((c) => name.endsWith(c.suffix) || (c.key === 'lab' && name.includes('Lab')))
  return hit ?? (CATEGORIES[0] as Category)
}

function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  const first = new Date(Date.UTC(y, m - 1 + months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10)
}

/** A price that looks like a price: two decimals, and never below the floor. */
function nicePrice(x: number, floor = 0.6): number {
  return Math.max(floor, round2(x))
}

function familyFor(kind: string, set: SetName, rng: Rng): string {
  if (set !== 'dev' && rng.chance(HELD_OUT_SHARE)) return `${kind}-x`
  return rng.chance(0.5) ? `${kind}-table` : `${kind}-a`
}

/** Clause families outside the schedule have two seen wordings, a and b, and one held out. */
function clauseFamily(stem: string, set: SetName, rng: Rng): string {
  if (set !== 'dev' && rng.chance(HELD_OUT_SHARE)) return `${stem}-x`
  return rng.chance(0.5) ? `${stem}-a` : `${stem}-b`
}

// ---------------------------------------------------------------------------
// The contract price, as the planting code computes it. This is the only
// pricing logic the truth depends on. It follows the pricing clause every
// generated contract carries, and it shares no code with the reconcile engine.
// ---------------------------------------------------------------------------

interface Version {
  price?: number
  discountPct?: number
  family: string
  amendment: AmendmentSpec | null
}

/** The base term or the latest repricing amendment in effect for the item on the date. */
export function versionAt(c: ContractSpec, item: ItemSpec, date: string): Version {
  let v: Version = { price: item.price, discountPct: item.discountPct, family: item.family, amendment: null }
  for (const a of c.amendments) {
    if (a.change.type !== 'reprice' || a.change.itemId !== item.itemId || a.effectiveDate > date) continue
    v = { price: a.change.newPrice ?? v.price, discountPct: a.change.newDiscountPct ?? v.discountPct, family: a.family, amendment: a }
  }
  return v
}

/** The most a capped price may be in the contract year the date falls in. */
export function cappedCeiling(base: number, capPct: number, years: number): number {
  let p = base
  for (let i = 0; i < years; i++) p = round2(p * (1 + capPct / 100))
  return p
}

/** The contract unit price in the item's own unit of measure. */
export function contractUnitPrice(c: ContractSpec, item: ItemSpec, date: string, quantity: number): number {
  const v = versionAt(c, item, date)
  switch (item.kind) {
    case 'fixed':
      return v.price as number
    case 'discount':
      return round2((item.listPrice as number) * (1 - (v.discountPct as number) / 100))
    case 'tiered': {
      let price = (item.tiers as Tier[])[0]!.price
      for (const tier of item.tiers as Tier[]) if (quantity >= tier.minQty) price = tier.price
      return price
    }
    case 'capped':
      return cappedCeiling(item.price as number, item.capPct as number, anniversariesPassed(c.effectiveDate, date))
  }
}

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

interface Build {
  cfg: SetConfig
  rng: Rng
  items: Item[]
  usedNames: Set<string>
  nextItem: number
  overCount: Record<OverchargeType, number>
  decoyCount: Record<DecoyType, number>
  raiseCount: number
  lowerCount: number
}

function newItem(b: Build, category: Category, priceLimit = Infinity): Item {
  for (;;) {
    // A scale set needs more distinct names than two word lists give, so its items carry a type letter as well.
    const stem = `${b.rng.pick(category.bases)}, ${b.rng.pick(category.variants)}`
    const name = b.cfg.scale ? `${stem}, type ${b.rng.pick(TYPE_LETTERS)}` : stem
    if (b.usedNames.has(name)) continue
    b.usedNames.add(name)
    const list = nicePrice(Math.exp(b.rng.range(Math.log(category.low), Math.log(Math.min(category.high, priceLimit)))))
    const item: Item = { id: `ITM-${String(b.nextItem++).padStart(4, '0')}`, name, category: category.key, listPrice: list }
    b.items.push(item)
    return item
  }
}

function tiersFor(list: number, rng: Rng): Tier[] {
  const breaks = list > 60 ? [1, 10, 50] : list > 12 ? rng.pick([[1, 25, 100], [1, 50, 200]]) : rng.pick([[1, 100, 500], [1, 250, 1000], [1, 50, 200]])
  const first = nicePrice(list * (1 - rng.range(0.04, 0.1)), 0.9)
  const second = Math.min(round2(first - 0.03), round2(first * (1 - rng.range(0.04, 0.08))))
  const third = Math.min(round2(second - 0.03), round2(second * (1 - rng.range(0.04, 0.08))))
  return [
    { minQty: breaks[0] as number, price: first },
    { minQty: breaks[1] as number, price: second },
    { minQty: breaks[2] as number, price: third }
  ]
}

function itemSpec(b: Build, item: Item, kind: PriceKind, wantCase: boolean): ItemSpec {
  const { rng, cfg } = b
  const family = familyFor(kind, cfg.set, rng)
  const canCase = wantCase && (kind === 'fixed' || kind === 'discount') && item.listPrice <= CASE_PRICE_LIMIT
  const caseSize = canCase ? rng.pick(CASE_SIZES) : 1
  const spec: ItemSpec = { itemId: item.id, name: item.name, kind, family, uom: canCase ? 'case' : 'each', caseSize }
  const depth = rng.range(0.06, 0.28)
  if (kind === 'fixed') spec.price = nicePrice(item.listPrice * caseSize * (1 - depth))
  if (kind === 'discount') {
    spec.listPrice = round2(item.listPrice * caseSize)
    spec.discountPct = rng.pick(DISCOUNTS)
  }
  if (kind === 'tiered') spec.tiers = tiersFor(item.listPrice, rng)
  if (kind === 'capped') {
    spec.price = nicePrice(item.listPrice * (1 - depth), 1.2)
    spec.capPct = rng.pick(CAPS)
  }
  return spec
}

type Profile = 'free' | 'soon' | 'expired'

function contractDates(profile: Profile, rng: Rng): { effectiveDate: string; expiryDate: string } {
  const asOf = dayNumber(AS_OF)
  if (profile === 'free') {
    const effectiveDate = isoFromDay(asOf - rng.int(200, 800))
    return { effectiveDate, expiryDate: addDays(addMonths(effectiveDate, rng.pick([12, 18, 24, 36])), -1) }
  }
  const expiryDate = profile === 'soon' ? isoFromDay(asOf + rng.int(5, 85)) : isoFromDay(asOf - rng.int(100, 330))
  const months = profile === 'soon' ? rng.pick([12, 18, 24]) : rng.pick([12, 18])
  return { effectiveDate: addMonths(addDays(expiryDate, 1), -months), expiryDate }
}

/** The last day an invoice can be dated under the contract: its final expiry, or the day before the as-of date. */
function lastInvoiceDay(c: Pick<ContractSpec, 'finalExpiry'>): number {
  return Math.min(dayNumber(c.finalExpiry), dayNumber(AS_OF) - 1)
}

function buildAmendments(b: Build, c: ContractSpec, protectedItem: string | null, profile: Profile): void {
  const { rng, cfg } = b
  const drafts: Omit<AmendmentSpec, 'id' | 'number'>[] = []
  // Dev and test contracts carry 0 to 2 amendments. A scale contract carries about one for every ten priced items.
  let budget = cfg.scale ? Math.round(cfg.scale.items / 10) : rng.pick([0, 0, 1, 1, 1, 2, 2])

  // An extension, for a contract that would otherwise have run out before the as-of date.
  const ranOut = dayNumber(c.expiryDate) < dayNumber(AS_OF) - 30
  if (profile === 'free' && ranOut && rng.chance(0.6)) {
    const effectiveDate = addDays(c.expiryDate, -rng.int(20, 120))
    const newExpiry = addDays(addMonths(addDays(c.expiryDate, 1), 12), -1)
    drafts.push({ signedDate: addDays(effectiveDate, -rng.int(0, 21)), effectiveDate, change: { type: 'extend', newExpiry, previousExpiry: c.expiryDate }, family: clauseFamily('extend', cfg.set, rng) })
    c.finalExpiry = newExpiry
    budget = Math.max(0, budget - 1)
  }

  const lo = dayNumber(c.effectiveDate) + 60
  const hi = lastInvoiceDay(c) - 45
  const targets = c.items.filter((i) => (i.kind === 'fixed' || i.kind === 'discount') && i.itemId !== protectedItem)
  let previous: { item: ItemSpec; day: number } | null = null
  for (let n = 0; n < budget; n++) {
    if (targets.length === 0 || hi - lo < 30) break
    const again: boolean = previous !== null && rng.chance(0.35) && hi - previous.day > 90
    const item: ItemSpec = again ? previous!.item : rng.pick(targets)
    const day: number = again ? rng.int(previous!.day + 60, hi) : rng.int(lo, hi)
    if (drafts.some((d) => Math.abs(dayNumber(d.effectiveDate) - day) < 10)) continue
    const effectiveDate = isoFromDay(day)
    const before = versionAt({ ...c, amendments: withIds(c.id, drafts) }, item, effectiveDate)
    const direction: 'raise' | 'lower' = b.raiseCount < b.lowerCount ? 'raise' : b.lowerCount < b.raiseCount ? 'lower' : rng.pick(['raise', 'lower'])
    const change: AmendmentChange = { type: 'reprice', itemId: item.itemId, direction }
    if (item.kind === 'fixed') {
      const factor = direction === 'raise' ? 1 + rng.range(0.03, 0.09) : 1 - rng.range(0.04, 0.12)
      change.newPrice = nicePrice((before.price as number) * factor)
      if (Math.abs(change.newPrice - (before.price as number)) < 0.03) continue
    } else {
      const step = rng.pick([2, 2.5, 3, 4, 5])
      const next = direction === 'raise' ? (before.discountPct as number) - step : (before.discountPct as number) + step
      if (next < 1 || next > 45) continue
      change.newDiscountPct = next
    }
    if (direction === 'raise') b.raiseCount++
    else b.lowerCount++
    drafts.push({ signedDate: addDays(effectiveDate, -rng.int(0, 21)), effectiveDate, change, family: clauseFamily(item.kind === 'fixed' ? 'reprice' : 'rediscount', cfg.set, rng) })
    previous = { item, day }
  }
  c.amendments = withIds(c.id, drafts)
}

/** Amendments are numbered in the order they take effect. */
function withIds(contractId: string, drafts: Omit<AmendmentSpec, 'id' | 'number'>[]): AmendmentSpec[] {
  return [...drafts]
    .sort((x, y) => x.effectiveDate.localeCompare(y.effectiveDate))
    .map((d, i) => ({ ...d, id: `${contractId}-A${i + 1}`, number: i + 1 }))
}

function buildContract(b: Build, index: number, supplier: Supplier, category: Category, profile: Profile, gapKind: GapKind | null): ContractSpec {
  const { rng, cfg } = b
  const id = `CT-${cfg.prefix}-${String(index + 1).padStart(3, '0')}`
  const { effectiveDate, expiryDate } = contractDates(profile, rng)
  const count = cfg.scale ? cfg.scale.items : gapKind === 'contradictory' ? rng.int(4, 8) : rng.int(3, 8)
  const kinds = rng.shuffle(PRICE_KINDS)
  // Every third contract is made to carry a case-priced item where its prices allow one.
  const forceCase = index % 3 === 0
  const items: ItemSpec[] = []
  for (let k = 0; k < count; k++) {
    const kind = kinds[k % kinds.length] as PriceKind
    const hasCase = items.some((i) => i.uom === 'case')
    const wantCase = (kind === 'fixed' || kind === 'discount') && category.low < CASE_PRICE_LIMIT - 1 && ((forceCase && !hasCase) || rng.chance(0.12))
    const item = newItem(b, category, wantCase ? CASE_PRICE_LIMIT : Infinity)
    items.push(itemSpec(b, item, kind, wantCase))
  }
  const freight = rng.chance(0.5) ? 'included' : 'billable'
  const c: ContractSpec = {
    id,
    supplierId: supplier.id,
    signedDate: addDays(effectiveDate, -rng.int(3, 30)),
    effectiveDate,
    expiryDate,
    finalExpiry: expiryDate,
    freight,
    freightFamily: clauseFamily(freight === 'included' ? 'freight-in' : 'freight-bill', cfg.set, rng),
    items,
    amendments: [],
    gap: null,
    // Formats rotate with the contract number, so even the small dev set shows every date and money format.
    style: { date: DATE_STYLES[index % 4] as DateStyle, money: MONEY_STYLES[(index + Math.floor(index / 4)) % 3] as MoneyStyle, percent: PERCENT_STYLES[Math.floor(index / 2) % 2] as PercentStyle, variant: (index + Math.floor(index / 3)) % 3 }
  }

  let protectedItem: string | null = null
  if (gapKind === 'contradictory') {
    const target = items.find((i) => i.kind === 'fixed') as ItemSpec
    // The item priced twice stays simple: per each, and never amended.
    if (target.uom === 'case') {
      target.price = nicePrice((target.price as number) / target.caseSize, 1.2)
      target.uom = 'each'
      target.caseSize = 1
    }
    const price = target.price as number
    const second = rng.chance(0.5) ? round2(price * (1 - rng.range(0.05, 0.1))) : round2(price * (1 + rng.range(0.05, 0.1)))
    c.gap = { kind: 'contradictory', itemId: target.itemId, secondPrice: Math.abs(second - price) < 0.05 ? round2(price + 0.07) : second }
    protectedItem = target.itemId
  }
  if (gapKind === 'never_priced') c.gap = { kind: 'never_priced', itemId: newItem(b, category).id }
  if (gapKind === 'expired') c.gap = { kind: 'expired' }
  if (gapKind !== 'expired') buildAmendments(b, c, protectedItem, profile)
  return c
}

// ---------------------------------------------------------------------------
// Invoices and the truth
// ---------------------------------------------------------------------------

type LineTruth = Omit<TruthLine, 'lineId' | 'contractId'>

interface DraftLine {
  itemId: string
  description: string
  quantity: number
  uom: Uom
  unitPrice: number
  truth: LineTruth
}

interface Slot {
  day: number
  lines: DraftLine[]
}

interface Planting {
  b: Build
  c: ContractSpec
  slots: Slot[]
  first: number
  last: number
  boundaries: number[]
}

/** Days an invoice date keeps clear of, so no line turns on whether a boundary day is inclusive. */
function boundaryDays(c: ContractSpec): number[] {
  const days = [dayNumber(c.effectiveDate), dayNumber(c.expiryDate), dayNumber(c.finalExpiry)]
  for (let n = 1; n <= 4; n++) days.push(dayNumber(addYears(c.effectiveDate, n)))
  for (const a of c.amendments) days.push(dayNumber(a.effectiveDate), dayNumber(a.signedDate))
  return days
}

function clearOfBoundaries(p: Planting, day: number): boolean {
  return p.boundaries.every((d) => Math.abs(d - day) > 2)
}

/** Put a line on an invoice dated inside the window, reusing an invoice where one fits. Null when no day works. */
function place(p: Planting, line: DraftLine, lo: number, hi: number): DraftLine | null {
  const from = Math.max(lo, p.first)
  const to = Math.min(hi, p.last)
  if (to < from) return null
  const { rng } = p.b
  const fits = p.slots.filter((s) => s.day >= from && s.day <= to && s.lines.length < 4 && !s.lines.some((l) => l.itemId === line.itemId))
  if (fits.length > 0 && rng.chance(0.8)) {
    rng.pick(fits).lines.push(line)
    return line
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    const day = rng.int(from, to)
    // Dev and test have one invoice a day at most. A scale contract has more invoices than its term has days.
    if (!clearOfBoundaries(p, day) || (!p.b.cfg.scale && p.slots.some((s) => s.day === day))) continue
    p.slots.push({ day, lines: [line] })
    return line
  }
  if (fits.length > 0) {
    rng.pick(fits).lines.push(line)
    return line
  }
  return null
}

function quantityFor(price: number, rng: Rng): number {
  if (price < 5) return rng.int(40, 1500)
  if (price < 50) return rng.int(5, 240)
  return rng.int(1, 36)
}

function baseTruth(label: TruthLine['label'], correct: number | null, family: string | null): LineTruth {
  return { label, dollars: 0, correctUnitPrice: correct, family, heldOutFamily: isHeldOut(family), undercharge: false }
}

function draft(p: Planting, item: ItemSpec, quantity: number, uom: Uom, unitPrice: number, truth: LineTruth): DraftLine {
  return { itemId: item.itemId, description: item.name, quantity, uom, unitPrice, truth }
}

function firstAnniversary(c: ContractSpec): number {
  return dayNumber(addYears(c.effectiveDate, 1))
}

/** The first raising amendment on an item, if it has one. Clean lines stay before it. */
function firstIncrease(c: ContractSpec, item: ItemSpec): AmendmentSpec | undefined {
  return c.amendments.find((a) => a.change.type === 'reprice' && a.change.itemId === item.itemId && a.change.direction === 'raise')
}

/** The day before the next repricing of the same item after this amendment, or the last invoice day. */
function reignEnd(p: Planting, a: AmendmentSpec): number {
  const later = p.c.amendments.find((x) => x.change.type === 'reprice' && a.change.type === 'reprice' && x.change.itemId === a.change.itemId && x.effectiveDate > a.effectiveDate)
  return later ? dayNumber(later.effectiveDate) - 3 : p.last
}

function tierQuantity(tiers: Tier[], index: number, rng: Rng): number {
  const lo = (tiers[index] as Tier).minQty
  const next = tiers[index + 1]
  const hi = next ? next.minQty - 5 : lo * 3
  return rng.int(lo, Math.max(lo, hi))
}

function pricedItems(p: Planting): ItemSpec[] {
  return p.c.items.filter((i) => i.itemId !== p.c.gap?.itemId)
}

/** A correctly billed line on an item where a correct bill does not look like a mistake. */
function cleanLine(p: Planting): DraftLine | null {
  const { rng } = p.b
  const item = rng.pick(pricedItems(p).filter((i) => i.uom === 'each'))
  let hi = p.last
  if (item.kind === 'capped') hi = Math.min(hi, firstAnniversary(p.c) - 3)
  const raise = firstIncrease(p.c, item)
  if (raise) hi = Math.min(hi, dayNumber(raise.effectiveDate) - 3)
  const anchor = item.kind === 'tiered' ? (item.tiers as Tier[])[0]!.price : contractUnitPrice(p.c, item, p.c.effectiveDate, 1)
  const quantity = item.kind === 'tiered' ? tierQuantity(item.tiers as Tier[], rng.int(0, 2), rng) : quantityFor(anchor, rng)
  const line = draft(p, item, quantity, 'each', 0, baseTruth('clean', null, null))
  if (!place(p, line, p.first, hi)) return null
  return priceCorrectly(p, item, line)
}

/** Set a placed line to the contract price for its date, and record that price and its family as the truth. */
function priceCorrectly(p: Planting, item: ItemSpec, line: DraftLine): DraftLine {
  const date = isoFromDay(dayOf(p, line))
  line.unitPrice = contractUnitPrice(p.c, item, date, line.quantity)
  line.truth.correctUnitPrice = line.unitPrice
  line.truth.family = versionAt(p.c, item, date).family
  line.truth.heldOutFamily = isHeldOut(line.truth.family)
  return line
}

function dayOf(p: Planting, line: DraftLine): number {
  return (p.slots.find((s) => s.lines.includes(line)) as Slot).day
}

function unplace(p: Planting, line: DraftLine): null {
  for (const s of p.slots) {
    const at = s.lines.indexOf(line)
    if (at >= 0) s.lines.splice(at, 1)
  }
  return null
}

/** Mark a correctly priced line as overcharged at the given unit price. Null if the gap is too small to be a finding. */
function overcharge(p: Planting, line: DraftLine, type: OverchargeType, charged: number, correct: number): DraftLine | null {
  if (round2(charged - correct) < 0.02) return unplace(p, line)
  line.unitPrice = charged
  line.truth.label = 'overcharge'
  line.truth.overchargeType = type
  line.truth.correctUnitPrice = correct
  line.truth.dollars = round2(line.quantity * (charged - correct))
  return line
}

const OVERCHARGE_MAKERS: Record<OverchargeType, (p: Planting) => DraftLine | null> = {
  price_above_contract(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => (i.kind === 'fixed' && i.uom === 'each') || i.kind === 'tiered')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const quantity = item.kind === 'tiered' ? tierQuantity(item.tiers as Tier[], rng.int(0, 2), rng) : quantityFor(item.price as number, rng)
    const line = draft(p, item, quantity, 'each', 0, baseTruth('clean', null, null))
    if (!place(p, line, p.first, p.last)) return null
    const correct = priceCorrectly(p, item, line).unitPrice
    const charged = round2(correct * (1 + rng.range(0.03, 0.15)))
    // The marked-up price must not land on another price the contract states, or it would read as a different mistake.
    const others = item.kind === 'tiered' ? (item.tiers as Tier[]).map((t) => t.price) : [item.price as number, ...p.c.amendments.map((a) => (a.change.type === 'reprice' && a.change.itemId === item.itemId ? (a.change.newPrice ?? -1) : -1))]
    if (others.some((o) => o !== correct && Math.abs(o - charged) < 0.015)) return unplace(p, line)
    return overcharge(p, line, 'price_above_contract', charged, correct)
  },
  tier_not_applied(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.kind === 'tiered')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const tiers = item.tiers as Tier[]
    const earned = rng.int(1, tiers.length - 1)
    const line = draft(p, item, tierQuantity(tiers, earned, rng), 'each', 0, baseTruth('clean', null, null))
    if (!place(p, line, p.first, p.last)) return null
    const correct = priceCorrectly(p, item, line).unitPrice
    return overcharge(p, line, 'tier_not_applied', (tiers[rng.int(0, earned - 1)] as Tier).price, correct)
  },
  increase_above_cap(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.kind === 'capped')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const line = draft(p, item, quantityFor(item.price as number, rng), 'each', 0, baseTruth('clean', null, null))
    if (!place(p, line, firstAnniversary(p.c) + 3, p.last)) return null
    const correct = priceCorrectly(p, item, line).unitPrice
    const years = anniversariesPassed(p.c.effectiveDate, isoFromDay(dayOf(p, line)))
    const lastYear = cappedCeiling(item.price as number, item.capPct as number, years - 1)
    return overcharge(p, line, 'increase_above_cap', round2(lastYear * (1 + ((item.capPct as number) + rng.range(1.5, 5)) / 100)), correct)
  },
  increase_before_anniversary(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.kind === 'capped')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const line = draft(p, item, quantityFor(item.price as number, rng), 'each', 0, baseTruth('clean', null, null))
    const anniversary = firstAnniversary(p.c)
    if (!place(p, line, anniversary - 150, anniversary - 3)) return null
    const correct = priceCorrectly(p, item, line).unitPrice
    return overcharge(p, line, 'increase_before_anniversary', cappedCeiling(item.price as number, item.capPct as number, 1), correct)
  },
  discount_not_applied(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.kind === 'discount')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const quantity = item.uom === 'case' ? rng.int(1, 30) : quantityFor(item.listPrice as number, rng)
    const line = draft(p, item, quantity, item.uom, 0, baseTruth('clean', null, null))
    if (!place(p, line, p.first, p.last)) return null
    const correct = priceCorrectly(p, item, line).unitPrice
    return overcharge(p, line, 'discount_not_applied', item.listPrice as number, correct)
  },
  freight_charged(p) {
    if (p.c.freight !== 'included') return null
    return freightLine(p, 'overcharge')
  },
  each_at_case_price(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.uom === 'case')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    // One case worth of units, billed as single units at the case price.
    const line = draft(p, item, item.caseSize, 'each', 0, baseTruth('clean', null, null))
    if (!place(p, line, p.first, p.last)) return null
    const date = isoFromDay(dayOf(p, line))
    const casePrice = contractUnitPrice(p.c, item, date, 1)
    line.truth.family = versionAt(p.c, item, date).family
    line.truth.heldOutFamily = isHeldOut(line.truth.family)
    // Billed in single units, a case-priced item is worth the case price divided by the units in the case.
    return overcharge(p, line, 'each_at_case_price', casePrice, casePrice / item.caseSize)
  },
  duplicate_line(p) {
    const { rng } = p.b
    const pool = p.slots.flatMap((s) => s.lines.filter((l) => l.truth.label === 'clean' && !l.truth.undercharge && l.itemId !== FREIGHT_ITEM && s.lines.filter((x) => x.itemId === l.itemId).length === 1).map((l) => ({ s, l })))
    if (pool.length === 0) return null
    // Copy one of the smaller lines, so a duplicate is not always the largest overcharge on the contract.
    pool.sort((x, y) => x.l.quantity * x.l.unitPrice - y.l.quantity * y.l.unitPrice)
    const { s, l } = rng.pick(pool.slice(0, Math.max(1, Math.ceil(pool.length / 3))))
    const copy: DraftLine = { ...l, truth: { ...baseTruth('overcharge', l.truth.correctUnitPrice, null), overchargeType: 'duplicate_line', dollars: round2(l.quantity * l.unitPrice) } }
    s.lines.splice(s.lines.indexOf(l) + 1, 0, copy)
    return copy
  },
  old_price_after_amendment(p) {
    const { rng } = p.b
    const lowered = p.c.amendments.filter((a) => a.change.type === 'reprice' && a.change.direction === 'lower')
    if (lowered.length === 0) return null
    const a = rng.pick(lowered)
    const item = p.c.items.find((i) => a.change.type === 'reprice' && i.itemId === a.change.itemId) as ItemSpec
    const quantity = item.uom === 'case' ? rng.int(1, 30) : quantityFor(contractUnitPrice(p.c, item, a.effectiveDate, 1), rng)
    const line = draft(p, item, quantity, item.uom, 0, baseTruth('clean', null, null))
    if (!place(p, line, dayNumber(a.effectiveDate) + 3, reignEnd(p, a))) return null
    const correct = priceCorrectly(p, item, line).unitPrice
    return overcharge(p, line, 'old_price_after_amendment', contractUnitPrice(p.c, item, addDays(a.effectiveDate, -1), quantity), correct)
  }
}

const DECOY_MAKERS: Record<DecoyType, (p: Planting) => DraftLine | null> = {
  higher_price_after_amendment(p) {
    const { rng } = p.b
    const raised = p.c.amendments.filter((a) => a.change.type === 'reprice' && a.change.direction === 'raise')
    if (raised.length === 0) return null
    const a = rng.pick(raised)
    const item = p.c.items.find((i) => a.change.type === 'reprice' && i.itemId === a.change.itemId) as ItemSpec
    if (item.uom === 'case') return null
    const line = draft(p, item, quantityFor(contractUnitPrice(p.c, item, a.effectiveDate, 1), rng), 'each', 0, baseTruth('decoy', null, null))
    if (!place(p, line, dayNumber(a.effectiveDate) + 3, reignEnd(p, a))) return null
    line.truth.decoyType = 'higher_price_after_amendment'
    return priceCorrectly(p, item, line)
  },
  qty_just_under_tier(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.kind === 'tiered')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const tiers = item.tiers as Tier[]
    const next = tiers[rng.int(1, tiers.length - 1)] as Tier
    const line = draft(p, item, next.minQty - rng.int(1, 3), 'each', 0, { ...baseTruth('decoy', null, null), decoyType: 'qty_just_under_tier' })
    if (!place(p, line, p.first, p.last)) return null
    return priceCorrectly(p, item, line)
  },
  increase_at_cap(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.kind === 'capped')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const line = draft(p, item, quantityFor(item.price as number, rng), 'each', 0, { ...baseTruth('decoy', null, null), decoyType: 'increase_at_cap' })
    if (!place(p, line, firstAnniversary(p.c) + 3, p.last)) return null
    return priceCorrectly(p, item, line)
  },
  case_price_per_case(p) {
    const { rng } = p.b
    const pool = pricedItems(p).filter((i) => i.uom === 'case')
    if (pool.length === 0) return null
    const item = rng.pick(pool)
    const line = draft(p, item, rng.int(1, 30), 'case', 0, { ...baseTruth('decoy', null, null), decoyType: 'case_price_per_case' })
    // A raised price would make this two decoys at once, so the line stays before any raise.
    const raise = firstIncrease(p.c, item)
    if (!place(p, line, p.first, raise ? dayNumber(raise.effectiveDate) - 3 : p.last)) return null
    return priceCorrectly(p, item, line)
  }
}

/** A freight line on an invoice that has goods and no freight yet. Clean where freight is billable, an overcharge where it is included. */
function freightLine(p: Planting, label: 'clean' | 'overcharge'): DraftLine | null {
  const { rng } = p.b
  const open = p.slots.filter((s) => s.day <= p.last && s.lines.length > 0 && !s.lines.some((l) => l.itemId === FREIGHT_ITEM))
  if (open.length === 0) return null
  const amount = round2(rng.range(28, 320))
  const truth = baseTruth(label, label === 'clean' ? amount : 0, p.c.freightFamily)
  if (label === 'overcharge') {
    truth.overchargeType = 'freight_charged'
    truth.dollars = amount
  }
  const line: DraftLine = { itemId: FREIGHT_ITEM, description: 'Freight and delivery', quantity: 1, uom: 'each', unitPrice: amount, truth }
  rng.pick(open).lines.push(line)
  return line
}

/** Take makers in order of how rarely their type has been planted so far, so the types stay balanced across the set. */
function plantBalanced<T extends string>(p: Planting, makers: Record<T, (p: Planting) => DraftLine | null>, counts: Record<T, number>, wanted: number): number {
  let planted = 0
  for (let n = 0; n < wanted; n++) {
    const order = p.b.rng.shuffle(Object.keys(makers) as T[]).sort((x, y) => counts[x] - counts[y])
    for (const type of order) {
      if (makers[type](p)) {
        counts[type]++
        planted++
        break
      }
    }
  }
  return planted
}

function gapLines(p: Planting, wanted: number): void {
  const { rng } = p.b
  const gap = p.c.gap as GapSpec
  for (let n = 0; n < wanted; n++) {
    const truth: LineTruth = { ...baseTruth('gap', null, null), gapKind: gap.kind }
    if (gap.kind === 'never_priced') {
      const item = p.b.items.find((i) => i.id === gap.itemId) as Item
      const line: DraftLine = { itemId: item.id, description: item.name, quantity: quantityFor(item.listPrice, rng), uom: 'each', unitPrice: round2(item.listPrice * rng.range(0.85, 1.05)), truth }
      place(p, line, p.first, p.last)
    }
    if (gap.kind === 'contradictory') {
      const item = p.c.items.find((i) => i.itemId === gap.itemId) as ItemSpec
      const prices = [item.price as number, gap.secondPrice as number]
      const charged = [prices[0] as number, prices[1] as number, round2(Math.max(...prices) * 1.06)][n % 3] as number
      place(p, draft(p, item, quantityFor(item.price as number, rng), 'each', charged, truth), p.first, p.last)
    }
    if (gap.kind === 'expired') {
      const item = rng.pick(p.c.items.filter((i) => i.uom === 'each'))
      const quantity = item.kind === 'tiered' ? tierQuantity(item.tiers as Tier[], rng.int(0, 2), rng) : quantityFor(contractUnitPrice(p.c, item, p.c.effectiveDate, 1), rng)
      const lapsed = contractUnitPrice(p.c, item, addDays(p.c.finalExpiry, -3), quantity)
      const line = draft(p, item, quantity, 'each', n % 2 === 0 ? lapsed : round2(lapsed * (1 + rng.range(0.05, 0.12))), truth)
      // After expiry: the window opens past the last governed day, so widen it for this placement only.
      const after = dayNumber(p.c.finalExpiry)
      const saved = p.last
      p.last = Math.min(after + 150, dayNumber(AS_OF) - 1)
      place(p, line, after + 4, p.last)
      p.last = saved
    }
  }
}

function plantContract(b: Build, c: ContractSpec): Slot[] {
  const { rng } = b
  const p: Planting = { b, c, slots: [], first: dayNumber(c.effectiveDate) + 7, last: lastInvoiceDay(c) - 3, boundaries: boundaryDays(c) }
  const scale = b.cfg.scale
  const total = scale ? scale.lines : rng.int(15, 30)
  const wantOver = Math.max(2, Math.round(total * 0.15))
  const wantDecoy = Math.max(1, Math.round(total * 0.1))
  // At scale the gap lines and the billable freight lines are a fixed share of the contract's lines.
  const wantGap = c.gap ? (scale ? Math.round(total * 0.05) : rng.int(5, 8)) : 0
  const wantFreight = c.freight === 'billable' ? (scale ? Math.round(total * 0.04) : rng.int(1, 3)) : 0
  const wantClean = total - wantOver - wantDecoy - wantGap - wantFreight

  // Invoice dates first, spread across the term, so lines share invoices the way real ones do.
  for (let n = 0; n < Math.ceil(total / 2.4); n++) {
    const day = rng.int(p.first, p.last)
    if (clearOfBoundaries(p, day) && (scale || !p.slots.some((s) => s.day === day))) p.slots.push({ day, lines: [] })
  }
  for (let n = 0; n < wantClean; n++) {
    const line = cleanLine(p)
    // A few correct lines are billed low instead. They are counted and never flagged.
    if (line && rng.chance(0.03) && line.unitPrice > 1) {
      line.unitPrice = round2(line.unitPrice * (1 - rng.range(0.03, 0.08)))
      line.truth.undercharge = (line.truth.correctUnitPrice as number) - line.unitPrice > 0.015
      if (!line.truth.undercharge) line.unitPrice = line.truth.correctUnitPrice as number
    }
  }
  plantBalanced(p, DECOY_MAKERS, b.decoyCount, wantDecoy)
  plantBalanced(p, OVERCHARGE_MAKERS, b.overCount, wantOver)
  for (let n = 0; n < wantFreight; n++) freightLine(p, 'clean')
  if (c.gap) gapLines(p, wantGap)
  // A line that found no date to sit on was dropped. Top up with correct lines so every contract has at least fifteen.
  const lineCount = () => p.slots.reduce((n, s) => n + s.lines.length, 0)
  // A scale contract is topped up to its exact size.
  for (let attempt = 0; attempt < (scale ? total : 60) && lineCount() < (scale ? total : 15); attempt++) cleanLine(p)

  return p.slots
    .filter((s) => s.lines.length > 0)
    .sort((x, y) => x.day - y.day)
    .map((s) => ({ day: s.day, lines: [...s.lines.filter((l) => l.itemId !== FREIGHT_ITEM), ...s.lines.filter((l) => l.itemId === FREIGHT_ITEM)] }))
}

// ---------------------------------------------------------------------------
// The whole set
// ---------------------------------------------------------------------------

function zeroCounts<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<T, number>
}

export function generateWorld(set: SetName): GeneratedSet {
  const cfg = SETS[set]
  const rng = new Rng(cfg.seed)
  const b: Build = {
    cfg,
    rng,
    items: [],
    usedNames: new Set(),
    nextItem: ID_BASE[set].item,
    overCount: zeroCounts(Object.keys(OVERCHARGE_MAKERS) as OverchargeType[]),
    decoyCount: zeroCounts(Object.keys(DECOY_MAKERS) as DecoyType[]),
    raiseCount: 0,
    lowerCount: 0
  }

  // Suppliers: the five approved names from the root data first, then invented ones.
  const suppliers: { supplier: Supplier; category: Category }[] = approvedSuppliers().map((s) => ({ supplier: s, category: categoryFor(s.name) }))
  const words = rng.shuffle(NAME_WORDS)
  const reused = suppliers.length
  for (let n = reused; n < cfg.contracts; n++) {
    const category = CATEGORIES[n % CATEGORIES.length] as Category
    suppliers.push({ supplier: { id: `SUP-${ID_BASE[set].supplier}${String(n + 1).padStart(2, '0')}`, name: `${words[n - reused] as string} ${category.suffix}`, location: rng.pick(LOCATIONS) }, category })
  }

  // Which contracts carry a gap, and which are forced to expire soon. Fixed by a shuffle of the indexes.
  const order = rng.shuffle(Array.from({ length: cfg.contracts }, (_, i) => i))
  const gapOf = new Map<number, GapKind>(cfg.gaps.map((kind, i) => [order[i] as number, kind]))
  const soon = new Set(order.slice(cfg.gaps.length, cfg.gaps.length + cfg.expiringSoon))

  const contracts: ContractSpec[] = []
  const invoices: Invoice[] = []
  const truth: TruthLine[] = []
  let invoiceNumber = 1
  for (let i = 0; i < cfg.contracts; i++) {
    const { supplier, category } = suppliers[i] as { supplier: Supplier; category: Category }
    const gapKind = gapOf.get(i) ?? null
    const profile: Profile = gapKind === 'expired' ? 'expired' : soon.has(i) ? 'soon' : 'free'
    const c = buildContract(b, i, supplier, category, profile, gapKind)
    contracts.push(c)
    for (const slot of plantContract(b, c)) {
      const id = `INV-${cfg.prefix}-${String(invoiceNumber++).padStart(4, '0')}`
      const lines = slot.lines.map((l, k) => ({ id: `${id}-L${k + 1}`, itemId: l.itemId, description: l.description, quantity: l.quantity, uom: l.uom, unitPrice: l.unitPrice, extended: round2(l.quantity * l.unitPrice) }))
      invoices.push({ id, supplierId: supplier.id, date: isoFromDay(slot.day), lines })
      slot.lines.forEach((l, k) => truth.push({ lineId: `${id}-L${k + 1}`, contractId: c.id, ...l.truth }))
    }
  }

  const world: World = {
    synthetic: true,
    note: 'Generated by packages/contract-spend/src/world.ts from a seed. No supplier, item, contract, price or invoice here is real.',
    set,
    seed: cfg.seed,
    asOf: AS_OF,
    suppliers: suppliers.map((s) => s.supplier),
    items: b.items,
    contracts
  }
  return { world, invoices, truth }
}
