/**
 * The command-hook adapter. The CLI runs this for PreToolUse, PostToolUse and
 * PermissionRequest, passing the hook input on stdin and reading the output
 * from stdout. It is configured through settings (see session.ts), so the CLI
 * has it from process start, including the moment a resumed session
 * re-evaluates a deferred call.
 *
 *   node tsx hook-cli.ts pre | post | permission
 */
import { decidePreToolUse, notifyPermissionRequest, recordPostToolUse, toHookOutput } from './hooks.js'
import { createEnv } from './state.js'

const event = process.argv[2]
const raw = await new Promise<string>((resolve) => {
  let data = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => (data += chunk))
  process.stdin.on('end', () => resolve(data))
})
const input = JSON.parse(raw || '{}') as {
  hook_event_name?: string
  session_id?: string
  tool_name?: string
  tool_input?: unknown
  tool_use_id?: string
  tool_response?: unknown
}

const env = createEnv({
  stateDir: process.env.AGENT_SUBMIT_STATE_DIR,
  log: (line) => process.stderr.write(`${line}\n`)
})
env.sessionId = input.session_id ?? process.env.AGENT_SUBMIT_SESSION_ID ?? null

let output: unknown = {}
const sessionId = input.session_id ?? env.sessionId ?? 'no-session'
const toolUseId = input.tool_use_id ?? ''
const toolName = input.tool_name ?? ''

if (event === 'pre' && input.hook_event_name === 'PreToolUse') {
  const decision = decidePreToolUse({ sessionId, toolUseId, toolName, toolInput: input.tool_input }, env)
  output = toHookOutput(decision, input.tool_input)
} else if (event === 'post' && input.hook_event_name === 'PostToolUse') {
  recordPostToolUse({ sessionId, toolUseId, toolName, toolInput: input.tool_input, toolResponse: input.tool_response }, env)
} else if (event === 'permission' && input.hook_event_name === 'PermissionRequest') {
  notifyPermissionRequest({ sessionId, toolName, toolInput: input.tool_input }, env)
}

process.stdout.write(JSON.stringify(output))
