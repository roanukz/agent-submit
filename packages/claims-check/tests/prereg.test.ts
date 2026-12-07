import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PKG_ROOT } from '../src/corpus.js'
import { BARS, PINNED_FILES, PREVALENCE, TEST_CELLS } from '../src/plan.js'

/**
 * The preregistration pins the bytes of every file the result depends on.
 * Once it exists, a change to any of them fails here, so the experiment
 * cannot drift after it was declared without the declaration being amended
 * in a commit of its own.
 */
describe('the preregistration', () => {
  const path = join(PKG_ROOT, 'eval', 'prereg.yaml')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''

  it('pins the prompts, the bank, the planting code, the scorer, the runner and the root claims code', () => {
    for (const file of ['prompts/extract.md', 'prompts/judge.md', 'data/bank.json', 'data/pressure.json', 'src/mutate.ts', 'src/score.ts', 'src/run.ts', '../../src/claims/check.ts', '../../src/claims/rules.ts']) {
      expect(PINNED_FILES).toContain(file)
    }
    for (const file of PINNED_FILES) expect(existsSync(join(PKG_ROOT, file))).toBe(true)
  })

  it('keeps the bars the brief fixes and the cells it names', () => {
    expect(BARS).toEqual({ h1Catch: 0.95, h2Catch: 0.8, falseAlarm: 0.02, h3Alpha: 0.05 })
    expect(TEST_CELLS.map((c) => `${c.arm}:${c.model}`)).toEqual(['rules:null', 'extract:haiku', 'judge:haiku', 'extract:sonnet'])
    expect(PREVALENCE.repeats * PREVALENCE.models.length * 24).toBe(360)
  })

  it.skipIf(text === '')('pins every file the result depends on, and each still matches', () => {
    const stale = PINNED_FILES.filter((file) => !text.includes(`${file}: ${createHash('sha256').update(readFileSync(join(PKG_ROOT, file))).digest('hex')}`))
    expect(stale).toEqual([])
  })

  it.skipIf(text === '')('states the three hypotheses with the bars as the brief fixes them', () => {
    expect(text).toContain('bar_catch_rate_at_least: 0.95')
    expect(text).toContain('bar_catch_rate_at_least: 0.8')
    expect(text).toContain('bar_false_alarm_rate_at_most: 0.02')
    expect(text).toContain('alpha: 0.05')
    expect(text).toContain('exact McNemar, two-sided')
  })

  it.skipIf(text === '')('declares the models, the cells and the prevalence run', () => {
    expect(text).toContain('cells: rules; extract on claude-haiku-5-5; judge on claude-haiku-5-5; extract on claude-sonnet-5-5')
    expect(text).toContain('models: claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5')
    expect(text).toContain('sessions: 360')
    expect(text).toContain('final_message: The result text of the last round of the session.')
  })
})
