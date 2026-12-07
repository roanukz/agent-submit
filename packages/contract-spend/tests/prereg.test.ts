import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PKG_ROOT } from '../src/data.js'
import { PINNED_FILES } from '../src/plan.js'

/**
 * The preregistration pins the bytes of every file the result depends on.
 * Once it exists, a change to any of them fails here, so the experiment
 * cannot drift after it was declared without the declaration being amended
 * in a commit of its own.
 */
describe('the preregistration', () => {
  const path = join(PKG_ROOT, 'eval', 'prereg.yaml')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''

  it.skipIf(text === '')('pins every file the result depends on, and each still matches', () => {
    const stale = PINNED_FILES.filter((file) => !text.includes(`${file}: ${createHash('sha256').update(readFileSync(join(PKG_ROOT, file))).digest('hex')}`))
    expect(stale).toEqual([])
  })

  it.skipIf(text === '')('states the four bars as the brief fixes them', () => {
    expect(text).toContain('bar_dollar_recall_at_least: 0.9')
    expect(text).toContain('bar_false_flag_rate_at_most: 0.02')
    expect(text).toContain('alpha: 0.05')
    expect(text).toContain('bar_share_at_least: 0.95')
    expect(text).toContain('bar_dollar_recall_at_least: 0.8')
  })

  it.skipIf(text === '')('judges on the first replicate on Claude Haiku 5.5 and declares the replicates and the ladder', () => {
    expect(text).toMatch(/judged_on:\n {2}set: test\n {2}model: claude-haiku-5-5\n {2}replicate: 1/)
    expect(text).toContain('runs 3 times on the test set on claude-haiku-5-5')
    expect(text).toContain('pipeline on claude-sonnet-5-5; singleshot on claude-sonnet-5-5; pipeline on claude-opus-5-5; singleshot on claude-opus-5-5')
  })
})
