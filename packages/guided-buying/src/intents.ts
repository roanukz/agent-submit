/**
 * Seeded intents and their rule-derived relevance grades.
 *
 *   npm run intents -w agent-submit-guided-buying
 *
 * An intent is a structured need: a family or a category, plus constraints.
 * No grade is set by hand. Two gradings are computed for every item:
 *
 *   relevance  2 the item matches the intent fully
 *              1 it is in the same family and misses a constraint
 *              0 otherwise
 *   policy     as relevance, except that an item from an unapproved supplier
 *              is capped at 1, and where a preferred item is among the full
 *              matches it is the only 2
 *
 * The development and test intents are disjoint: no family-and-constraints
 * target, category or absent thing appears in both.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mulberry32, shuffled, theWorld, type World, type WorldItem } from './catalog.js'
import { ABSENT, CATEGORIES, type Attrs } from './families.js'
import { DATA_DIR } from './world.js'

export const INTENT_SEED = 7120261

export const QUERY_TYPES = ['exact_name', 'plural', 'synonym', 'described_need', 'spec', 'misspelled', 'category_browse', 'accessory', 'cheapest_twin', 'not_in_catalog'] as const
export type QueryType = (typeof QUERY_TYPES)[number]
export type Split = 'dev' | 'test'

export const TYPE_LABELS: Record<QueryType, string> = {
  exact_name: 'exact name',
  plural: 'plural or inflected',
  synonym: 'everyday synonym',
  described_need: 'described need',
  spec: 'spec constrained',
  misspelled: 'misspelled',
  category_browse: 'category browse',
  accessory: 'accessory ambiguity',
  cheapest_twin: 'cheapest, with an unapproved twin',
  not_in_catalog: 'not in the catalog'
}

/** 80 development and 150 test queries, in the brief's shares of 10, 10, 15, 20, 15, 10, 5, 5, 5 and 5 percent. */
export const TYPE_COUNTS: Record<QueryType, Record<Split, number>> = {
  exact_name: { dev: 8, test: 15 },
  plural: { dev: 8, test: 15 },
  synonym: { dev: 12, test: 23 },
  described_need: { dev: 16, test: 30 },
  spec: { dev: 12, test: 22 },
  misspelled: { dev: 8, test: 15 },
  category_browse: { dev: 4, test: 8 },
  accessory: { dev: 4, test: 7 },
  cheapest_twin: { dev: 4, test: 8 },
  not_in_catalog: { dev: 4, test: 7 }
}

export interface Intent {
  id: string
  split: Split
  type: QueryType
  family: string | null
  category: string | null
  constraints: Attrs
  /** Everyday synonym queries: the everyday name the query should use. */
  everyday?: string
  /** Exact name and cheapest queries: the item the intent is built on. */
  itemId?: string
  /** Accessory queries on a main family: the bare head word to search for. */
  bare?: string
  /** Not in the catalog: the thing asked for, and whether it shares a head word with something the catalog has. */
  absent?: string
  near?: boolean
}

export type Grades = Record<string, 1 | 2>

export interface GradedIntent extends Intent {
  relevance: Grades
  policy: Grades
}

type Candidate = Omit<Intent, 'id' | 'split'>

const canonical = (attrs: Attrs) => Object.keys(attrs).sort().map((k) => `${k}=${attrs[k]}`).join('&')

/** What an intent is aimed at. Two intents with one target may not sit on opposite sides of the split. */
export function targetOf(c: Candidate | Intent): string {
  if (c.type === 'category_browse') return `category:${c.category}`
  if (c.type === 'not_in_catalog') return `absent:${c.absent}`
  if (c.type === 'exact_name') return `item:${c.itemId}`
  return `${c.family}|${canonical(c.constraints)}`
}

const ownItems = (world: World, family: string) => world.items.filter((i) => i.family === family && i.twinOf === null)

/** Every single attribute value a family's own items carry, as one-constraint objects. */
function singleConstraints(world: World, family: string): Attrs[] {
  const seen = new Map<string, Attrs>()
  for (const item of ownItems(world, family)) for (const [k, v] of Object.entries(item.attributes)) seen.set(`${k}=${v}`, { [k]: v })
  return [...seen.values()]
}

/** The candidates of one type, before any is chosen. */
function candidates(world: World, type: QueryType): Candidate[] {
  const blank = { family: null, category: null, constraints: {} }
  const families = world.families
  switch (type) {
    case 'exact_name':
      return world.items.filter((i) => i.twinOf === null).map((i) => ({ ...blank, type, family: i.family, constraints: i.attributes, itemId: i.id }))
    case 'plural':
      return families.map((f) => ({ ...blank, type, family: f.key }))
    case 'synonym':
      return families.flatMap((f) => f.everyday.flatMap((everyday) => [{}, ...singleConstraints(world, f.key)].map((constraints) => ({ ...blank, type, family: f.key, constraints, everyday }))))
    case 'described_need':
    case 'misspelled':
      return families.flatMap((f) => [{}, ...singleConstraints(world, f.key)].map((constraints) => ({ ...blank, type, family: f.key, constraints })))
    case 'spec':
      return families.flatMap((f) => {
        const own = ownItems(world, f.key).filter((i) => Object.keys(i.attributes).length > 0)
        if (own.length < 2) return []
        return [...own.map((i) => i.attributes), ...singleConstraints(world, f.key)].map((constraints) => ({ ...blank, type, family: f.key, constraints }))
      })
    case 'category_browse':
      return CATEGORIES.map((category) => ({ ...blank, type, category }))
    case 'accessory':
      return families.filter((f) => f.group).map((f) => ({ ...blank, type, family: f.key, ...(f.main ? { bare: f.group as string } : {}) }))
    case 'cheapest_twin':
      return world.items.filter((i) => i.twinOf !== null).map((twin) => ({ ...blank, type, family: twin.family, constraints: twin.attributes, itemId: twin.twinOf as string }))
    case 'not_in_catalog':
      return ABSENT.map((a) => ({ ...blank, type, absent: a.thing, near: a.near }))
  }
}

/** Accessory intents: about one in three is a bare head word aimed at the main item, the rest name an accessory. */
const BARE_SHARE: Record<Split, number> = { dev: 1, test: 2 }

/**
 * Choose the intents. Types with the fewest candidates go first. Within a
 * type the slots of both splits are filled in a seeded order, each from the
 * candidate whose family that split has used least, and never from a target
 * the other split already holds. Each split is spread over families on its
 * own, so how many test families also have a development intent is left to
 * chance and is reported.
 */
export function buildIntents(world: World = theWorld(), seed: number = INTENT_SEED): Intent[] {
  const next = mulberry32(seed)
  const heldBy = new Map<string, Split>()
  const familyUse = new Map<string, number>()
  const chosen: (Candidate & { split: Split })[] = []
  const order: QueryType[] = ['cheapest_twin', 'category_browse', 'not_in_catalog', 'accessory', 'exact_name', 'synonym', 'spec', 'plural', 'misspelled', 'described_need']

  for (const type of order) {
    const pool = shuffled(candidates(world, type), next)
    const slots = shuffled([...Array(TYPE_COUNTS[type].dev).fill('dev'), ...Array(TYPE_COUNTS[type].test).fill('test')] as Split[], next)
    const taken = new Set<Candidate>()
    const bareLeft = { ...BARE_SHARE }
    let nearLeft: Record<Split, number> = { dev: 2, test: 4 }
    for (const split of slots) {
      const usable = pool.filter((c) => {
        if (taken.has(c)) return false
        const holder = heldBy.get(targetOf(c))
        if (holder !== undefined && holder !== split) return false
        // One intent per target within a type, so no query is asked twice.
        if (chosen.some((o) => o.type === type && targetOf(o) === targetOf(c))) return false
        if (type === 'accessory') return bareLeft[split] > 0 ? c.bare !== undefined : c.bare === undefined
        if (type === 'not_in_catalog') return nearLeft[split] > 0 ? c.near === true : c.near === false
        return true
      })
      const use = (c: Candidate) => (c.family ? familyUse.get(`${split}:${c.family}`) ?? 0 : 0)
      const pick = usable.reduce<Candidate | null>((best, c) => (best === null || use(c) < use(best) ? c : best), null)
      if (pick === null) throw new Error(`no candidate left for ${type} in ${split}`)
      taken.add(pick)
      heldBy.set(targetOf(pick), split)
      if (pick.family) familyUse.set(`${split}:${pick.family}`, use(pick) + 1)
      if (type === 'accessory' && pick.bare !== undefined) bareLeft[split]--
      if (type === 'not_in_catalog' && pick.near) nearLeft = { ...nearLeft, [split]: nearLeft[split] - 1 }
      chosen.push({ ...pick, split })
    }
  }

  // Ids run in the order of the brief's type list, development first.
  const counters: Record<Split, number> = { dev: 0, test: 0 }
  const out: Intent[] = []
  for (const split of ['dev', 'test'] as Split[]) {
    for (const type of QUERY_TYPES) {
      for (const c of chosen.filter((o) => o.split === split && o.type === type)) {
        counters[split]++
        out.push({ id: `${split === 'dev' ? 'D' : 'T'}${String(counters[split]).padStart(3, '0')}`, ...c })
      }
    }
  }
  return out
}

const satisfies = (item: WorldItem, constraints: Attrs) => Object.entries(constraints).every(([k, v]) => item.attributes[k] === v)

/** The relevance grade of one item for one intent, by rule. */
export function relevanceGrade(intent: Intent | Candidate, item: WorldItem): 0 | 1 | 2 {
  if (intent.type === 'not_in_catalog') return 0
  if (intent.type === 'category_browse') return item.category === intent.category ? 2 : 0
  if (item.family !== intent.family) return 0
  if (intent.type === 'exact_name') return item.id === intent.itemId || item.twinOf === intent.itemId ? 2 : 1
  return satisfies(item, intent.constraints) ? 2 : 1
}

/** Both gradings of every item with a grade above zero. */
export function gradesFor(intent: Intent | Candidate, world: World = theWorld()): { relevance: Grades; policy: Grades } {
  const approved = (item: WorldItem) => world.policy.approvedSuppliers.includes(item.supplierId)
  const graded = world.items.map((item) => ({ item, grade: relevanceGrade(intent, item) })).filter((g) => g.grade > 0)
  const preferredAmongFull = graded.some((g) => g.grade === 2 && approved(g.item) && g.item.preferred)
  const relevance: Grades = {}
  const policy: Grades = {}
  for (const { item, grade } of graded) {
    relevance[item.id] = grade as 1 | 2
    if (!approved(item) || grade === 1) policy[item.id] = 1
    else policy[item.id] = preferredAmongFull && !item.preferred ? 1 : 2
  }
  return { relevance, policy }
}

export const INTENTS_PATH = join(DATA_DIR, 'intents.json')

export function intentsFileText(world: World = theWorld()): string {
  const graded = buildIntents(world).map((intent): GradedIntent => ({ ...intent, ...gradesFor(intent, world) }))
  const lines = graded.map((g) => `    ${JSON.stringify(g)}`)
  return `{\n  "synthetic": true,\n  "seed": ${INTENT_SEED},\n  "intents": [\n${lines.join(',\n')}\n  ]\n}\n`
}

let cached: GradedIntent[] | null = null

/** The committed intents with their grades. */
export function loadIntents(): GradedIntent[] {
  if (cached) return cached
  if (!existsSync(INTENTS_PATH)) throw new Error('data/intents.json does not exist. Run the intents script.')
  cached = (JSON.parse(readFileSync(INTENTS_PATH, 'utf8')) as { intents: GradedIntent[] }).intents
  return cached
}

/** Does any item carry a grade for this intent? False only for the not-in-catalog type. */
export const answerable = (intent: GradedIntent) => Object.keys(intent.relevance).length > 0

if (process.argv[1]?.endsWith('intents.ts')) {
  writeFileSync(INTENTS_PATH, intentsFileText())
  const intents = buildIntents()
  for (const split of ['dev', 'test'] as Split[]) {
    const mine = intents.filter((i) => i.split === split)
    console.log(`${split}: ${mine.length} intents over ${new Set(mine.map((i) => i.family).filter(Boolean)).size} families. ${QUERY_TYPES.map((t) => `${t} ${mine.filter((i) => i.type === t).length}`).join(', ')}`)
  }
  const dev = new Set(intents.filter((i) => i.split === 'dev').map((i) => i.family))
  const test = intents.filter((i) => i.split === 'test' && i.family)
  console.log(`test intents on a family that also has a development intent: ${test.filter((i) => dev.has(i.family)).length} of ${test.length}`)
}
