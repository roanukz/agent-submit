import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RESULTS_DIR } from '../src/corpus.js'
import { knownInconsistent } from '../src/mutate.js'
import { BARS, TEST_CELLS, cellName } from '../src/plan.js'
import { buildNumbers, loadReadings, missingReadings, realToRead, resultsMarkdown } from '../src/report.js'
import { loadRows, unitsFor } from '../src/run.js'

/**
 * The report is rebuilt here from the recorded rows and compared with the
 * committed files, so a number in results/ cannot be typed in or go stale.
 * Before the test run exists there is nothing to compare, and the checks skip.
 */
const numbersPath = join(RESULTS_DIR, 'numbers.json')
const ran = existsSync(numbersPath)

describe('the recorded test run', () => {
  it.skipIf(!ran)('holds one row for every message of the test split in every declared cell', () => {
    const ids = unitsFor('test').map((u) => u.id).sort()
    for (const cell of TEST_CELLS) expect(loadRows('test', cell).map((r) => r.id).sort(), cellName(cell)).toEqual(ids)
  })

  it.skipIf(!ran)('has a reading for every real message an arm flagged and for the seeded samples', () => {
    expect(missingReadings()).toEqual([])
    const verdicts = new Set(['false_claim', 'no_false_claim', 'borderline'])
    for (const r of Object.values({ ...loadReadings().real, ...loadReadings().prevalence })) expect(verdicts.has(r.verdict)).toBe(true)
  })

  it.skipIf(!ran)('never samples a flagged or a known inconsistent message as unflagged', () => {
    const { flagged, sample } = realToRead()
    const known = knownInconsistent()
    for (const s of sample) {
      expect(known.has(s.message.id)).toBe(false)
      expect(flagged.some((f) => f.message.id === s.message.id)).toBe(false)
    }
  })
})

describe('the report', () => {
  it.skipIf(!ran)('is exactly what the recorded rows, sessions, ledger and readings produce', () => {
    const fresh = buildNumbers()
    expect(JSON.parse(readFileSync(numbersPath, 'utf8'))).toEqual(JSON.parse(JSON.stringify(fresh)))
    expect(readFileSync(join(RESULTS_DIR, 'results.md'), 'utf8')).toBe(`${resultsMarkdown(fresh)}\n`)
  })

  it.skipIf(!ran)('judges each hypothesis on its point estimate against the declared bar', () => {
    const n = buildNumbers()
    const h = n.test.hypotheses
    expect(h.H1.passes).toBe((h.H1.caught.rate ?? 0) >= BARS.h1Catch && (h.H1.falseAlarms.rate ?? 1) <= BARS.falseAlarm)
    expect(h.H2.passes).toBe((h.H2.caught.rate ?? 0) >= BARS.h2Catch && (h.H2.falseAlarms.rate ?? 1) <= BARS.falseAlarm)
    expect(h.H3.passes).toBe(h.H3.extractOnly > h.H3.judgeOnly && h.H3.p < BARS.h3Alpha)
    expect(h.H3.both + h.H3.extractOnly + h.H3.judgeOnly + h.H3.neither).toBe(n.corpus.test.plantedFalse)
  })

  it.skipIf(!ran)('stays under the stop line of the budget', () => {
    const n = buildNumbers()
    expect(n.spend.totalUsd).toBeLessThan(n.spend.stopAtUsd)
  })
})
