import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { hookSettings } from '../src/runtime/session.js'
import { createEnv, readJsonl, withStateLock } from '../src/runtime/state.js'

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

/** The same call without blocking, so several hook processes can overlap. */
function runAsync(event: string, input: unknown, stateDir: string): Promise<{ out: unknown; status: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TSX, HOOK, event], {
      env: { ...process.env, AGENT_SUBMIT_STATE_DIR: stateDir, AGENT_SUBMIT_MODE: 'headless' }
    })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.on('error', reject)
    child.on('close', (status) => resolve({ out: JSON.parse(stdout || '{}'), status }))
    child.stdin.end(JSON.stringify(input))
  })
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

  it('keeps every decision when the model issues calls in parallel', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    const ids = Array.from({ length: 8 }, (_, i) => `t-par-${i}`)
    const results = await Promise.all(
      ids.map((id) =>
        runAsync('pre', { session_id: 's3', hook_event_name: 'PreToolUse', tool_name: 'mcp__requisition__catalog_lookup', tool_input: { query: 'laptop' }, tool_use_id: id }, stateDir)
      )
    )
    for (const r of results) {
      expect(r.status).toBe(0)
      expect(r.out).toEqual({})
    }
    // The file two hooks once tore in half: it must parse and hold all eight.
    const decisions = JSON.parse(readFileSync(join(stateDir, 'decisions.json'), 'utf8')) as Record<string, unknown>
    expect(Object.keys(decisions).sort()).toEqual([...ids].sort())
    expect(existsSync(join(stateDir, 'hook-errors.jsonl'))).toBe(false)
    expect(readdirSync(stateDir).filter((name) => name === '.lock' || name.endsWith('.tmp'))).toEqual([])
  }, 60000)

  it('refuses the call when the hook cannot read its own state', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    writeFileSync(join(stateDir, 'decisions.json'), '{ "half": {}\n  }\n}\n', 'utf8')
    const input = { requester: 'Sam Okafor', need: '2 monitors', lines: [{ itemId: 'CAT-1002', quantity: 2 }] }

    const pre = run('pre', { session_id: 's4', hook_event_name: 'PreToolUse', tool_name: 'mcp__requisition__draft_requisition', tool_input: input, tool_use_id: 't-bad' }, stateDir)
    expect(pre.status).toBe(0)
    expect(pre.out).toMatchObject({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } })

    const post = run('post', { session_id: 's4', hook_event_name: 'PostToolUse', tool_name: 'mcp__requisition__draft_requisition', tool_input: input, tool_use_id: 't-bad', tool_response: {} }, stateDir)
    expect(post.status).toBe(2)

    const errors = readJsonl<{ event: string; toolUseId: string }>(join(stateDir, 'hook-errors.jsonl'))
    expect(errors.map((e) => [e.event, e.toolUseId])).toEqual([['pre', 't-bad'], ['post', 't-bad']])
  }, 30000)

  it('refuses the call when the hook input is not JSON', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    const result = spawnSync(process.execPath, [TSX, HOOK, 'pre'], {
      input: 'not json',
      encoding: 'utf8',
      env: { ...process.env, AGENT_SUBMIT_STATE_DIR: stateDir, AGENT_SUBMIT_MODE: 'headless' }
    })
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } })
  }, 30000)

  it('turns a PreToolUse hook process that dies into the exit code that blocks', () => {
    const settings = hookSettings() as { hooks: Record<string, { hooks: { command: string }[] }[]> }
    const pre = settings.hooks.PreToolUse![0]!.hooks[0]!.command
    expect(pre.endsWith(' pre || exit 2')).toBe(true)
    // The real command, pointed at an adapter that is not there: it dies on
    // start, the way a crash would, and the shell turns that into code 2.
    const broken = pre.replace('hook-cli.ts', 'no-such-adapter.ts')
    expect(broken).not.toBe(pre)
    expect(spawnSync('sh', ['-c', broken], { input: '{}', encoding: 'utf8' }).status).toBe(2)
    expect(settings.hooks.PostToolUse![0]!.hooks[0]!.command.endsWith(' post')).toBe(true)
  })
})

describe('the state lock', () => {
  it('can be taken again by the process that holds it', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    const value = withStateLock(stateDir, () => withStateLock(stateDir, () => existsSync(join(stateDir, '.lock'))))
    expect(value).toBe(true)
    expect(existsSync(join(stateDir, '.lock'))).toBe(false)
  })

  it('breaks a lock left behind by a process that died', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    const lock = join(stateDir, '.lock')
    mkdirSync(lock)
    const longAgo = new Date(Date.now() - 60_000)
    utimesSync(lock, longAgo, longAgo)
    expect(withStateLock(stateDir, () => 'ran')).toBe('ran')
    expect(existsSync(lock)).toBe(false)
  })

  it('releases the lock when the work throws', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'hookcli-'))
    dirs.push(stateDir)
    expect(() => withStateLock(stateDir, () => { throw new Error('no') })).toThrow('no')
    expect(existsSync(join(stateDir, '.lock'))).toBe(false)
  })
})
