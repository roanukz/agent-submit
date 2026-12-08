/**
 * A1: normalize, stem, and rank with BM25 over the name, category, attributes
 * and description. A query matches an item when any of its words does, and
 * the items come back best first.
 *
 * The index and the scoring function are exported because A2 and A3 rank with
 * the same ones.
 */
import { terms } from '../text.js'
import type { Arm, Hit, SearchItem, SearchWorld } from './types.js'

/** How much one occurrence of a word counts in each field. Set on the development queries. */
export const FIELD_WEIGHTS = { name: 3, category: 3, attributes: 2, description: 1 } as const
export const K1 = 1.2
export const B = 0.75

export interface Index {
  items: SearchItem[]
  /** term to (item position to weighted count). */
  postings: Map<string, Map<number, number>>
  lengths: number[]
  averageLength: number
}

function fieldsOf(item: SearchItem): [keyof typeof FIELD_WEIGHTS, string][] {
  return [
    ['name', item.name],
    ['category', item.category],
    ['attributes', Object.values(item.attributes ?? {}).join(' ')],
    ['description', item.description]
  ]
}

export function buildIndex(items: SearchItem[]): Index {
  const postings = new Map<string, Map<number, number>>()
  const lengths: number[] = []
  items.forEach((item, position) => {
    let length = 0
    for (const [field, text] of fieldsOf(item)) {
      const weight = FIELD_WEIGHTS[field]
      for (const term of terms(text)) {
        const row = postings.get(term) ?? new Map<number, number>()
        row.set(position, (row.get(position) ?? 0) + weight)
        postings.set(term, row)
        length += weight
      }
    }
    lengths.push(length)
  })
  const averageLength = lengths.reduce((n, l) => n + l, 0) / Math.max(1, lengths.length)
  return { items, postings, lengths, averageLength }
}

const indexes = new WeakMap<SearchItem[], Index>()

/** The index for a catalog, built the first time it is asked for. */
export function indexOf(world: SearchWorld): Index {
  let index = indexes.get(world.items)
  if (!index) {
    index = buildIndex(world.items)
    indexes.set(world.items, index)
  }
  return index
}

/** How rare a term is across the catalog. A term no item carries gets the value of the rarest possible term. */
export function idf(index: Index, term: string): number {
  const df = index.postings.get(term)?.size ?? 0
  return Math.log(1 + (index.items.length - df + 0.5) / (df + 0.5))
}

export interface QueryTerm {
  term: string
  /** 1 for a word the person typed. Less for a word added by a synonym or a spelling repair. */
  weight: number
}

/** BM25 scores of every item that carries at least one query term, by item position. */
export function scores(index: Index, query: QueryTerm[]): Map<number, number> {
  const out = new Map<number, number>()
  for (const { term, weight } of query) {
    const row = index.postings.get(term)
    if (!row) continue
    const rarity = idf(index, term)
    for (const [position, tf] of row) {
      const norm = tf + K1 * (1 - B + (B * (index.lengths[position] as number)) / index.averageLength)
      out.set(position, (out.get(position) ?? 0) + weight * rarity * ((tf * (K1 + 1)) / norm))
    }
  }
  return out
}

/** Best first. Equal scores keep catalog order. */
export function ranked(index: Index, scored: Map<number, number>): Hit[] {
  return [...scored]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([position, score]) => ({ id: (index.items[position] as SearchItem).id, score }))
}

/** Each distinct term of the query once, at full weight. */
export function typedTerms(query: string): QueryTerm[] {
  return [...new Set(terms(query))].map((term) => ({ term, weight: 1 }))
}

export const a1Bm25: Arm = (query, world) => {
  const index = indexOf(world)
  return ranked(index, scores(index, typedTerms(query)))
}
