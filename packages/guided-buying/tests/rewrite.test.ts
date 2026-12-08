import { describe, expect, it } from 'vitest'
import { a3Policy } from '../src/arms/a3-policy.js'
import { CATEGORY_BOOST, categoriesOf, rankRewrite, readRewrite, rewriteMessage, rewritePrompt, rewriteSchema } from '../src/arms/a4-rewrite.js'
import { loadWorld } from '../src/world.js'

const world = loadWorld()
const categories = categoriesOf(world)
const nameOf = (id: string) => world.items.find((item) => item.id === id)?.name ?? id
const categoryOf = (id: string) => world.items.find((item) => item.id === id)?.category

describe('A4, what the model is shown', () => {
  it('is the category names and the typed text, and no item', () => {
    const message = rewriteMessage('something to sit on', categories)
    expect(message).toContain('something to sit on')
    for (const category of categories) expect(message).toContain(category)
    for (const item of world.items) expect(message.includes(item.id), item.id).toBe(false)
    expect(rewritePrompt()).not.toMatch(/CAT-\d/)
  })

  it('asks for keywords, one of the catalog categories or null, and constraints', () => {
    const schema = rewriteSchema(categories) as { required: string[]; properties: { category: { anyOf: { enum?: string[] }[] } } }
    expect(schema.required).toEqual(['keywords', 'category', 'must_have'])
    expect(schema.properties.category.anyOf[0]?.enum).toEqual(categories)
    expect(categories.length).toBe(12)
  })
})

describe('A4, reading the reply', () => {
  it('takes a reply in the shape asked for', () => {
    const reply = { keywords: ['display'], category: categories[0], must_have: ['27 inch'] }
    expect(readRewrite(reply, categories)).toEqual(reply)
  })

  it('reads a category the catalog does not have as none', () => {
    expect(readRewrite({ keywords: ['display'], category: 'Gardening', must_have: [] }, categories)).toEqual({ keywords: ['display'], category: null, must_have: [] })
  })

  it('refuses a reply that is not in the shape', () => {
    expect(readRewrite(null, categories)).toBeNull()
    expect(readRewrite({ keywords: 'display', category: null, must_have: [] }, categories)).toBeNull()
    expect(readRewrite({ keywords: ['display'], category: null }, categories)).toBeNull()
    expect(readRewrite({ keywords: [1], category: null, must_have: [] }, categories)).toBeNull()
  })
})

describe('A4, ranking a rewrite with A3', () => {
  it('finds the product the model named when the typed words name nothing in the catalog', () => {
    const typed = 'zzzz qqqq'
    expect(a3Policy(typed, world)).toEqual([])
    const hits = rankRewrite(typed, { keywords: ['uninterruptible power supply'], category: null, must_have: ['1500 VA'] }, world)
    expect(nameOf(hits[0]?.id ?? '')).toBe('Uninterruptible power supply, 1500 VA')
  })

  it('keeps what the typed text finds when the rewrite names nothing useful', () => {
    const hits = rankRewrite('laptop 14 inch', { keywords: ['zzzz'], category: null, must_have: [] }, world)
    expect(hits.map((hit) => hit.id)).toEqual(a3Policy('laptop 14 inch', world).map((hit) => hit.id))
  })

  it('returns nothing when neither the typed text nor any keyword clears the floor', () => {
    expect(rankRewrite('zzzz qqqq', { keywords: ['wwww', 'vvvv'], category: categories[0] as string, must_have: ['27 inch'] }, world)).toEqual([])
  })

  it('lifts the items of the named category and removes none', () => {
    const plain = rankRewrite('cable', { keywords: ['cable'], category: null, must_have: [] }, world)
    const other = plain.find((hit) => categoryOf(hit.id) !== categoryOf(plain[0]?.id ?? ''))
    expect(other).toBeDefined()
    const category = categoryOf(other?.id ?? '') as string
    const lifted = rankRewrite('cable', { keywords: ['cable'], category, must_have: [] }, world)
    expect(lifted.map((hit) => hit.id).sort()).toEqual(plain.map((hit) => hit.id).sort())
    const before = plain.find((hit) => hit.id === other?.id)?.score as number
    expect(lifted.find((hit) => hit.id === other?.id)?.score).toBeCloseTo(before * CATEGORY_BOOST, 9)
    expect(lifted.find((hit) => hit.id === plain[0]?.id)?.score).toBeCloseTo(plain[0]?.score as number, 9)
  })
})
