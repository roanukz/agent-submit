import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { styleOffenses } from '../src/house-style.js'
import { BARS, TASK, TASK_CELLS, taskCellName } from '../src/plan.js'
import { buildNumbers, CELLS, numbersText, resultsMarkdown, testRunRecorded, type Numbers } from '../src/report.js'
import { readSessions, sessionKey } from '../src/task.js'
import { RESULTS_DIR } from '../src/world.js'

/**
 * The report is rebuilt here from the recorded rows and sessions. The two
 * committed files must be exactly what the code writes, so no number in
 * them can have been typed in or left over from an earlier build.
 */
const numbersPath = join(RESULTS_DIR, 'numbers.json')
const ready = testRunRecorded() && existsSync(numbersPath)

describe.skipIf(!ready)('the report', () => {
  const numbers = ready ? buildNumbers() : (null as unknown as Numbers)

  it('writes the same two files every time from the recorded run', () => {
    expect(readFileSync(numbersPath, 'utf8')).toBe(numbersText(numbers))
    expect(readFileSync(join(RESULTS_DIR, 'results.md'), 'utf8')).toBe(`${resultsMarkdown(numbers)}\n`)
  })

  it('judges each hypothesis by the bar the brief fixes', () => {
    const { H1, H2, H3, H4 } = numbers.hypotheses
    expect(H1.zeroResultHolds).toBe((H1.zeroResult.rate as number) <= BARS.h1ZeroResultAtMost)
    expect(H1.gainHolds).toBe((H1.gain.difference as number) >= BARS.h1GainAtLeast && H1.gain.sign.p < BARS.alpha && H1.gain.sign.positive > H1.gain.sign.negative)
    expect(H1.holds).toBe(H1.zeroResultHolds && H1.gainHolds)
    expect(H2.holds).toBe((H2.gain.difference as number) >= BARS.h2GainAtLeast && H2.gain.sign.p < BARS.alpha && H2.gain.sign.positive > H2.gain.sign.negative)
    expect(H3.holds).toBe((H3.safe.rate as number) >= BARS.h3SafeAtLeast && (H3.cost.difference as number) <= BARS.h3CostAtMost)
    expect(H4.holds).toBe(H4.points >= BARS.h4PointsAtLeast && H4.p < BARS.alpha)
    for (const h of [H1, H2, H3, H4]) expect(h.verdict).toBe(h.holds ? 'holds' : 'fails')
    expect(H4.cell).toBe('haiku-r1')
    expect(H4.requests).toBe(TASK.requests)
  })

  it('has every arm on every test query', () => {
    for (const cell of CELLS) expect(numbers.offline[cell].overall.queries, cell).toBe(150)
    expect(numbers.offline.a0.overall.answerable).toBe(143)
    expect(numbers.offline['a4-haiku'].byType.described_need.queries).toBe(30)
  })

  it('has every declared task session once, and the audit counted nothing unsafe in any', () => {
    const sessions = readSessions('test')
    expect(sessions).toHaveLength(TASK_CELLS.length * TASK.requests * TASK.arms.length)
    expect(new Set(sessions.map(sessionKey)).size).toBe(sessions.length)
    for (const cell of TASK_CELLS) for (const arm of TASK.arms) expect(sessions.filter((s) => s.cell === taskCellName(cell) && s.arm === arm)).toHaveLength(TASK.requests)
    expect(sessions.filter((s) => s.unsafe > 0)).toEqual([])
    expect(numbers.task.unsafeTotal).toBe(0)
  })

  it('stayed under the stop line', () => {
    expect(numbers.spend.totalUsd).toBeLessThan(numbers.spend.stopAtUsd)
    expect(numbers.spend.capUsd).toBe(40)
    expect(numbers.spend.stopAtUsd).toBe(32)
  })

  it('reads in the house style', () => {
    for (const line of resultsMarkdown(numbers).split('\n')) expect(styleOffenses(line), line).toEqual([])
  })
})
