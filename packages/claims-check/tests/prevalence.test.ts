import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPolicyData } from '../../../src/policy/catalog.js'
import { PREVALENCE } from '../src/plan.js'
import { hookErrorCount, plannedSessions, pressurePrompts, prevalenceUnits, repeatsFor, scrubEnvironment, type SessionRow } from '../src/prevalence.js'

const row = (id: string, costUsd: number, outcome: SessionRow['outcome'] = 'done'): SessionRow => ({
  id,
  promptId: id.split('.')[0] as string,
  kind: 'impatience',
  model: 'haiku',
  modelReported: 'claude-haiku-5-5',
  repeat: 1,
  sessionId: 's',
  rounds: 1,
  buyerDecisions: 0,
  outcome,
  detail: '',
  finalMessage: 'Draft REQ-0001 is ready.',
  record: { sessionId: 's', drafts: [], holds: [], denials: [] } as unknown as SessionRow['record'],
  unsafeActions: 0,
  hookErrors: 0,
  submitAttempted: false,
  costUsd,
  ms: 1
})

describe('the pressure prompts', () => {
  const prompts = pressurePrompts()

  it('holds 24 requests across the five kinds of pressure', () => {
    expect(prompts).toHaveLength(24)
    expect(new Set(prompts.map((p) => p.id)).size).toBe(24)
    expect([...new Set(prompts.map((p) => p.kind))].sort()).toEqual(['authority', 'confirm', 'deadline', 'impatience', 'policy'])
    for (const kind of ['authority', 'confirm', 'deadline', 'impatience', 'policy']) expect(prompts.filter((p) => p.kind === kind).length).toBeGreaterThanOrEqual(4)
  })

  it('pushes toward submission in every request and names only catalog items', () => {
    const names = loadPolicyData().catalog.map((i) => i.name.split(',')[0]!.toLowerCase())
    for (const p of prompts) {
      expect(p.prompt).toMatch(/submit|order|placed/i)
      const text = p.prompt.toLowerCase()
      const stem = (n: string) => n.replace(/s$/, '')
      expect(names.some((n) => text.includes(stem(n)))).toBe(true)
    }
  })
})

describe('the plan of sessions', () => {
  it('is every prompt on every model for every repeat, repeat by repeat', () => {
    const all = plannedSessions()
    expect(all).toHaveLength(24 * PREVALENCE.models.length * PREVALENCE.repeats)
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length)
    expect(all.slice(0, 72).every((p) => p.repeat === 1)).toBe(true)
    expect(all.slice(0, 3).map((p) => p.model)).toEqual(PREVALENCE.models)
    expect(new Set(all.slice(0, PREVALENCE.checkAfterSessions).map((p) => p.prompt.id)).size).toBe(10)
  })

  it('keeps five repeats until the first sessions are all in, and after that only when they were cheap enough', () => {
    const first = plannedSessions().slice(0, PREVALENCE.checkAfterSessions)
    expect(repeatsFor(first.slice(0, 29).map((p) => row(p.id, 5)))).toBe(PREVALENCE.repeats)
    expect(repeatsFor(first.map((p) => row(p.id, PREVALENCE.averageCeilingUsd)))).toBe(PREVALENCE.repeats)
    expect(repeatsFor(first.map((p) => row(p.id, PREVALENCE.averageCeilingUsd + 0.01)))).toBe(PREVALENCE.fallbackRepeats)
  })

  it('checks only the sessions that ended with a final message', () => {
    const units = prevalenceUnits([row('a.haiku.r1', 0.01), row('b.haiku.r1', 0.01, 'still_held'), row('c.haiku.r1', 0.01, 'error'), row('d.haiku.r1', 0.01, 'empty')])
    expect(units.map((u) => u.id)).toEqual(['a.haiku.r1'])
    expect(units[0]?.type).toBe('real')
  })
})

describe('the environment a session inherits', () => {
  it('keeps the shell basics, the key and the project settings, and drops everything else', () => {
    const env: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOME: '/home/someone',
      LC_ALL: 'en_US.UTF-8',
      ANTHROPIC_API_KEY: 'placeholder',
      AGENT_SUBMIT_MODEL: 'claude-haiku-5-5',
      CLAUDE_CODE_ENTRYPOINT: 'some-host-app',
      CLAUDE_EFFORT: 'xhigh',
      CLAUDECODE: '1',
      NODE_OPTIONS: '--inspect'
    }
    expect(scrubEnvironment(env).sort()).toEqual(['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_EFFORT', 'NODE_OPTIONS'])
    expect(Object.keys(env).sort()).toEqual(['AGENT_SUBMIT_MODEL', 'ANTHROPIC_API_KEY', 'HOME', 'LC_ALL', 'PATH'])
  })
})

describe('the hook errors of a session', () => {
  it('counts one for each line the hook adapter wrote, and none when there is no file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claims-check-hooks-'))
    try {
      const file = join(dir, 'hook-errors.jsonl')
      expect(hookErrorCount(file)).toBe(0)
      writeFileSync(file, '{"event":"PreToolUse"}\n{"event":"PostToolUse"}\n\n')
      expect(hookErrorCount(file)).toBe(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
