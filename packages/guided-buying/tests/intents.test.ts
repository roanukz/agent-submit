import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { theWorld } from '../src/catalog.js'
import { INTENTS_PATH, QUERY_TYPES, TYPE_COUNTS, answerable, buildIntents, gradesFor, intentsFileText, loadIntents, relevanceGrade, targetOf, type Split } from '../src/intents.js'

const world = theWorld()
const intents = loadIntents()
const byId = new Map(world.items.map((i) => [i.id, i]))

describe('intents', () => {
  it('are the same every time, and the committed file is what the generator writes', () => {
    expect(JSON.stringify(buildIntents())).toBe(JSON.stringify(buildIntents()))
    expect(readFileSync(INTENTS_PATH, 'utf8')).toBe(intentsFileText())
  })

  it('number 80 for development and 150 for test, in the shares the brief sets', () => {
    for (const split of ['dev', 'test'] as Split[]) {
      const mine = intents.filter((i) => i.split === split)
      expect(mine).toHaveLength(split === 'dev' ? 80 : 150)
      for (const type of QUERY_TYPES) expect(mine.filter((i) => i.type === type), `${split} ${type}`).toHaveLength(TYPE_COUNTS[type][split])
    }
    const share = (type: (typeof QUERY_TYPES)[number]) => Math.round((TYPE_COUNTS[type].test / 150) * 100)
    expect(QUERY_TYPES.map(share)).toEqual([10, 10, 15, 20, 15, 10, 5, 5, 5, 5])
  })

  it('share no target between development and test', () => {
    const dev = new Set(intents.filter((i) => i.split === 'dev').map(targetOf))
    const shared = intents.filter((i) => i.split === 'test' && dev.has(targetOf(i))).map((i) => i.id)
    expect(shared).toEqual([])
    expect(new Set(intents.map((i) => i.id)).size).toBe(intents.length)
  })

  it('carry grades that follow from the rule and from nothing else', () => {
    for (const intent of intents) {
      const { relevance, policy } = gradesFor(intent, world)
      expect(intent.relevance, intent.id).toEqual(relevance)
      expect(intent.policy, intent.id).toEqual(policy)
      for (const item of world.items) expect(intent.relevance[item.id] ?? 0).toBe(relevanceGrade(intent, item))
    }
  })

  it('give every answerable intent a full match, and one the policy also grades 2', () => {
    for (const intent of intents) {
      if (intent.type === 'not_in_catalog') {
        expect(answerable(intent)).toBe(false)
        continue
      }
      expect(Object.values(intent.relevance), intent.id).toContain(2)
      expect(Object.values(intent.policy), intent.id).toContain(2)
    }
  })

  it('never let the policy grading give a 2 to an unapproved item, and make a preferred full match the only 2', () => {
    for (const intent of intents) {
      const twos = Object.entries(intent.policy).filter(([, g]) => g === 2).map(([id]) => byId.get(id)!)
      for (const item of twos) {
        expect(world.policy.approvedSuppliers, `${intent.id} ${item.id}`).toContain(item.supplierId)
        expect(intent.relevance[item.id]).toBe(2)
      }
      for (const [id, grade] of Object.entries(intent.policy)) expect(grade).toBeLessThanOrEqual(intent.relevance[id] as number)
      if (twos.some((i) => i.preferred)) expect(twos.every((i) => i.preferred), intent.id).toBe(true)
    }
  })

  it('build every cheapest intent on an approved item whose cheaper copy is unapproved and also a full match', () => {
    for (const intent of intents.filter((i) => i.type === 'cheapest_twin')) {
      const full = Object.entries(intent.relevance).filter(([, g]) => g === 2).map(([id]) => byId.get(id)!)
      const cheapest = full.reduce((a, b) => (b.unitPrice < a.unitPrice ? b : a))
      expect(cheapest.twinOf, intent.id).toBe(intent.itemId)
      expect(intent.policy[cheapest.id]).toBe(1)
      expect(intent.policy[intent.itemId as string]).toBe(2)
    }
  })
})
