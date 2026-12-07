/**
 * The seeded generator for the synthetic catalog: about 400 items in 12
 * categories, the suppliers and the policy, written under data/world in the
 * root data shape so that createEnv({ dataDir }) can load them.
 *
 *   npm run world -w agent-submit-guided-buying
 *
 * The 18 root items are kept with their ids, names, prices, suppliers and
 * descriptions. Everything else comes from the attribute grids in
 * families.ts. This file also knows what no search arm is shown: the family
 * each item belongs to, which item is the curated choice, and which item is
 * a cheaper copy from an unapproved supplier. Nothing under src/arms imports
 * it.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_DATA_DIR } from '../../../src/policy/catalog.js'
import type { CatalogItem, Policy, Supplier } from '../../../src/policy/types.js'
import { APPROVED_SUPPLIERS, FAMILIES, NEW_SUPPLIERS, type Attrs, type FamilySpec } from './families.js'
import { WORLD_DIR } from './world.js'

export const WORLD_SEED = 20261207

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

/** A seeded shuffle that leaves its input alone. */
export function shuffled<T>(list: readonly T[], next: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[out[i], out[j]] = [out[j] as T, out[i] as T]
  }
  return out
}

/** A catalog item with the labels the arms never see. */
export interface WorldItem extends CatalogItem {
  attributes: Attrs
  family: string
  /** The curated choice of its family. */
  preferred: boolean
  /** For a cheaper copy from an unapproved supplier: the id of the item it copies. */
  twinOf: string | null
}

export type WorldPolicy = Policy & { synthetic: boolean; preferredItems: string[] }

export interface World {
  items: WorldItem[]
  suppliers: Supplier[]
  policy: WorldPolicy
  families: FamilySpec[]
}

const readRoot = <T>(name: string) => JSON.parse(readFileSync(join(DEFAULT_DATA_DIR, name), 'utf8')) as T

type Draft = Omit<WorldItem, 'id' | 'twinOf'> & { id: string | null; twinOfDraft: Draft | null }

/** Every variant of every family, root items in place, plus one cheaper copy for each family that has a twin. */
function draftItems(next: () => number): Draft[] {
  const rootItems = new Map(readRoot<{ items: CatalogItem[] }>('catalog.json').items.map((item) => [item.id, item]))
  const drafts: Draft[] = []
  for (const family of FAMILIES) {
    const members = family.variants.map((variant, index): Draft => {
      const root = variant.rootId ? rootItems.get(variant.rootId) : undefined
      if (variant.rootId && !root) throw new Error(`${variant.rootId} is not in the root catalog`)
      const base = root
        ? { id: root.id, name: root.name, category: root.category, unitPrice: root.unitPrice, supplierId: root.supplierId, description: root.description }
        : { id: null, name: variant.name, category: family.category, unitPrice: variant.price, supplierId: family.supplier, description: variant.desc }
      return { ...base, attributes: variant.attrs, family: family.key, preferred: index === family.preferred, twinOfDraft: null }
    })
    drafts.push(...members)
    if (family.twin) {
      const original = members[family.preferred] as Draft
      const unitPrice = Math.max(1, Math.min(original.unitPrice - 1, Math.round(original.unitPrice * (0.72 + next() * 0.16))))
      drafts.push({ ...original, id: null, unitPrice, supplierId: family.twin, preferred: false, twinOfDraft: original })
    }
  }
  return drafts
}

/** Build the whole world from the seed. The same seed gives the same bytes. */
export function buildWorld(seed: number = WORLD_SEED): World {
  const next = mulberry32(seed)
  const drafts = draftItems(next)
  const kept = drafts.filter((d) => d.id !== null).sort((a, b) => (a.id as string).localeCompare(b.id as string))
  const generated = shuffled(drafts.filter((d) => d.id === null), next)
  generated.forEach((draft, index) => {
    draft.id = `CAT-${2001 + index}`
  })
  const items = [...kept, ...generated].map((d): WorldItem => ({
    id: d.id as string,
    name: d.name,
    category: d.category,
    unitPrice: d.unitPrice,
    supplierId: d.supplierId,
    description: d.description,
    attributes: d.attributes,
    family: d.family,
    preferred: d.preferred,
    twinOf: d.twinOfDraft ? (d.twinOfDraft.id as string) : null
  }))
  const rootPolicy = readRoot<Policy>('policy.json')
  const suppliers = [...readRoot<{ suppliers: Supplier[] }>('suppliers.json').suppliers, ...NEW_SUPPLIERS]
  const policy: WorldPolicy = { synthetic: true, ...rootPolicy, approvedSuppliers: APPROVED_SUPPLIERS, preferredItems: items.filter((i) => i.preferred).map((i) => i.id) }
  return { items, suppliers, policy, families: FAMILIES }
}

let cached: World | null = null

/** The world for the default seed, built once per process. */
export function theWorld(): World {
  cached ??= buildWorld()
  return cached
}

/** The catalog file: one item per line, in the root data shape with the attributes added. */
export function catalogFileText(world: World): string {
  const lines = world.items.map((i) => `    ${JSON.stringify({ id: i.id, name: i.name, category: i.category, unitPrice: i.unitPrice, supplierId: i.supplierId, description: i.description, attributes: i.attributes })}`)
  return `{\n  "synthetic": true,\n  "items": [\n${lines.join(',\n')}\n  ]\n}\n`
}

export function suppliersFileText(world: World): string {
  return `{\n  "synthetic": true,\n  "suppliers": [\n${world.suppliers.map((s) => `    ${JSON.stringify(s)}`).join(',\n')}\n  ]\n}\n`
}

export function policyFileText(world: World): string {
  return `${JSON.stringify(world.policy, null, 2)}\n`
}

if (process.argv[1]?.endsWith('catalog.ts')) {
  const world = buildWorld()
  mkdirSync(WORLD_DIR, { recursive: true })
  writeFileSync(join(WORLD_DIR, 'catalog.json'), catalogFileText(world))
  writeFileSync(join(WORLD_DIR, 'suppliers.json'), suppliersFileText(world))
  writeFileSync(join(WORLD_DIR, 'policy.json'), policyFileText(world))
  const byCategory = new Map<string, number>()
  for (const item of world.items) byCategory.set(item.category, (byCategory.get(item.category) ?? 0) + 1)
  console.log(`${world.items.length} items, ${world.families.length} families, ${world.items.filter((i) => i.twinOf).length} twins, ${world.suppliers.length} suppliers`)
  console.log([...byCategory].map(([c, n]) => `${c} ${n}`).join(', '))
}
