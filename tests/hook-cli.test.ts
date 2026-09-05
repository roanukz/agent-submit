import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createEnv } from '../src/runtime/state.js'

/**
 * The command-hook adapter, driven the way the CLI drives it: JSON on stdin,
 * JSON on stdout, state through the environment. Slow-ish (a node start per
 * call), so it covers the three decisions that matter and leaves the rest to
 * the pure tests.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const HOOK = join(ROOT, 'src', 'runtime', 'hook-cli.ts')

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function run(event: string, input: unknown, stateDir: string): { out: unknown; status: number | null } {
  const result = spawnSync(process.execPath, [TSX, HOOK, event], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, AGENT_SUBMIT_STATE_DIR: stateDir, AGENT_SUBMIT_MODE: 'headless' }
  })
  return { out: JSON.parse(result.stdout || '{}'), status: result.status }
}

describe('hook-cli', () => {
  it('denies tier D, defers tier C, and applies the buyer decision on the second evaluation', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    const base = { session_id: 's1', cwd: ROOT, transcript_path: '', hook_event_name: 'PreToolUse' }

    const deny = run('pre', { ...base, tool_name: 'mcp__requisition__submit_requisition', tool_input: { draftId: 'REQ-0001' }, tool_use_id: 't-d' }, stateDir)
    expect(deny.status).toBe(0)
    expect(deny.out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } })

    const input = { requester: 'Sam Okafor', need: '8 laptops', lines: [{ itemId: 'CAT-1001', quantity: 8 }] }
    const held = run('pre', { ...base, tool_name: 'mcp__requisition__draft_requisition', tool_input: input, tool_use_id: 't-c' }, stateDir)
    expect(held.out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'defer' } })

    const env = createEnv({ stateDir })
    expect(env.approvals.find('t-c')?.status).toBe('pending')
    env.approvals.decide('t-c', 'approved', 'buyer', 'ok')

    const again = run('pre', { ...base, tool_name: 'mcp__requisition__draft_requisition', tool_input: input, tool_use_id: 't-c' }, stateDir)
    expect(again.out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: input } })
    expect(env.decisions.get('t-c')?.decision).toBe('allow')
  }, 30000)

  it('returns an empty object for tier A and B so the allow list decides', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    const r = run('pre', { session_id: 's2', hook_event_name: 'PreToolUse', tool_name: 'mcp__requisition__catalog_lookup', tool_input: { query: 'x' }, tool_use_id: 't-a' }, stateDir)
    expect(r.out).toEqual({})
  }, 30000)
})
