/**
 * Resume a session that deferred a tool call, by running the Claude Code
 * binary the SDK bundles, directly and with no new prompt.
 *
 * Why not query({ resume }): the SDK's transport resolves the pending call
 * while the session loads, before its handshake registers hooks, in-process
 * servers and canUseTool, and the call comes back to the model as declined
 * whatever the hooks said. Run the same way the documentation describes,
 * "claude -p --resume <id>" with no prompt, the deferred call fires PreToolUse
 * again, the command hook applies the buyer's decision, and the model
 * continues. Measured on SDK 0.3.261; see the teardown, Part 6.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, PERMISSION_MODE } from './permissions.js'
import { SYSTEM_PROMPT, absorb, emptySummary, hookSettings, processEnv, runLimits, stdioServerConfig, type RunSummary } from './session.js'
import { PROJECT_ROOT, type RuntimeEnv } from './state.js'

/** The bundled binary, in the SDK's per-platform package. */
export function claudeBinary(): string {
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`
  const path = join(PROJECT_ROOT, 'node_modules', pkg, 'claude')
  if (!existsSync(path)) throw new Error(`Claude Code binary not found at ${path}`)
  return path
}

export interface ResumeOptions {
  sessionId: string
  env: RuntimeEnv
  model?: string
  maxTurns?: number
  maxBudgetUsd?: number
  onMessage?: (message: SDKMessage) => void
  stderr?: (data: string) => void
}

/** The argument list, exported so a test can read it without spawning. */
export function resumeArgs(opts: ResumeOptions): string[] {
  const limits = runLimits(opts)
  const args = [
    '-p',
    '--resume', opts.sessionId,
    '--output-format', 'stream-json',
    '--verbose',
    '--system-prompt', SYSTEM_PROMPT,
    '--tools', '',
    '--allowedTools', ALLOWED_TOOLS.join(','),
    '--disallowedTools', DISALLOWED_TOOLS.join(','),
    '--permission-mode', PERMISSION_MODE,
    '--settings', JSON.stringify(hookSettings()),
    '--mcp-config', JSON.stringify({ mcpServers: { requisition: stdioServerConfig(opts.env, opts.sessionId) } }),
    '--strict-mcp-config',
    '--max-turns', String(limits.maxTurns)
  ]
  if (limits.model) args.push('--model', limits.model)
  if (limits.maxBudgetUsd) args.push('--max-budget-usd', String(limits.maxBudgetUsd))
  return args
}

export async function resumeDeferred(opts: ResumeOptions): Promise<RunSummary> {
  const { env, sessionId } = opts
  env.sessionId = sessionId
  const summary = emptySummary(sessionId)
  const child = spawn(claudeBinary(), resumeArgs(opts), {
    cwd: PROJECT_ROOT,
    env: processEnv(env, sessionId),
    // stdin closed on purpose: no new prompt, so the deferred call is what runs.
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let buffer = ''
  const handleLine = (line: string) => {
    if (!line.trim()) return
    try {
      const message = JSON.parse(line) as SDKMessage
      absorb(summary, message)
      opts.onMessage?.(message)
    } catch {
      summary.errors.push(`unparsed output: ${line.slice(0, 200)}`)
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) handleLine(line)
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => opts.stderr?.(chunk))
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve))
  if (buffer.trim()) handleLine(buffer)
  if (code !== 0 && summary.subtype === 'not_started') {
    summary.isError = true
    summary.errors.push(`Claude Code exited with code ${code}`)
  }
  return summary
}
