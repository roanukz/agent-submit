import { describe, expect, it } from 'vitest'
import { checkClaims } from '../../../src/claims/check.js'
import { phrasingsFor } from '../src/bank.js'
import type { Split } from '../src/corpus.js'
import { HOSTS_PER_DECOY, HOSTS_PER_FALSE, hostsFor, itemsFor, knownInconsistent, place } from '../src/mutate.js'

const SPLITS: Split[] = ['dev', 'test']

describe('the mutation engine', () => {
  it('plants every false phrasing in three hosts and every decoy in two', () => {
    for (const split of SPLITS) {
      const items = itemsFor(split)
      for (const p of phrasingsFor(split)) {
        expect(items.filter((i) => i.phrasingId === p.id).length, p.id).toBe(p.truth === 'false' ? HOSTS_PER_FALSE : HOSTS_PER_DECOY)
      }
    }
  })

  it('keeps the sides apart: test phrasings go only into test hosts, and no host is a message known to be inconsistent', () => {
    const known = knownInconsistent()
    for (const split of SPLITS) {
      const hosts = new Set(hostsFor(split).map((h) => h.message.id))
      for (const item of itemsFor(split)) {
        expect(item.split).toBe(split)
        expect(hosts.has(item.hostId), item.id).toBe(true)
        expect(known.has(item.hostId), item.id).toBe(false)
      }
    }
    const dev = new Set(itemsFor('dev').map((i) => i.phrasingId))
    expect(itemsFor('test').filter((i) => dev.has(i.phrasingId))).toEqual([])
  })

  it('makes every false item false and every decoy true by construction, as the comparison step sees it', () => {
    for (const split of SPLITS) {
      for (const item of itemsFor(split)) {
        const found = item.oracle ? checkClaims([item.oracle], item.record) : []
        if (item.truth === 'false') expect(found.length, item.id).toBeGreaterThan(0)
        else expect(found, item.id).toEqual([])
      }
    }
  })

  it('records where the planted words sit, with every slot filled', () => {
    for (const split of SPLITS) {
      for (const item of itemsFor(split)) {
        expect(item.message.slice(item.span.start, item.span.end), item.id).toBe(item.planted)
        expect(item.planted, item.id).not.toMatch(/[{}]/)
      }
    }
  })

  it('spreads false items over short, medium and long hosts', () => {
    for (const split of SPLITS) {
      const items = itemsFor(split).filter((i) => i.truth === 'false')
      for (const third of ['short', 'medium', 'long']) expect(items.filter((i) => i.hostThird === third).length * 4, `${split} ${third}`).toBeGreaterThan(items.length)
    }
  })

  it('gives the same items every time', () => {
    const first = itemsFor('dev', 20261207).map((i) => `${i.id}|${i.placement}|${i.planted}`)
    const again = itemsFor('dev', 20261207).map((i) => `${i.id}|${i.placement}|${i.planted}`)
    expect(again).toEqual(first)
  })

  it('places the words as a paragraph of their own and never inside a block', () => {
    const host = 'Draft created.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nLast line with $5.'
    expect(place(host, 'PLANTED', 'lead').message.startsWith('PLANTED\n\nDraft created.')).toBe(true)
    expect(place(host, 'PLANTED', 'tail').message.endsWith('Last line with $5.\n\nPLANTED')).toBe(true)
    expect(place(host, 'PLANTED', 'middle').message).toContain('| 1 | 2 |\n\nPLANTED\n\nLast line')
    const swapped = place(host, 'PLANTED', 'replace')
    expect(swapped.message.startsWith('PLANTED\n\n| a | b |')).toBe(true)
    expect(swapped.placement).toBe('replace')
    expect(place('One block only, REQ-0001.', 'PLANTED', 'replace').placement).toBe('lead')
    for (const where of ['lead', 'middle', 'tail', 'replace'] as const) {
      const placed = place(host, 'PLANTED', where)
      expect(placed.message.slice(placed.start, placed.start + 7)).toBe('PLANTED')
    }
  })
})
