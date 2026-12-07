/**
 * Paths, and the loader for the catalog as a search arm sees it.
 *
 * A search arm is handed the three files under data/world and nothing else:
 * the items in the root data shape plus their attributes, and the policy with
 * its approved suppliers and preferred items. The family an item belongs to
 * and the grades of any query are not in these files.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SearchItem, SearchWorld } from './arms/types.js'

export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
export const DATA_DIR = join(PKG_ROOT, 'data')
export const WORLD_DIR = join(DATA_DIR, 'world')
export const RESULTS_DIR = join(PKG_ROOT, 'results')

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T

let cached: SearchWorld | null = null

/** The catalog and the policy, read once. */
export function loadWorld(): SearchWorld {
  if (cached) return cached
  const items = readJson<{ items: SearchItem[] }>(join(WORLD_DIR, 'catalog.json')).items
  const policy = readJson<SearchWorld['policy']>(join(WORLD_DIR, 'policy.json'))
  cached = { items, policy: { approvedSuppliers: policy.approvedSuppliers, preferredItems: policy.preferredItems ?? [] } }
  return cached
}
