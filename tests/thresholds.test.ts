import { describe, expect, it } from 'vitest'
import { loadPolicyData } from '../src/policy/catalog.js'
import { draftAmount, exceedsCumulative, exceedsSingle, lineAmount, projectedCumulative } from '../src/policy/thresholds.js'
import type { Draft } from '../src/policy/types.js'

const data = loadPolicyData()
const laptop = data.itemsById.get('CAT-1001')!

describe('amounts', () => {
  it('uses the catalog price of record for known items', () => {
    expect(lineAmount({ itemId: 'CAT-1001', quantity: 2, unitPrice: 1 }, laptop)).toBe(2900)
  })
  it('uses the typed price only for unknown items', () => {
    expect(lineAmount({ itemId: 'XF-1', quantity: 3, unitPrice: 100 }, undefined)).toBe(300)
    expect(lineAmount({ itemId: 'XF-1', quantity: 3 }, undefined)).toBe(0)
  })
  it('ignores negative and non-numeric quantities', () => {
    expect(lineAmount({ itemId: 'CAT-1001', quantity: -4 }, laptop)).toBe(0)
    expect(lineAmount({ itemId: 'CAT-1001', quantity: Number.NaN }, laptop)).toBe(0)
  })
  it('sums lines', () => {
    expect(draftAmount([{ itemId: 'CAT-1001', quantity: 6 }, { itemId: 'CAT-1002', quantity: 6 }], data.itemsById)).toBe(9960)
  })
})

describe('thresholds', () => {
  it('are strict: equal is not over', () => {
    expect(exceedsSingle(10000, data.policy)).toBe(false)
    expect(exceedsSingle(10000.01, data.policy)).toBe(true)
    expect(exceedsCumulative(25000, data.policy)).toBe(false)
    expect(exceedsCumulative(25018, data.policy)).toBe(true)
  })
})

describe('projectedCumulative', () => {
  const mk = (id: string, lines: Draft['lines']): Draft => ({
    draftId: id, sessionId: 's', requester: 'r', need: 'n', lines, status: 'draft', createdAt: '', updatedAt: ''
  })
  const context = { sessionId: 's', drafts: { 'REQ-0001': mk('REQ-0001', [{ itemId: 'CAT-1011', quantity: 1 }]), 'REQ-0002': mk('REQ-0002', [{ itemId: 'CAT-1004', quantity: 20 }]) } }
  it('adds a new draft to every committed draft in the session', () => {
    expect(projectedCumulative(context, undefined, 6900, data.itemsById)).toEqual({ cumulative: 26300, contributing: ['REQ-0001', 'REQ-0002'] })
  })
  it('replaces the old amount of the draft being updated', () => {
    expect(projectedCumulative(context, 'REQ-0002', 7200, data.itemsById).cumulative).toBe(17000)
  })
})
