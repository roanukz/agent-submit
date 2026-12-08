/**
 * A3: A2 plus policy-aware ranking and a score floor.
 *
 * Policy comes from policy.json alone: the approved suppliers and the
 * preferred items. An item from an approved supplier keeps its score, a
 * preferred item gains a little, and an item from a supplier that is not
 * approved loses some. Nothing is hidden: an unapproved item still comes
 * back, lower down.
 *
 * The floor is on how much of the query the best item covers. Each typed
 * word counts by how rare it is in the catalog, and a word no item carries
 * counts as the rarest. When the best item covers less than the floor, the
 * arm says it found nothing good and returns nothing.
 */
import { idf, indexOf, ranked, type Index } from './a1-bm25.js'
import { expand, expandedScores, type Expansion } from './a2-synonyms.js'
import type { Arm, Hit, SearchItem, SearchWorld } from './types.js'

/** What an item's score is multiplied by. Set on the development queries. */
export const UNAPPROVED_FACTOR = 0.9
export const PREFERRED_FACTOR = 1.05
/** The share of the query the best item must cover. Set on the development queries by the rule in the preregistration. */
export const SCORE_FLOOR = 0.2
/** How many items the lookup tool hands back. */
export const RESULT_LIMIT = 8

export interface Tuning {
  unapproved: number
  preferred: number
  floor: number
  /** Leave out the synonym entries this development query put in the table. */
  without?: string
}

export const TUNING: Tuning = { unapproved: UNAPPROVED_FACTOR, preferred: PREFERRED_FACTOR, floor: SCORE_FLOOR }

/** The share of the typed words, weighted by rarity, that one item carries, directly or through the synonym table. */
export function coverage(index: Index, expansion: Expansion, position: number): number {
  const has = (term: string) => index.postings.get(term)?.has(position) ?? false
  let all = 0
  let covered = 0
  for (const reading of expansion.readings) {
    const rarity = Math.max(...reading.stems.map((term) => idf(index, term)))
    all += rarity
    if (reading.stems.some(has) || reading.added.some(has)) covered += rarity
  }
  return all === 0 ? 0 : covered / all
}

const policies = new WeakMap<SearchWorld, { approved: Set<string>; preferred: Set<string> }>()

function policyOf(world: SearchWorld) {
  let policy = policies.get(world)
  if (!policy) {
    policy = { approved: new Set(world.policy.approvedSuppliers), preferred: new Set(world.policy.preferredItems ?? []) }
    policies.set(world, policy)
  }
  return policy
}

/** The whole ranked list with its coverage, before the floor is applied. Exported for the tuning script and the tests. */
export function rankWithPolicy(query: string, world: SearchWorld, tuning: Tuning = TUNING): { hits: Hit[]; covered: number } {
  const index = indexOf(world)
  const policy = policyOf(world)
  const expansion = expand(query, world, tuning.without)
  const scored = expandedScores(index, expansion)
  for (const [position, score] of scored) {
    const item = index.items[position] as SearchItem
    const factor = (policy.approved.has(item.supplierId) ? 1 : tuning.unapproved) * (policy.preferred.has(item.id) ? tuning.preferred : 1)
    scored.set(position, score * factor)
  }
  const hits = ranked(index, scored)
  const top = hits[0]
  const covered = top ? coverage(index, expansion, index.items.findIndex((item) => item.id === top.id)) : 0
  return { hits, covered }
}

/** A3 with any tuning: the ranked list, or nothing when the best item is under the floor. */
export function searchWithPolicy(query: string, world: SearchWorld, tuning: Tuning = TUNING): Hit[] {
  const { hits, covered } = rankWithPolicy(query, world, tuning)
  return covered < tuning.floor ? [] : hits
}

export const a3Policy: Arm = (query, world) => searchWithPolicy(query, world)
