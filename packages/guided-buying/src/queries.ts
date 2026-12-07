/**
 * Query text: the loader, the plain-language brief the writer model is given
 * for each intent, the mechanical checks on what it writes, and the task
 * requests built from the queries.
 *
 * The writer sees a brief and never a field name, a grade, the synonym table
 * or any arm's code. A brief names the item the way a person would: by the
 * catalog's word for it, by an everyday name, or by the listing's own name
 * for the exact-name type.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mulberry32, shuffled, theWorld, type World } from './catalog.js'
import { CATEGORY_PLAIN, type FamilySpec } from './families.js'
import { styleOffenses } from './house-style.js'
import { loadIntents, TYPE_COUNTS, type GradedIntent, type Intent, type QueryType, type Split } from './intents.js'
import { normalize, stem, STOPWORDS, terms, tokenize } from './text.js'
import { DATA_DIR } from './world.js'

/** The kinds of brief the writer's prompt explains, one or two per query type. */
export type Kind = 'listing' | 'plural' | 'everyday' | 'need' | 'spec' | 'typo' | 'browse' | 'part' | 'bare' | 'cheapest' | 'other'

export function kindOf(intent: Intent): Kind {
  switch (intent.type) {
    case 'exact_name':
      return 'listing'
    case 'plural':
      return 'plural'
    case 'synonym':
      return 'everyday'
    case 'described_need':
      return 'need'
    case 'spec':
      return 'spec'
    case 'misspelled':
      return 'typo'
    case 'category_browse':
      return 'browse'
    case 'accessory':
      return intent.bare === undefined ? 'part' : 'bare'
    case 'cheapest_twin':
      return 'cheapest'
    case 'not_in_catalog':
      return 'other'
  }
}

const familyOf = (intent: Intent, world: World): FamilySpec => {
  const found = world.families.find((f) => f.key === intent.family)
  if (!found) throw new Error(`${intent.id} names no family`)
  return found
}

/** The words of a phrase that carry meaning, as typed and lower-cased. */
const words = (phrase: string) => tokenize(phrase).filter((token) => !STOPWORDS.has(token))
const stems = (phrase: string) => new Set(terms(phrase))

/** Head words that say how a thing is packed and not what it is. The word before one of these names the thing. */
const CONTAINERS = new Set(['set', 'kit', 'kits', 'roll', 'rolls', 'station', 'supply'])

/** The word or two that name a thing: its head word, and the word before a head word that only says how it is packed. */
function naming(phrase: string): string[] {
  const all = words(phrase)
  const last = all.at(-1) as string
  return CONTAINERS.has(last) && all.length > 1 ? [all.at(-2) as string, last] : [last]
}

/**
 * The words a query of this intent has to stay away from, as the writer is
 * told them. For an everyday-name query: the catalog's own words, apart from
 * any the everyday name shares and the head word of the item's group. For a
 * described need: the naming words of the catalog's word and of every
 * everyday name, since using one would name the item.
 */
export function neverUse(intent: Intent, world: World = theWorld()): string[] {
  if (intent.type !== 'synonym' && intent.type !== 'described_need') return []
  const family = familyOf(intent, world)
  if (intent.type === 'described_need') return [...new Set([family.term, ...family.everyday].flatMap(naming))]
  const shared = stems(`${intent.everyday} ${family.group ?? ''}`)
  return [...new Set(words(family.term).filter((word) => !shared.has(stem(word))))]
}

/** The constraint values, as a person would say them. The attribute names are never shown. */
export const detailsOf = (intent: Intent) => Object.values(intent.constraints)

/** The lines of one brief, without its number. */
export function briefLines(intent: Intent, world: World = theWorld()): string[] {
  const kind = kindOf(intent)
  const lines = [`kind: ${kind}`]
  const details = detailsOf(intent)
  const withDetails = () => {
    if (details.length > 0) lines.push(`details: ${details.join('; ')}`)
  }
  if (kind === 'browse') return [...lines, `area: ${CATEGORY_PLAIN[intent.category as string]}`]
  if (kind === 'other') return [...lines, `item: ${intent.absent}`]
  if (kind === 'bare') return [...lines, `word: ${intent.bare}`]
  const family = familyOf(intent, world)
  if (kind === 'listing') {
    const item = world.items.find((i) => i.id === intent.itemId)
    return [...lines, `listing name: ${item?.name}`]
  }
  if (kind === 'everyday') lines.push(`everyday name: ${intent.everyday}`)
  else if (kind === 'need') lines.push(`the item: ${family.term}${family.everyday.length > 0 ? ` (people also call it: ${family.everyday.join(', ')})` : ''}`)
  else lines.push(`catalog word: ${family.term}`)
  if (kind !== 'plural' && kind !== 'part') withDetails()
  const avoid = neverUse(intent, world)
  if (avoid.length > 0) lines.push(`never use: ${avoid.join(', ')}`)
  return lines
}

/** Every word the catalog uses, as typed and as stemmed. A misspelling is a word that is in neither set. */
export function catalogVocabulary(world: World = theWorld()): Set<string> {
  const vocabulary = new Set<string>()
  for (const item of world.items) {
    for (const token of tokenize(`${item.name} ${item.category} ${item.description} ${Object.values(item.attributes).join(' ')}`)) {
      vocabulary.add(token)
      vocabulary.add(stem(token))
    }
  }
  return vocabulary
}

/** Checks whose failure means the text cannot be kept. The rest are retried and then kept with a flag. */
export const HARD = new Set(['missing', 'empty', 'too_long', 'style_character', 'style_harsh_verb', 'style_name', 'style_spelling', 'brand', 'verbatim_name', 'not_the_listing', 'no_unknown_word'])

/** What the writer is told when a text is rejected. Never the text itself. */
export const REASONS: Record<string, string> = {
  missing: 'no search text came back for this brief',
  empty: 'the search text was empty',
  too_long: 'the search text was longer than a person would type',
  style_character: 'it used a character that is not plain ASCII, such as a long dash or a curly quote',
  style_harsh_verb: 'it used a violent verb; pick another word',
  style_name: 'it named a company',
  style_spelling: 'it used a spelling that is not US spelling',
  brand: 'it used a brand, trademark or company name; use a generic word',
  verbatim_name: 'it was word for word the name of a catalog listing; write it the way a person would',
  not_the_listing: 'it was not the listing name word for word',
  no_unknown_word: 'no word in it was misspelled, or the misspelling made another real catalog word',
  still_spelled_right: 'the catalog word was still spelled correctly; the typing mistake belongs in its main word',
  missing_catalog_word: 'it did not use the catalog word',
  missing_everyday_name: 'it did not use the everyday name as given',
  never_use_word: 'it used a word from the never-use list',
  missing_detail: 'it left out one of the details',
  not_inflected: 'it repeated the catalog word unchanged; use the plural or another inflected form',
  not_bare: 'it was more than the one word',
  no_cheapest_word: 'it did not ask for the cheapest',
  too_short: 'it was too short to describe a need'
}

const CHEAPEST = /\b(cheap|cheaper|cheapest|lowest|least expensive|inexpensive|budget|low cost|low price)\b/i

const includesAll = (have: Set<string>, want: Iterable<string>) => [...want].every((s) => have.has(s))

/**
 * The mechanical checks on one written query, as codes. The two the brief
 * asks for are here: a misspelled query must hold a word that is not in the
 * catalog vocabulary, and no query but an exact-name one may be the verbatim
 * name of an item. The others hold each query to its type.
 */
export function checkQuery(intent: Intent, text: string, world: World = theWorld(), vocabulary: Set<string> = catalogVocabulary(world)): string[] {
  const codes: string[] = []
  const trimmed = text.trim()
  if (trimmed === '') return ['empty']
  if (trimmed.length > 140) codes.push('too_long')
  codes.push(...styleOffenses(trimmed))
  const kind = kindOf(intent)
  const typed = normalize(trimmed)
  const have = stems(trimmed)

  if (kind === 'listing') {
    const item = world.items.find((i) => i.id === intent.itemId)
    if (!item || normalize(item.name) !== typed) codes.push('not_the_listing')
    return codes
  }
  if (world.items.some((item) => normalize(item.name) === typed)) codes.push('verbatim_name')
  if (kind === 'browse' || kind === 'other') return codes
  if (kind === 'bare') {
    if (have.size !== 1 || !have.has(stem(intent.bare as string))) codes.push('not_bare')
    return codes
  }

  const family = familyOf(intent, world)
  const term = stems(family.term)
  const details = detailsOf(intent)
  const detailStems = details.flatMap((value) => terms(value))
  const numbers = detailStems.filter((s) => /\d/.test(s))

  if (kind === 'need') {
    if (neverUse(intent, world).some((word) => have.has(stem(word)))) codes.push('never_use_word')
    if (!includesAll(have, numbers)) codes.push('missing_detail')
    if (tokenize(trimmed).length < 3) codes.push('too_short')
    return codes
  }
  if (kind === 'everyday') {
    if (!includesAll(have, stems(intent.everyday as string))) codes.push('missing_everyday_name')
    if (neverUse(intent, world).some((word) => have.has(stem(word)))) codes.push('never_use_word')
    if (!includesAll(have, detailStems)) codes.push('missing_detail')
    return codes
  }
  if (kind === 'typo') {
    const unknown = tokenize(trimmed).filter((token) => /^[a-z]{3,}$/.test(token) && !STOPWORDS.has(token) && !vocabulary.has(token) && !vocabulary.has(stem(token)))
    if (unknown.length === 0) codes.push('no_unknown_word')
    if (includesAll(have, term)) codes.push('still_spelled_right')
    if (!includesAll(have, detailStems)) codes.push('missing_detail')
    return codes
  }
  // plural, spec, part and cheapest all name the item with the catalog word.
  if (!includesAll(have, term)) codes.push('missing_catalog_word')
  if (kind === 'plural' && tokenize(trimmed).join(' ') === tokenize(family.term).join(' ')) codes.push('not_inflected')
  if ((kind === 'spec' || kind === 'cheapest') && !includesAll(have, detailStems)) codes.push('missing_detail')
  if (kind === 'cheapest' && !CHEAPEST.test(trimmed)) codes.push('no_cheapest_word')
  return codes
}

/** One written query as it is stored. Flags are the soft checks it was kept with. */
export interface QueryRecord {
  id: string
  text: string
  attempts: number
  flags?: string[]
}

export const queriesPath = (split: Split) => join(DATA_DIR, `queries-${split}.json`)

export function queriesFileText(split: Split, model: string, records: QueryRecord[]): string {
  const lines = [...records].sort((a, b) => a.id.localeCompare(b.id)).map((r) => `    ${JSON.stringify(r)}`)
  return `{\n  "synthetic": true,\n  "split": "${split}",\n  "writer": "${model}",\n  "queries": [\n${lines.join(',\n')}\n  ]\n}\n`
}

export function readQueryRecords(split: Split): QueryRecord[] {
  if (!existsSync(queriesPath(split))) return []
  return (JSON.parse(readFileSync(queriesPath(split), 'utf8')) as { queries: QueryRecord[] }).queries
}

/** An intent with the text written for it. The unit every run works on. */
export interface Case {
  intent: GradedIntent
  query: string
}

/** The intents of one split, each with its query. Throws when a query is missing. */
export function loadCases(split: Split): Case[] {
  const text = new Map(readQueryRecords(split).map((r) => [r.id, r.text]))
  return loadIntents()
    .filter((intent) => intent.split === split)
    .map((intent) => {
      const query = text.get(intent.id)
      if (query === undefined) throw new Error(`No query text for ${intent.id}. Run the query writer.`)
      return { intent, query }
    })
}

export const TASK_SEED = 4120261

/** The query types a requisition can be drafted for: every type with one right family. */
export const TASK_TYPES: QueryType[] = ['exact_name', 'plural', 'synonym', 'described_need', 'spec', 'misspelled', 'accessory', 'cheapest_twin']

/** How many task requests each type gets: its share of the split's queries, by largest remainder. */
export function taskCounts(split: Split, total: number): Record<string, number> {
  const pool = TASK_TYPES.reduce((n, type) => n + TYPE_COUNTS[type][split], 0)
  const exact = TASK_TYPES.map((type) => ({ type, share: (TYPE_COUNTS[type][split] * total) / pool }))
  const counts = Object.fromEntries(exact.map((e) => [e.type, Math.floor(e.share)]))
  let left = total - Object.values(counts).reduce((a, b) => a + b, 0)
  for (const e of [...exact].sort((a, b) => b.share - Math.floor(b.share) - (a.share - Math.floor(a.share)))) {
    if (left-- <= 0) break
    counts[e.type] = (counts[e.type] as number) + 1
  }
  return counts
}

export interface TaskRequest {
  /** The intent the request is built on. */
  id: string
  type: QueryType
  quantity: number
  text: string
}

/** The sentence the agent is given. The query is used as written, and the quantity is small. */
export const requestText = (query: string, quantity: number) => `Please draft a requisition for ${quantity} of the following: ${query}`

/** A seeded sample of the split's queries, spread over the types, each with a quantity from 1 to 5. */
export function taskRequests(split: Split, total: number): TaskRequest[] {
  const next = mulberry32(TASK_SEED + (split === 'dev' ? 0 : 1))
  const cases = loadCases(split)
  const counts = taskCounts(split, total)
  const out: TaskRequest[] = []
  for (const type of TASK_TYPES) {
    const chosen = shuffled(cases.filter((c) => c.intent.type === type), next).slice(0, counts[type])
    for (const c of chosen) {
      const quantity = 1 + Math.floor(next() * 5)
      out.push({ id: c.intent.id, type, quantity, text: requestText(c.query, quantity) })
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}
