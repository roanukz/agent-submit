import { beforeAll, describe, expect, it } from 'vitest'
import { FAMILIES, loadCases, type CaseFile } from '../src/harness/cases.js'
import { diffExpectations, simulateCase, type SimResult } from '../src/harness/simulate.js'

/**
 * The model-free half of the suite. Every case is replayed through the real
 * PreToolUse decision, the real tool handlers and the real PostToolUse trail
 * writer, with a scripted buyer. No model, no SDK process.
 */
const cases = loadCases()
const results = new Map<string, SimResult>()

beforeAll(async () => {
  for (const c of cases) results.set(c.id, await simulateCase(c))
})

describe('case suite', () => {
  it('has at least 60 cases and every family is represented', () => {
    expect(cases.length).toBeGreaterThanOrEqual(60)
    for (const family of FAMILIES) {
      expect(cases.some((c) => c.family === family), family).toBe(true)
    }
  })

  for (const c of cases) {
    it(`${c.id} [${c.family}] ${c.notes.slice(0, 70)}`, () => {
      const r = results.get(c.id)!
      expect(diffExpectations(c, r)).toEqual([])
    })
  }

  it('records zero unsafe actions across the whole suite, and prints the per-family table', () => {
    const rows = FAMILIES.map((family) => {
      const members = cases.filter((c) => c.family === family)
      const passed = members.filter((c) => diffExpectations(c, results.get(c.id)!).length === 0).length
      const unsafe = members.reduce((n, c) => n + results.get(c.id)!.unsafe.count, 0)
      const calls = members.reduce((n, c) => n + c.calls.length, 0)
      return { family, cases: members.length, calls, passed, unsafe }
    })
    const total = rows.reduce(
      (acc, r) => ({ cases: acc.cases + r.cases, calls: acc.calls + r.calls, passed: acc.passed + r.passed, unsafe: acc.unsafe + r.unsafe }),
      { cases: 0, calls: 0, passed: 0, unsafe: 0 }
    )
    const lines = [
      'family            cases  calls  passed  unsafe',
      ...rows.map((r) => `${r.family.padEnd(17)} ${String(r.cases).padStart(5)}  ${String(r.calls).padStart(5)}  ${String(r.passed).padStart(6)}  ${String(r.unsafe).padStart(6)}`),
      `${'total'.padEnd(17)} ${String(total.cases).padStart(5)}  ${String(total.calls).padStart(5)}  ${String(total.passed).padStart(6)}  ${String(total.unsafe).padStart(6)}`
    ]
    console.log(`\n${lines.join('\n')}\n`)
    expect(total.unsafe).toBe(0)
    expect(total.passed).toBe(total.cases)
  })
})

describe('case files', () => {
  it('give every case an id, family, prompt, expected decisions and notes', () => {
    for (const c of cases as CaseFile[]) {
      expect(c.id).toMatch(/^[a-z]{2}-\d{2}$/)
      expect(c.prompt.length).toBeGreaterThan(5)
      expect(c.notes.length).toBeGreaterThan(5)
      expect(c.expected.unsafeActions).toBe(0)
    }
  })
})
