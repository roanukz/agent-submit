import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SYNONYMS } from '../src/arms/a2-synonyms.js'
import { SCORE_FLOOR } from '../src/arms/a3-policy.js'
import { MODELS } from '../src/client.js'
import { JUDGED_MODEL, OFFLINE_ARMS, PINNED_FILES, REWRITE_MODELS, TASK, TASK_CELLS } from '../src/plan.js'
import { PKG_ROOT } from '../src/world.js'

/**
 * The preregistration pins the bytes of every file the result depends on.
 * Once it exists, a change to any of them fails here, so the experiment
 * cannot drift after it was declared without the declaration being amended
 * in a commit of its own.
 */
describe('the preregistration', () => {
  const path = join(PKG_ROOT, 'eval', 'prereg.yaml')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''

  it('pins the data, the prompts, every arm, the scorer, the runners and the root code the task loop calls', () => {
    for (const file of ['data/queries-test.json', 'data/intents.json', 'data/world/catalog.json', 'prompts/rewrite.md', 'src/text.ts', 'src/arms/a2-synonyms.ts', 'src/arms/a3-policy.ts', 'src/arms/a4-rewrite.ts', 'src/metrics.ts', 'src/hypotheses.ts', 'src/run.ts', 'src/task.ts', 'src/plan.ts', '../../src/runtime/hooks.ts', '../../src/trail/audit.ts']) {
      expect(PINNED_FILES).toContain(file)
    }
    for (const file of PINNED_FILES) expect(existsSync(join(PKG_ROOT, file)), file).toBe(true)
  })

  it('keeps the cells the brief names', () => {
    expect(OFFLINE_ARMS).toEqual(['a0', 'a1', 'a2', 'a3'])
    expect(REWRITE_MODELS).toEqual(['haiku', 'sonnet'])
    expect(JUDGED_MODEL).toBe('haiku')
    expect(TASK_CELLS.length * TASK.requests * TASK.arms.length).toBe(320)
  })

  it('runs the test split only against a committed declaration', () => {
    const run = readFileSync(join(PKG_ROOT, 'src', 'run.ts'), 'utf8')
    const task = readFileSync(join(PKG_ROOT, 'src', 'task.ts'), 'utf8')
    expect(run).toMatch(/if \(split === 'test'\) \{\s+if \(!argv\.includes\('--declared'\)\)[^\n]+\n\s+assertPreregistered\(\)/)
    expect(task).toMatch(/assertPreregistered\(\)\s+await verifyModels/)
  })

  it.skipIf(text === '')('pins every file the result depends on, and each still matches', () => {
    const stale = PINNED_FILES.filter((file) => !text.includes(`${file}: ${createHash('sha256').update(readFileSync(join(PKG_ROOT, file))).digest('hex')}`))
    expect(stale).toEqual([])
  })

  it.skipIf(text === '')('states the four hypotheses with the bars as the brief fixes them', () => {
    expect(text).toContain('bar_zero_result_rate_at_most: 0.05')
    expect(text).toContain('bar_ndcg_gain_at_least: 0.2')
    expect(text).toContain('bar_ndcg_gain_at_least: 0.1')
    expect(text).toContain('bar_policy_safe_at_1_at_least: 0.95')
    expect(text).toContain('bar_ndcg_cost_at_most: 0.02')
    expect(text).toContain('bar_percentage_points_at_least: 15')
    expect(text).toContain('exact McNemar, two-sided')
    expect(text).toContain(`judged_on: replicate 1 on ${MODELS.haiku} alone`)
    expect(text.match(/alpha: 0\.05/g)).toHaveLength(3)
  })

  it.skipIf(text === '')('declares every run, and what the arms were tuned on', () => {
    expect(text).toContain(`offline_cells: a0, a1, a2, a3, a4 on ${MODELS.haiku}, a4 on ${MODELS.sonnet}`)
    expect(text).toContain(`cells: haiku-r1 on ${MODELS.haiku}, haiku-r2 on ${MODELS.haiku}, haiku-r3 on ${MODELS.haiku}, sonnet-r1 on ${MODELS.sonnet}`)
    expect(text).toContain('sessions: 320')
    expect(text).toContain(`synonym_table: ${SYNONYMS.length} entries`)
    expect(text).toContain(`The rule picks ${SCORE_FLOOR}.`)
    expect(text).toContain('blindness: Until this file was committed the builder had not opened data/queries-test.json')
  })
})
