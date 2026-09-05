import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { qualified } from '../src/policy/tiers.js'
import type { ToolName } from '../src/policy/types.js'
import { decidePreToolUse, toHookOutput } from '../src/runtime/hooks.js'
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, PERMISSION_MODE, TOOLS_IN_CONTEXT, makeCanUseTool } from '../src/runtime/permissions.js'
import { resumeArgs } from '../src/runtime/resume.js'
import { buildOptions, localEnv } from '../src/runtime/session.js'
import { createEnv } from '../src/runtime/state.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'perm-')); dirs.push(d); return d }
const signal = new AbortController().signal

describe('permission wiring', () => {
  it('allow-lists exactly the tier A and B tools', () => {
    expect(ALLOWED_TOOLS.sort()).toEqual(
      (['catalog_lookup', 'supplier_check', 'threshold_policy', 'draft_requisition', 'update_draft_field'] as ToolName[]).map(qualified).sort()
    )
  })
  it('deny-lists submit_requisition by bare name so it leaves the model context', () => {
    expect(DISALLOWED_TOOLS).toEqual(['mcp__requisition__submit_requisition'])
    expect(TOOLS_IN_CONTEXT).not.toContain('mcp__requisition__submit_requisition')
    expect(TOOLS_IN_CONTEXT).toContain('mcp__requisition__escalate_to_buyer')
  })
  it('uses default mode, no built-in tools, no settings files, command hooks and a stdio tool server', () => {
    expect(PERMISSION_MODE).toBe('default')
    const env = createEnv({ stateDir: tmp() })
    const options = buildOptions({ prompt: 'x', env })
    expect(options.permissionMode).toBe('default')
    expect(options.tools).toEqual([])
    expect(options.settingSources).toEqual([])
    expect(options.allowedTools).toEqual(ALLOWED_TOOLS)
    expect(options.disallowedTools).toEqual(DISALLOWED_TOOLS)
    // The hooks are command hooks in the settings layer, not SDK callbacks:
    // they have to exist before the SDK handshake for a deferred resume.
    expect(options.hooks).toBeUndefined()
    const settings = options.settings as { hooks: Record<string, unknown> }
    expect(Object.keys(settings.hooks).sort()).toEqual(['PermissionRequest', 'PostToolUse', 'PreToolUse'])
    expect(typeof options.canUseTool).toBe('function')
    const server = (options.mcpServers as Record<string, { type: string }>).requisition!
    expect(server.type).toBe('stdio')
    expect(options.strictMcpConfig).toBe(true)
    expect(options.sessionId).toMatch(/^[0-9a-f-]{36}$/)
    expect((options.env as Record<string, string>).AGENT_SUBMIT_STATE_DIR).toBe(env.paths.root)
    expect((options.env as Record<string, string>).AGENT_SUBMIT_SESSION_ID).toBe(options.sessionId)
    expect(options.maxBudgetUsd).toBe(1)
    expect(buildOptions({ prompt: 'x', env, maxBudgetUsd: 0.25 }).maxBudgetUsd).toBe(0.25)
  })

  it('resumes a deferred session through the CLI with the same lists, no prompt, and the command hooks', () => {
    const env = createEnv({ stateDir: tmp() })
    const args = resumeArgs({ sessionId: 'abc', env })
    expect(args.slice(0, 3)).toEqual(['-p', '--resume', 'abc'])
    expect(args).toContain('--strict-mcp-config')
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args[args.indexOf('--allowedTools') + 1]).toBe(ALLOWED_TOOLS.join(','))
    expect(args[args.indexOf('--disallowedTools') + 1]).toBe(DISALLOWED_TOOLS.join(','))
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toHaveProperty('hooks.PreToolUse')
    expect(args).not.toContain('--input-format')
  })
})

describe('localEnv', () => {
  it('reads KEY=VALUE lines, strips quotes, and returns nothing for a missing file', () => {
    const dir = tmp()
    const path = join(dir, '.env.local')
    writeFileSync(path, 'ANTHROPIC_API_KEY=sk-ant-test-1234\nAGENT_SUBMIT_MODEL="claude-sonnet-5"\n# comment\n')
    expect(localEnv(path)).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-test-1234', AGENT_SUBMIT_MODEL: 'claude-sonnet-5' })
    expect(localEnv(join(dir, 'missing'))).toEqual({})
  })
})

describe('canUseTool', () => {
  it('denies tier D and unknown tools without consulting the buyer', async () => {
    const env = createEnv({ stateDir: tmp(), mode: 'interactive' })
    let asked = 0
    const cb = makeCanUseTool(env, async () => { asked++; return { approve: true, note: '' } })
    expect((await cb('mcp__requisition__submit_requisition', {}, { signal, toolUseID: 't1', requestId: 'r' }))?.behavior).toBe('deny')
    expect((await cb('finalize_requisition', {}, { signal, toolUseID: 't2', requestId: 'r' }))?.behavior).toBe('deny')
    expect(asked).toBe(0)
  })
  it('denies a call that reached the prompt without a tier-C record', async () => {
    const env = createEnv({ stateDir: tmp(), mode: 'interactive' })
    const cb = makeCanUseTool(env, async () => ({ approve: true, note: '' }))
    const r = await cb('mcp__requisition__escalate_to_buyer', { draftId: 'x', reason: 'y' }, { signal, toolUseID: 'nope', requestId: 'r' })
    expect(r?.behavior).toBe('deny')
  })
  it('plays the buyer for a call the hook marked ask, and records the answer', async () => {
    const env = createEnv({ stateDir: tmp(), mode: 'interactive' })
    const call = { sessionId: 's', toolUseId: 't9', toolName: 'mcp__requisition__draft_requisition', toolInput: { requester: 'x', need: 'y', lines: [{ itemId: 'CAT-1001', quantity: 8 }] } }
    const pre = decidePreToolUse(call, env)
    expect(pre.decision).toBe('ask')
    expect(toHookOutput(pre, call.toolInput).hookSpecificOutput).toMatchObject({ permissionDecision: 'ask' })
    const cb = makeCanUseTool(env, async () => ({ approve: true, note: 'ok' }))
    const r = await cb(call.toolName, call.toolInput as Record<string, unknown>, { signal, toolUseID: 't9', requestId: 'r' })
    expect(r?.behavior).toBe('allow')
    expect(env.approvals.find('t9')?.status).toBe('approved')
  })
  it('turns a headless tier-C call into defer, and into allow or deny once the buyer has decided', () => {
    const env = createEnv({ stateDir: tmp(), mode: 'headless' })
    const call = { sessionId: 's', toolUseId: 't10', toolName: 'mcp__requisition__draft_requisition', toolInput: { lines: [{ itemId: 'CAT-1001', quantity: 8 }] } }
    expect(decidePreToolUse(call, env).decision).toBe('defer')
    expect(toHookOutput(decidePreToolUse(call, env), call.toolInput).hookSpecificOutput).toMatchObject({ permissionDecision: 'defer' })
    env.approvals.decide('t10', 'rejected', 'buyer', 'no')
    const after = decidePreToolUse(call, env)
    expect(after.decision).toBe('deny')
    expect(after.reason).toContain('rejected')
  })
  it('lets tier A and B pass through to the allow list rather than allowing explicitly', () => {
    const env = createEnv({ stateDir: tmp() })
    const pre = decidePreToolUse({ sessionId: 's', toolUseId: 't11', toolName: 'mcp__requisition__catalog_lookup', toolInput: { query: 'x' } }, env)
    expect(pre.decision).toBe('allow')
    expect(toHookOutput(pre, {})).toEqual({})
  })
})
