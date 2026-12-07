import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RESULTS_DIR } from '../src/data.js'
import { BARS } from '../src/hypotheses.js'
import { declaredCells } from '../src/plan.js'
import { build, markdown } from '../src/report.js'
import { loadRun } from '../src/results.js'
import { SCALE_BARS } from '../src/scale/hypotheses.js'
import { SCALE_LADDER, judgedCells } from '../src/scale/plan.js'
import { loadScaleRun } from '../src/scale/results.js'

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

/**
 * Experiment 2 sits under its own key and never rewrites experiment 1. These
 * checks skip until the scale run is recorded.
 */
const scaleRecorded = recorded && judgedCells().every((c) => loadScaleRun(c.size, c.arm, c.model) !== null) && 'experiment2' in (JSON.parse(readFileSync(join(RESULTS_DIR, 'numbers.json'), 'utf8')) as object)

describe.skipIf(!scaleRecorded)('experiment 2 in the committed report', () => {
  const onDisk = scaleRecorded ? (JSON.parse(readFileSync(join(RESULTS_DIR, 'numbers.json'), 'utf8')) as ReturnType<typeof build>['numbers']) : null
  const e2 = onDisk?.experiment2 as NonNullable<ReturnType<typeof build>['numbers']['experiment2']>

  it('is labeled as experiment 2 and as chosen after seeing the results of experiment 1', () => {
    expect(e2.chosenAfterSeeingExperiment1).toBe(true)
    expect(e2.note).toContain("chosen after seeing experiment 1's results")
    expect(readFileSync(join(RESULTS_DIR, 'results.md'), 'utf8')).toContain("This experiment was chosen after seeing experiment 1's results.")
  })

  it('records every judged cell in full: twelve contracts each, one run', () => {
    for (const cell of judgedCells()) expect(loadScaleRun(cell.size, cell.arm, cell.model)?.contracts.length, `${cell.arm} at ${cell.size}`).toBe(12)
  })

  it('reuses experiment 1 for the S row and does not run it again', () => {
    expect(e2.arms.S.pipeline.score).toEqual(onDisk?.arms.pipeline.score)
    expect(e2.arms.S.whole.score).toEqual(onDisk?.arms.singleshot.score)
    expect(e2.arms.S.chunked).toBeNull()
  })

  it('judges each scale hypothesis by its bar and nothing else', () => {
    const h = e2.hypotheses
    const met = (x: typeof h.S1.atM) => (x.dollarRecall.value ?? 0) >= SCALE_BARS.s1DollarRecall && (x.falseFlagRate.rate ?? 1) <= SCALE_BARS.s1FalseFlagRate
    expect(h.S1.pass).toBe(met(h.S1.atM) && met(h.S1.atL))
    expect(h.S2.pass).toBe(h.S2.pipelineOnly > h.S2.otherOnly && h.S2.p < SCALE_BARS.alpha)
    expect(h.S3.pass).toBe(h.S3.pipelineOnly > h.S3.otherOnly && h.S3.p < SCALE_BARS.alpha)
  })

  it('leaves the verdicts of experiment 1 as they were recorded, the failure of H2 included', () => {
    expect([onDisk?.hypotheses.H1.pass, onDisk?.hypotheses.H2.pass, onDisk?.hypotheses.H3.pass, onDisk?.hypotheses.H4.pass]).toEqual([true, false, true, true])
    expect(onDisk?.hypotheses.H2).toMatchObject({ pipelineCaught: 123, singleShotCaught: 123, pipelineOnly: 0, singleShotOnly: 0, p: 1 })
  })

  it('keeps the ceiling equal to the truth at both scale sizes', () => {
    for (const size of ['M', 'L'] as const) {
      const c = e2.arms[size].ceiling.score
      expect(c.overall.count.k, size).toBe(c.overall.count.n)
      expect(c.falseFlags.all.k, size).toBe(0)
      expect(c.gaps.zeroClaimed.k, size).toBe(c.gaps.zeroClaimed.n)
    }
  })

  it('applies the Opus rule as declared: the reader on Opus ran only if the two Opus cells were estimated at 15 USD or less', () => {
    expect(e2.opusDecision).not.toBeNull()
    expect(e2.opusDecision?.dropOpusWholeContractReader).toBe((e2.opusDecision?.estimatedOpusPairUsd ?? 0) > (e2.opusDecision?.limitUsd ?? 0))
    expect(loadScaleRun('L', 'whole', 'opus') === null).toBe(e2.opusDecision?.dropOpusWholeContractReader)
  })

  it('records every ladder cell in full, but for the one the Opus rule dropped', () => {
    for (const cell of SCALE_LADDER) {
      const run = loadScaleRun(cell.size, cell.arm, cell.model)
      const dropped = cell.model === 'opus' && cell.arm === 'whole' && e2.opusDecision?.dropOpusWholeContractReader === true
      if (dropped) expect(run, `${cell.arm} on ${cell.model}`).toBeNull()
      else expect(run?.contracts.length, `${cell.arm} on ${cell.model}`).toBe(12)
      expect(e2.ladder[cell.model]?.[cell.arm as 'pipeline' | 'whole'] === null, `${cell.arm} on ${cell.model}`).toBe(dropped)
    }
  })

  it('stays under the stop line of the raised budget', () => {
    expect(onDisk?.spend.stopAtUsd).toBe(50)
    expect(onDisk?.spend.capUsd).toBe(60)
    expect(onDisk?.spend.totalUsd).toBeLessThan(50)
  })
})
