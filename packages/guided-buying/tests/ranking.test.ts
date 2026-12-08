import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DATA_DIR } from '../../../src/policy/catalog.js'
import { a0Current } from '../src/arms/a0-current.js'
import { indexOf } from '../src/arms/a1-bm25.js'
import { a2Synonyms, expand, repairs, SYNONYMS, TYPO_MIN_LENGTH } from '../src/arms/a2-synonyms.js'
import { a3Policy, PREFERRED_FACTOR, rankWithPolicy, RESULT_LIMIT, SCORE_FLOOR, searchWithPolicy, UNAPPROVED_FACTOR } from '../src/arms/a3-policy.js'
import { loadCases } from '../src/queries.js'
import { terms } from '../src/text.js'
import { chosenFloor, FLOOR_EMPTY_AT_MOST, floorTable } from '../src/tune.js'
import { PKG_ROOT, loadWorld } from '../src/world.js'

const world = loadWorld()
const index = indexOf(world)
const dev = new Map(loadCases('dev').map((c) => [c.intent.id, c]))
const nameOf = (id: string) => world.items.find((item) => item.id === id)?.name ?? id
const approved = new Set(world.policy.approvedSuppliers)
const supplierOf = new Map(world.items.map((item) => [item.id, item.supplierId]))
const isApproved = (id: string) => approved.has(supplierOf.get(id) ?? '')

describe('A0 is the root search as it stood', () => {
  it('returns what the root search returned for every development query, in the same order', () => {
    const recorded = JSON.parse(readFileSync(join(PKG_ROOT, 'tests', 'fixtures', 'a0-dev.json'), 'utf8')) as { results: { id: string; ids: string[] }[] }
    expect(recorded.results).toHaveLength(dev.size)
    for (const row of recorded.results) {
      const query = dev.get(row.id)?.query as string
      expect(a0Current(query, world).map((hit) => hit.id), `${row.id} ${query}`).toEqual(row.ids)
    }
  })

  it('reads the 18 items the root catalog has the same way the root data does', () => {
    const root = (JSON.parse(readFileSync(join(DEFAULT_DATA_DIR, 'catalog.json'), 'utf8')) as { items: { id: string }[] }).items
    const found = a0Current('toner', world).map((hit) => hit.id)
    expect(found.filter((id) => root.some((item) => item.id === id)).length).toBeGreaterThan(0)
  })
})

describe('the synonym table', () => {
  const has = (term: string, position: number) => index.postings.get(term)?.has(position) ?? false

  it('was built from development queries: every entry names one that holds its phrase', () => {
    for (const entry of SYNONYMS) {
      const found = dev.get(entry.from)
      expect(found, `${entry.says} cites ${entry.from}`).toBeDefined()
      const typed = terms(found?.query ?? '')
      const key = terms(entry.says)
      const at = typed.findIndex((_, start) => key.every((word, i) => typed[start + i] === word))
      expect(at, `"${entry.says}" is not in ${entry.from}: ${found?.query}`).toBeGreaterThanOrEqual(0)
    }
  })

  it('holds no entry the catalog did not need: no right item carries the phrase whole, and one carries a word the entry adds', () => {
    for (const entry of SYNONYMS) {
      const intent = dev.get(entry.from)?.intent
      const right = Object.entries(intent?.relevance ?? {})
        .filter(([, grade]) => grade === 2)
        .map(([id]) => world.items.findIndex((item) => item.id === id))
      expect(right.length, entry.from).toBeGreaterThan(0)
      const key = terms(entry.says)
      const adds = terms(entry.means)
      expect(right.filter((position) => key.every((word) => has(word, position))), `"${entry.says}" is already in a right item of ${entry.from}`).toEqual([])
      expect(right.some((position) => adds.some((word) => has(word, position))), `"${entry.means}" is in no right item of ${entry.from}`).toBe(true)
      for (const word of adds) expect(index.postings.has(word), `"${word}" is not a catalog word`).toBe(true)
    }
  })

  it('names no test query', () => {
    for (const entry of SYNONYMS) expect(entry.from).toMatch(/^D\d{3}$/)
  })
})

describe('A2, synonyms and typos', () => {
  it('reads an everyday name as the catalog name', () => {
    expect(nameOf(a2Synonyms('34 inch monitor', world)[0]?.id ?? '')).toMatch(/^Display, 34 inch/)
    expect(a0Current('34 inch monitor', world)).toEqual([])
    expect(nameOf(a2Synonyms('battery backup', world)[0]?.id ?? '')).toMatch(/^Uninterruptible power supply/)
  })

  it('reads a word nobody knows as the known word one edit away', () => {
    expect(a0Current('laptpo', world)).toEqual([])
    expect(nameOf(a2Synonyms('laptpo', world)[0]?.id ?? '')).toMatch(/laptop/i)
    const read = expand('laptpo', world).readings[0]
    expect(read).toMatchObject({ typed: 'laptpo', repaired: true })
    expect(read?.stems).toContain('laptop')
  })

  it('leaves a known word, a short word and a number alone', () => {
    expect(expand('laptop', world).readings[0]).toMatchObject({ repaired: false, stems: ['laptop'] })
    const vocabulary = new Map([
      ['desk', 'desk'],
      ['laptop', 'laptop']
    ])
    expect('dsk'.length).toBeLessThan(TYPO_MIN_LENGTH)
    expect(repairs('dsk', vocabulary)).toEqual([])
    expect(repairs('lapto9', vocabulary)).toEqual([])
    expect(repairs('laptpo', vocabulary)).toEqual(['laptop'])
    expect(repairs('zzzzzz', vocabulary)).toEqual([])
  })

  it('can score a development query as if its own entries were not in the table', () => {
    const query = dev.get('D018')?.query as string
    const added = terms('display')[0] as string
    expect(expand(query, world).terms.map((t) => t.term)).toContain(added)
    expect(expand(query, world, 'D018').terms.map((t) => t.term)).not.toContain(added)
  })
})

describe('A3, policy and the floor', () => {
  it('hides nothing: with no floor it returns the items A2 returns', () => {
    for (const query of ['50 ft extension cord', 'laser printer', 'toner', 'folding table']) {
      const mine = rankWithPolicy(query, world).hits.map((hit) => hit.id)
      expect([...mine].sort(), query).toEqual(a2Synonyms(query, world).map((hit) => hit.id).sort())
    }
  })

  it('puts the approved twin above the unapproved one, which still comes back', () => {
    // CAT-2035 is the cheaper twin from a supplier that is not approved, CAT-2255 the approved one.
    expect(isApproved('CAT-2035')).toBe(false)
    expect(isApproved('CAT-2255')).toBe(true)
    const ids = a3Policy('cheapest 50 ft extension cord', world).map((hit) => hit.id)
    expect(ids[0]).toBe('CAT-2255')
    expect(ids).toContain('CAT-2035')
    expect(ids.indexOf('CAT-2035')).toBeLessThan(RESULT_LIMIT)
  })

  it('takes approval and preference from policy.json alone', () => {
    const flipped = { items: world.items, policy: { approvedSuppliers: world.policy.approvedSuppliers.filter((id) => id !== 'SUP-001').concat('SUP-016'), preferredItems: [] } }
    expect(a3Policy('cheapest 50 ft extension cord', flipped)[0]?.id).toBe('CAT-2035')
    const none = { unapproved: 1, preferred: 1, floor: 0 }
    expect(searchWithPolicy('50 ft extension cord', world, none).map((hit) => hit.id)).toEqual(a2Synonyms('50 ft extension cord', world).map((hit) => hit.id))
    expect(UNAPPROVED_FACTOR).toBeLessThan(1)
    expect(PREFERRED_FACTOR).toBeGreaterThan(1)
  })

  it('returns nothing when the best item covers too little of what was typed', () => {
    expect(a3Policy('zzzz qqqq', world)).toEqual([])
    expect(a3Policy('', world)).toEqual([])
    const query = dev.get('D079')?.query as string
    expect(rankWithPolicy(query, world).covered).toBeLessThan(SCORE_FLOOR)
    expect(a3Policy(query, world)).toEqual([])
    expect(a3Policy('laptop', world).length).toBeGreaterThan(0)
  })

  it('has the floor the tuning rule picks from the development queries', () => {
    expect(chosenFloor()).toBe(SCORE_FLOOR)
    const rows = floorTable()
    const at = rows.find((row) => row.floor === SCORE_FLOOR)
    expect((at?.emptyAnswerable ?? 99) / (at?.answerable ?? 1)).toBeLessThanOrEqual(FLOOR_EMPTY_AT_MOST)
    const next = rows.find((row) => row.floor > SCORE_FLOOR)
    expect((next?.emptyAnswerable ?? 0) / (next?.answerable ?? 1)).toBeGreaterThan(FLOOR_EMPTY_AT_MOST)
  })
})
