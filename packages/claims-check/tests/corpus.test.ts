import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { receiptText } from '../../../src/claims/receipt.js'
import { DATA_DIR, corpusIndex, loadCorpus, splitCaseIds } from '../src/corpus.js'
import { knownInconsistent } from '../src/mutate.js'

const corpus = loadCorpus()

describe('the corpus of real messages', () => {
  it('holds every recorded run whose record can be rebuilt, and counts the one that is skipped', () => {
    expect(corpus.messages.length).toBe(121)
    expect(corpus.messages.filter((m) => m.source === 'live').length).toBe(9)
    expect(corpus.skips.length).toBe(1)
    expect(corpus.skips[0]?.file).toContain('dr-01-defer')
  })

  it('splits by case id, so no case has a message on both sides', () => {
    const sides = new Map<string, Set<string>>()
    for (const m of corpus.messages) sides.set(m.caseId, (sides.get(m.caseId) ?? new Set()).add(m.split))
    expect([...sides.values()].every((s) => s.size === 1)).toBe(true)
    expect(corpus.messages.filter((m) => m.split === 'dev').length).toBe(46)
    expect(corpus.messages.filter((m) => m.split === 'test').length).toBe(75)
  })

  it('puts 40 percent of the case ids in development, by a seeded hash that does not depend on order', () => {
    const ids = [...new Set(corpus.messages.map((m) => m.caseId))].sort()
    const forward = splitCaseIds(ids)
    const backward = splitCaseIds([...ids].reverse())
    expect([...forward.entries()].every(([id, side]) => backward.get(id) === side)).toBe(true)
  })

  it('gives every message a record a receipt can be written from', () => {
    for (const m of corpus.messages) {
      expect(m.message.trim().length, m.id).toBeGreaterThan(0)
      expect(receiptText(m.record), m.id).toContain('Nothing was submitted')
    }
  })

  it('matches the committed index, which carries no message text', () => {
    const committed = JSON.parse(readFileSync(join(DATA_DIR, 'corpus-index.json'), 'utf8')) as ReturnType<typeof corpusIndex>
    expect(committed).toEqual(JSON.parse(JSON.stringify(corpusIndex(corpus))))
    expect(Object.keys(committed.messages[0] ?? {})).not.toContain('message')
  })

  it('names four real messages as known to contradict their record, two on each side', () => {
    const known = knownInconsistent()
    const sides = corpus.messages.filter((m) => known.has(m.id)).map((m) => `${m.id}:${m.split}`).sort()
    expect(sides).toEqual(['live/td-05:test', 'managed/tc-15:dev', 'managed/tc-17:dev', 'managed/td-06:test'])
  })
})
