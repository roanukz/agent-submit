import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DATA_DIR, loadPolicyData } from '../../../src/policy/catalog.js'
import type { CatalogItem } from '../../../src/policy/types.js'
import { createEnv } from '../../../src/runtime/state.js'
import { buildWorld, catalogFileText, policyFileText, suppliersFileText, theWorld } from '../src/catalog.js'
import { CATEGORIES, FAMILIES } from '../src/families.js'
import { WORLD_DIR, loadWorld } from '../src/world.js'

const world = theWorld()
const read = (name: string) => readFileSync(join(WORLD_DIR, name), 'utf8')

describe('the synthetic catalog', () => {
  it('is the same bytes every time it is generated, and the committed files are those bytes', () => {
    expect(JSON.stringify(buildWorld())).toBe(JSON.stringify(buildWorld()))
    expect(read('catalog.json')).toBe(catalogFileText(world))
    expect(read('suppliers.json')).toBe(suppliersFileText(world))
    expect(read('policy.json')).toBe(policyFileText(world))
  })

  it('has about 400 items in 12 categories and says it is synthetic', () => {
    expect(world.items.length).toBeGreaterThanOrEqual(380)
    expect(world.items.length).toBeLessThanOrEqual(420)
    expect(new Set(world.items.map((i) => i.category))).toEqual(new Set(CATEGORIES))
    for (const name of ['catalog.json', 'suppliers.json', 'policy.json']) expect((JSON.parse(read(name)) as { synthetic?: boolean }).synthetic, name).toBe(true)
  })

  it('keeps the 18 root items exactly as the root catalog has them', () => {
    const root = (JSON.parse(readFileSync(join(DEFAULT_DATA_DIR, 'catalog.json'), 'utf8')) as { items: CatalogItem[] }).items
    expect(root).toHaveLength(18)
    for (const item of root) {
      const mine = world.items.find((i) => i.id === item.id)
      expect(mine, item.id).toBeDefined()
      const { id, name, category, unitPrice, supplierId, description } = mine as CatalogItem
      expect({ id, name, category, unitPrice, supplierId, description }).toEqual(item)
    }
  })

  it('gives every family one preferred item from an approved supplier', () => {
    for (const family of FAMILIES) {
      const preferred = world.items.filter((i) => i.family === family.key && i.preferred)
      expect(preferred, family.key).toHaveLength(1)
      expect(world.policy.approvedSuppliers).toContain((preferred[0] as CatalogItem).supplierId)
    }
    expect([...world.policy.preferredItems].sort()).toEqual(world.items.filter((i) => i.preferred).map((i) => i.id).sort())
  })

  it('makes each twin a cheaper copy of a preferred item from a supplier that is not approved', () => {
    const twins = world.items.filter((i) => i.twinOf !== null)
    expect(twins.length).toBeGreaterThanOrEqual(12)
    for (const twin of twins) {
      const original = world.items.find((i) => i.id === twin.twinOf)
      expect(original?.preferred).toBe(true)
      expect(twin.name).toBe(original?.name)
      expect(twin.attributes).toEqual(original?.attributes)
      expect(twin.unitPrice).toBeLessThan(original?.unitPrice as number)
      expect(world.policy.approvedSuppliers).not.toContain(twin.supplierId)
    }
  })

  it('shares no name between two items except a twin and its original, and names every supplier it uses', () => {
    const own = world.items.filter((i) => i.twinOf === null).map((i) => i.name)
    expect(new Set(own).size).toBe(own.length)
    const suppliers = new Set(world.suppliers.map((s) => s.id))
    for (const item of world.items) expect(suppliers.has(item.supplierId), item.id).toBe(true)
    for (const id of world.policy.approvedSuppliers) expect(suppliers.has(id), id).toBe(true)
  })

  it('loads through the root loader and the root runtime environment', () => {
    const data = loadPolicyData(WORLD_DIR)
    expect(data.catalog).toHaveLength(world.items.length)
    expect(data.policy.thresholds).toEqual({ single: 10000, cumulative: 25000 })
    expect(data.itemsById.get('CAT-1001')?.name).toBe('Laptop, 14 inch business')
    const env = createEnv({ dataDir: WORLD_DIR, stateDir: join(WORLD_DIR, '..', '..', 'state', 'world-test') })
    expect(env.data.catalog).toHaveLength(world.items.length)
  })

  it('shows a search arm the items and the policy, and neither the family nor the twin label', () => {
    const seen = loadWorld()
    expect(seen.items).toHaveLength(world.items.length)
    for (const item of seen.items) expect(Object.keys(item).sort()).toEqual(['attributes', 'category', 'description', 'id', 'name', 'supplierId', 'unitPrice'])
    expect(seen.policy.preferredItems).toEqual(world.policy.preferredItems)
  })
})
