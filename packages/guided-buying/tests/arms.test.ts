import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { a0Current } from '../src/arms/a0-current.js'
import { a1Bm25 } from '../src/arms/a1-bm25.js'
import { PKG_ROOT, loadWorld } from '../src/world.js'

const world = loadWorld()
const names = (ids: { id: string }[]) => ids.map((h) => world.items.find((i) => i.id === h.id)?.name ?? h.id)

describe('the arms see only the catalog', () => {
  it('import nothing that knows a family, a grade or a query', () => {
    const dir = join(PKG_ROOT, 'src', 'arms')
    for (const file of readdirSync(dir)) {
      const imports = [...readFileSync(join(dir, file), 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1] as string)
      for (const banned of ['catalog.js', 'families.js', 'intents.js', 'queries.js', 'metrics.js']) expect(imports.filter((i) => i.endsWith(banned)), `${file} imports ${banned}`).toEqual([])
    }
  })
})

describe('A0, the current search', () => {
  it('finds an item when every word is in it as typed, in catalog order', () => {
    expect(names(a0Current('laptop 14 inch', world))).toContain('Laptop, 14 inch business')
    expect(a0Current('display', world).length).toBeGreaterThan(3)
    const ids = a0Current('laptop', world).map((h) => h.id)
    expect(ids).toEqual([...ids].sort((a, b) => world.items.findIndex((i) => i.id === a) - world.items.findIndex((i) => i.id === b)))
  })

  it('returns nothing for a plural, an everyday name or a typo', () => {
    expect(a0Current('laptops', world)).toEqual([])
    expect(a0Current('trash can', world)).toEqual([])
    expect(a0Current('laptpo', world)).toEqual([])
  })

  it('returns the whole catalog for an empty query, as the root search does', () => {
    expect(a0Current('  ', world)).toHaveLength(world.items.length)
  })
})

describe('A1, ranked and stemmed', () => {
  it('finds every laptop for a plural, where the current search finds none', () => {
    const found = names(a1Bm25('laptops', world))
    expect(found.filter((n) => n.startsWith('Laptop, ')).length).toBe(world.items.filter((i) => i.name.startsWith('Laptop, ')).length)
  })

  it('matches on any word and ranks the item with more of them first', () => {
    const hits = a1Bm25('27 inch 4K display', world)
    expect(names(hits)[0]).toBe('Display, 27 inch 4K')
    expect(hits.length).toBeGreaterThan(5)
    for (let i = 1; i < hits.length; i++) expect((hits[i - 1] as { score: number }).score).toBeGreaterThanOrEqual((hits[i] as { score: number }).score)
  })

  it('returns nothing only when no word of the query is in the catalog', () => {
    expect(a1Bm25('zzzz qqqq', world)).toEqual([])
    expect(a1Bm25('', world)).toEqual([])
  })
})
