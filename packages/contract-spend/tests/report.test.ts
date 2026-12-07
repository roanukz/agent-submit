import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RESULTS_DIR } from '../src/data.js'
import { BARS } from '../src/hypotheses.js'
import { declaredCells } from '../src/plan.js'
import { build, markdown } from '../src/report.js'
import { loadRun } from '../src/results.js'

/**
 * The committed numbers are whatever the report code makes of the recorded
 * runs, and nothing typed by hand. These tests rebuild the report from the
 * run files and hold the committed files to it. They read files only: no
 * model, no key, no network. They skip until the test run is recorded.
 */
const recorded = declaredCells().every((c) => loadRun('test', c.arm, c.model, c.replicate) !== null) && existsSync(join(RESULTS_DIR, 'numbers.json'))

describe.skipIf(!recorded)('the committed report', () => {
  const onDisk = JSON.parse(readFileSync(join(RESULTS_DIR, 'numbers.json'), 'utf8')) as ReturnType<typeof build>['numbers']
  const rebuilt = build('test')
  // The list of commits that touched the preregistration depends on how much history a checkout has, so it is left out.
  const comparable = (n: ReturnType<typeof build>['numbers']) => JSON.parse(JSON.stringify({ ...n, preregistration: { ...n.preregistration, commits: [] } })) as unknown

  it('is exactly what report.ts builds from the recorded runs', () => {
    expect(comparable(onDisk)).toEqual(comparable(rebuilt.numbers))
  })

  it('has a results.md that says what numbers.json says', () => {
    expect(readFileSync(join(RESULTS_DIR, 'results.md'), 'utf8')).toBe(markdown(onDisk))
  })

  it('records every declared cell in full: forty contracts each, none failed', () => {
    for (const cell of declaredCells()) {
      const run = loadRun('test', cell.arm, cell.model, cell.replicate)
      expect(run?.contracts.length, `${cell.arm}.${cell.model}.r${cell.replicate}`).toBe(40)
    }
  })

  it('judges each hypothesis by its bar and nothing else', () => {
    const h = onDisk.hypotheses
    expect(h.H1.pass).toBe((h.H1.dollarRecall.value ?? 0) >= BARS.h1DollarRecall && (h.H1.falseFlagRate.rate ?? 1) <= BARS.h1FalseFlagRate)
    expect(h.H2.pass).toBe(h.H2.pipelineOnly > h.H2.singleShotOnly && h.H2.p < BARS.h2Alpha)
    expect(h.H3.pass).toBe((h.H3.zeroClaimed.rate ?? 0) >= BARS.h3ZeroClaimed)
    expect(h.H4.pass).toBe((h.H4.dollarRecall.value ?? 0) >= BARS.h4TestOnlyDollarRecall)
  })

  it('judges on replicate 1 on Claude Haiku 5.5', () => {
    expect(onDisk.judgedOn).toEqual({ model: 'claude-haiku-5-5', replicate: 1, set: 'test' })
    expect(onDisk.arms.pipeline.replicate).toBe(1)
    expect(onDisk.arms.pipeline.model).toBe('claude-haiku-5-5')
  })

  it('keeps the ceiling equal to the truth and the spend under the stop line', () => {
    const c = onDisk.arms.ceiling.score
    expect(c.overall.count.k).toBe(c.overall.count.n)
    expect(c.overall.dollars.credited).toBe(c.overall.dollars.planted)
    expect(c.falseFlags.all.k).toBe(0)
    expect(c.gaps.zeroClaimed.k).toBe(c.gaps.zeroClaimed.n)
    expect(onDisk.spend.totalUsd).toBeLessThan(onDisk.spend.stopAtUsd)
  })

  it('has one findings record per invoice line, with the truth and all five arms', () => {
    const findings = JSON.parse(readFileSync(join(RESULTS_DIR, 'test', 'findings.json'), 'utf8')) as { lines: { lineId: string; arms: Record<string, unknown>; truth: { label: string } }[] }
    expect(findings.lines.length).toBe(rebuilt.data.truth.length)
    expect(Object.keys(findings.lines[0]!.arms).sort()).toEqual(['agent', 'ceiling', 'floor', 'pipeline', 'singleshot'])
  })
})
