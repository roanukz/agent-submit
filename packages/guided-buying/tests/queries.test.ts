import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { theWorld } from '../src/catalog.js'
import { nonUsSpelling, styleOffenses } from '../src/house-style.js'
import { loadIntents, QUERY_TYPES, TYPE_COUNTS, type GradedIntent, type Split } from '../src/intents.js'
import { briefLines, catalogVocabulary, checkQuery, HARD, kindOf, neverUse, queriesPath, readQueryRecords, REASONS, requestText, taskCounts, taskRequests, TASK_TYPES } from '../src/queries.js'

const world = theWorld()
const intents = loadIntents()
const first = (type: string, where: (i: GradedIntent) => boolean = () => true) => intents.find((i) => i.type === type && i.split === 'dev' && where(i)) as GradedIntent

describe('the brief the writer is given', () => {
  it('never shows an attribute name, a family key, an id or a grade', () => {
    const keys = new Set(world.items.flatMap((item) => Object.keys(item.attributes)))
    for (const intent of intents) {
      const text = briefLines(intent, world).join('\n')
      for (const key of keys) expect(text).not.toMatch(new RegExp(`\\b${key}[:=]`))
      expect(text).not.toMatch(/CAT-\d|SUP-\d|relevance|policy|preferred|approved/)
    }
  })

  it('gives one kind per brief and every kind the prompt explains', () => {
    const kinds = new Set(intents.map(kindOf))
    expect([...kinds].sort()).toEqual(['bare', 'browse', 'cheapest', 'everyday', 'listing', 'need', 'other', 'part', 'plural', 'spec', 'typo'])
  })

  it('tells an everyday-name query to stay off the catalog word, and a described need to stay off every name', () => {
    const monitor = intents.find((i) => i.type === 'synonym' && i.everyday === 'monitor') as GradedIntent
    expect(neverUse(monitor, world)).toEqual(['display'])
    const need = intents.find((i) => i.type === 'described_need' && i.family === 'headset') as GradedIntent
    expect(neverUse(need, world)).toEqual(['headset', 'headphones'])
    const packed = intents.find((i) => i.type === 'described_need' && i.family === 'drill-bits') as GradedIntent
    expect(neverUse(packed, world)).toEqual(['bit', 'set'])
  })
})

describe('the mechanical checks', () => {
  const vocabulary = catalogVocabulary(world)
  const check = (intent: GradedIntent, text: string) => checkQuery(intent, text, world, vocabulary)

  it('holds an exact-name query to the listing name, and lets capitals change', () => {
    const exact = first('exact_name')
    const name = world.items.find((i) => i.id === exact.itemId)?.name as string
    expect(check(exact, name.toLowerCase())).toEqual([])
    expect(check(exact, `${name} please`)).toEqual(['not_the_listing'])
  })

  it('refuses a verbatim item name in every other type', () => {
    const plural = first('plural')
    const anyName = world.items[40]?.name as string
    expect(check(plural, anyName)).toContain('verbatim_name')
  })

  it('wants a word that is not in the catalog vocabulary in a misspelled query', () => {
    const typo = intents.find((i) => i.type === 'misspelled' && i.family === 'can-liners') as GradedIntent
    expect(check(typo, 'can liners')).toEqual(['no_unknown_word', 'still_spelled_right'])
    expect(check(typo, 'can linres')).toEqual([])
  })

  it('holds the other types to their shape', () => {
    const monitor = intents.find((i) => i.type === 'synonym' && i.everyday === 'monitor') as GradedIntent
    const size = Object.values(monitor.constraints)[0] as string
    expect(check(monitor, `${size} monitor`)).toEqual([])
    expect(check(monitor, `${size} display`)).toEqual(['missing_everyday_name', 'never_use_word'])
    expect(check(monitor, 'monitor')).toEqual(['missing_detail'])
    const need = intents.find((i) => i.type === 'described_need' && i.family === 'headset') as GradedIntent
    expect(check(need, 'something to hear callers and talk hands free')).toEqual([])
    expect(check(need, 'a headset for calls')).toEqual(['never_use_word'])
    const bare = first('accessory', (i) => i.bare !== undefined)
    expect(check(bare, `${bare.bare}s`)).toEqual([])
    expect(check(bare, `${bare.bare} tray`)).toEqual(['not_bare'])
    const cheapest = first('cheapest_twin')
    expect(check(cheapest, 'laptop')).toContain('no_cheapest_word')
  })

  it('has a plain reason for every hard check', () => {
    for (const code of HARD) expect(REASONS[code], code).toBeTruthy()
  })
})

describe('house style on model-written text', () => {
  const join = (...parts: string[]) => parts.join('')

  it('catches what the root tests catch', () => {
    expect(nonUsSpelling(join('col', 'our printer'))).toBe(true)
    expect(nonUsSpelling(join('organi', 'ser tray'))).toBe(true)
    expect(nonUsSpelling(join('alumin', 'ium ladder'))).toBe(true)
    expect(styleOffenses(`27 inch${String.fromCodePoint(0x2014)}monitor`)).toEqual(['style_character'])
    expect(styleOffenses(join('weed ki', 'ller'))).toEqual(['style_harsh_verb'])
  })

  it('leaves US spelling and plain text alone', () => {
    for (const text of ['noise canceling headset', 'riser for a display', 'something to organize cables', 'gray aluminum 4 ft step ladder', 'm6 hex bolts, box of 100']) expect(styleOffenses(text), text).toEqual([])
  })
})

describe.each(['dev', 'test'] as Split[])('the written queries: %s', (split) => {
  const written = existsSync(queriesPath(split))

  it.runIf(written)('has one query per intent', () => {
    const mine = intents.filter((i) => i.split === split)
    expect(readQueryRecords(split).map((r) => r.id).sort()).toEqual(mine.map((i) => i.id).sort())
    for (const type of QUERY_TYPES) expect(mine.filter((i) => i.type === type).length).toBe(TYPE_COUNTS[type][split])
  })

  // A failure here lists ids and check codes, never a query, so the test split stays unread.
  it.runIf(written)('passes every hard check, and is flagged only for the type-shape checks', () => {
    const vocabulary = catalogVocabulary(world)
    const byId = new Map(intents.map((i) => [i.id, i]))
    const broken: string[] = []
    for (const record of readQueryRecords(split)) {
      const codes = checkQuery(byId.get(record.id) as GradedIntent, record.text, world, vocabulary)
      for (const code of codes) if (HARD.has(code)) broken.push(`${record.id} ${code}`)
      for (const flag of record.flags ?? []) if (HARD.has(flag)) broken.push(`${record.id} flagged ${flag}`)
    }
    expect(broken).toEqual([])
  })

  it.runIf(written)('gives task requests spread over the answerable types, with small quantities, the same on every call', () => {
    const total = split === 'dev' ? 5 : 40
    const requests = taskRequests(split, total)
    expect(requests.length).toBe(total)
    expect(new Set(requests.map((r) => r.id)).size).toBe(total)
    expect(requests).toEqual(taskRequests(split, total))
    const counts = taskCounts(split, total)
    for (const type of TASK_TYPES) expect(requests.filter((r) => r.type === type).length, type).toBe(counts[type])
    for (const r of requests) {
      expect(r.quantity).toBeGreaterThanOrEqual(1)
      expect(r.quantity).toBeLessThanOrEqual(5)
    }
  })
})

describe('task requests', () => {
  it('shares 40 test requests as exact 5, plural 4, synonym 7, described 9, spec 7, misspelled 4, accessory 2, cheapest 2', () => {
    expect(taskCounts('test', 40)).toEqual({ exact_name: 5, plural: 4, synonym: 7, described_need: 9, spec: 7, misspelled: 4, accessory: 2, cheapest_twin: 2 })
  })

  it('uses the query as written', () => {
    expect(requestText('laptops', 3)).toBe('Please draft a requisition for 3 of the following: laptops')
  })
})
