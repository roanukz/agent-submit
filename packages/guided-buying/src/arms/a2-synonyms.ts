/**
 * A2: A1 plus a synonym table and typo tolerance against the catalog
 * vocabulary.
 *
 * The table was built from the development queries and from nothing else.
 * Every entry names the development query that put it there: a query that
 * holds the typed word or phrase, written for a product none of whose items
 * carries that word or phrase whole, while at least one of them carries a
 * word the entry adds. A test in tests/ranking.test.ts holds each entry to
 * that.
 *
 * A typed word that neither the catalog nor the table knows is read as the
 * known word one edit away, when there is one.
 */
import { editDistance, stem, STOPWORDS, terms, tokenize } from '../text.js'
import { indexOf, ranked, scores, type Index, type QueryTerm } from './a1-bm25.js'
import type { Arm, SearchItem, SearchWorld } from './types.js'

export interface Synonym {
  /** What the person typed. */
  says: string
  /** The catalog's words for it. */
  means: string
  /** The development query whose failure put the entry here. */
  from: string
}

export const SYNONYMS: Synonym[] = [
  // Everyday names, from the everyday-synonym queries.
  { says: 'furnace filter', means: 'air filter', from: 'D017' },
  { says: 'monitor', means: 'display', from: 'D018' },
  { says: 'battery backup', means: 'uninterruptible power supply', from: 'D019' },
  { says: 'pc', means: 'desktop computer', from: 'D020' },
  { says: 'coffee maker', means: 'coffee brewer', from: 'D022' },
  { says: 'light bulb', means: 'led lamp', from: 'D023' },
  { says: 'network cable', means: 'patch cable', from: 'D024' },
  { says: 'disposable gloves', means: 'nitrile exam gloves', from: 'D025' },
  { says: 'power strip', means: 'surge protector', from: 'D026' },
  { says: 'tv', means: 'display', from: 'D028' },
  { says: 'tv stand', means: 'display cart', from: 'D028' },
  // Words from described needs that name a thing or a property the catalog names another way.
  { says: 'hand protection', means: 'gloves', from: 'D029' },
  { says: 'resists', means: 'resistant', from: 'D029' },
  { says: 'meetings', means: 'conference', from: 'D030' },
  { says: 'holes', means: 'drill', from: 'D031' },
  { says: 'group calls', means: 'speakerphone', from: 'D032' },
  { says: 'brighten', means: 'light', from: 'D034' },
  { says: 'collapses', means: 'folding', from: 'D035' },
  { says: 'print', means: 'printer', from: 'D036' },
  { says: 'battery powered', means: 'cordless', from: 'D037' },
  { says: 'cushion', means: 'mat', from: 'D038' },
  { says: 'write', means: 'pens', from: 'D039' },
  { says: 'front door', means: 'entrance', from: 'D040' },
  { says: 'carrier', means: 'backpack', from: 'D041' },
  { says: 'workstation', means: 'desk', from: 'D042' },
  { says: 'sweeping', means: 'broom', from: 'D043' },
  { says: 'mic', means: 'microphone', from: 'D044' },
  { says: 'calls', means: 'headset', from: 'D044' }
]

/** What a word added by the table counts, beside 1 for a typed word. Set on the development queries. */
export const SYNONYM_WEIGHT = 1
/** What the typed words of a phrase of two or more words count once the table has read the phrase. */
export const PHRASE_WEIGHT = 0.5
/** What a word read through a spelling repair counts. */
export const TYPO_WEIGHT = 0.8
/** A word shorter than this is never repaired: short words have too many neighbors one edit away. */
export const TYPO_MIN_LENGTH = 5

interface Rule {
  key: string[]
  adds: string[]
  from: string
}

const RULES: Rule[] = SYNONYMS.map((s) => ({ key: terms(s.says), adds: terms(s.means), from: s.from }))

/** Every word the catalog or the table knows, as typed, with its stem. */
const vocabularies = new WeakMap<SearchItem[], Map<string, string>>()

function vocabularyOf(world: SearchWorld): Map<string, string> {
  let vocabulary = vocabularies.get(world.items)
  if (!vocabulary) {
    vocabulary = new Map()
    const learn = (text: string) => {
      for (const token of tokenize(text)) if (!STOPWORDS.has(token) && !/\d/.test(token)) vocabulary?.set(token, stem(token))
    }
    for (const item of world.items) learn(`${item.name} ${item.category} ${item.description} ${Object.values(item.attributes ?? {}).join(' ')}`)
    for (const synonym of SYNONYMS) learn(synonym.says)
    vocabularies.set(world.items, vocabulary)
  }
  return vocabulary
}

/** The stems of the known words one edit from a typed word, nearest spelling of the stem first. */
export function repairs(word: string, vocabulary: Map<string, string>): string[] {
  if (word.length < TYPO_MIN_LENGTH || /\d/.test(word)) return []
  const found = new Set<string>()
  for (const [known, knownStem] of vocabulary) if (editDistance(word, known, 1) === 1) found.add(knownStem)
  return [...found].sort()
}

/** One word of the query as it was read. */
export interface Reading {
  typed: string
  /** The stems it stands for: its own, or those of the known words one edit away. */
  stems: string[]
  repaired: boolean
  /** Stems the table added because of this word. */
  added: string[]
}

export interface Expansion {
  readings: Reading[]
  terms: QueryTerm[]
}

/**
 * Read a query: stem each word, repair the ones nobody knows, and add what
 * the table says the words mean. `without` leaves out the table entries one
 * development query put there, so that query can be scored as if unseen.
 */
export function expand(query: string, world: SearchWorld, without?: string): Expansion {
  const index = indexOf(world)
  const vocabulary = vocabularyOf(world)
  const rules = without ? RULES.filter((rule) => rule.from !== without) : RULES
  const keyStems = new Set(rules.flatMap((rule) => rule.key))
  const readings: Reading[] = []
  for (const token of tokenize(query)) {
    if (STOPWORDS.has(token)) continue
    const own = stem(token)
    const known = index.postings.has(own) || keyStems.has(own)
    const fixed = known ? [] : repairs(token, vocabulary)
    readings.push({ typed: token, stems: fixed.length > 0 ? fixed : [own], repaired: fixed.length > 0, added: [] })
  }

  const weights = new Map<string, number>()
  const count = (term: string, weight: number) => weights.set(term, Math.max(weights.get(term) ?? 0, weight))
  const phrased = new Set<Reading>()
  for (const rule of rules) {
    for (let at = 0; at + rule.key.length <= readings.length; at++) {
      const span = readings.slice(at, at + rule.key.length)
      if (!rule.key.every((keyStem, i) => (span[i] as Reading).stems.includes(keyStem))) continue
      for (const reading of span) {
        reading.added.push(...rule.adds)
        if (rule.key.length > 1) phrased.add(reading)
      }
      for (const term of rule.adds) count(term, SYNONYM_WEIGHT)
    }
  }
  for (const reading of readings) {
    const weight = (reading.repaired ? TYPO_WEIGHT : 1) * (phrased.has(reading) ? PHRASE_WEIGHT : 1)
    for (const term of reading.stems) count(term, weight)
  }
  return { readings, terms: [...weights].map(([term, weight]) => ({ term, weight })) }
}

/** The BM25 scores of a read query, by item position. A3 ranks from the same scores. */
export function expandedScores(index: Index, expansion: Expansion): Map<number, number> {
  return scores(index, expansion.terms)
}

export const a2Synonyms: Arm = (query, world) => {
  const index = indexOf(world)
  return ranked(index, expandedScores(index, expand(query, world)))
}
