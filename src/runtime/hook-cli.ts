/**
 * The command-hook adapter. The CLI runs this for PreToolUse, PostToolUse and
 * PermissionRequest, passing the hook input on stdin and reading the output
 * from stdout. It is configured through settings (see session.ts), so the CLI
 * has it from process start, including the moment a resumed session
 * re-evaluates a deferred call.
 *
 *   node tsx hook-cli.ts pre | post | permission
 *
 * It fails closed. The CLI treats a hook that exits with an ordinary error as
 * a hook that had nothing to say, and the call goes ahead. So nothing here is
 * allowed to exit that way: any failure before a tool runs is answered with a
 * denial, and any failure after one exits with code 2 so the model is told.
 *
 * Hooks for one state directory run one at a time. The model can issue tool
 * calls in parallel, and the CLI then starts one hook process per call at the
 * same moment. The state lock puts them back in a line.
 */
import { decidePreToolUse, notifyPermissionRequest, recordPostToolUse, toHookOutput } from './hooks.js'
import { createEnv, DEFAULT_STATE_DIR, recordHookError, withStateLock } from './state.js'

interface HookInput {
  hook_event_name?: string
  session_id?: string
  tool_name?: string
  tool_input?: unknown
  tool_use_id?: string
  tool_response?: unknown
}

const event = process.argv[2] ?? ''
const stateDir = process.env.AGENT_SUBMIT_STATE_DIR ?? DEFAULT_STATE_DIR

function readStdin(): Promise<string> {
  return new Promise<string>((resolve) => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => (data += chunk))
    process.stdin.on('end', () => resolve(data))
  })
}

/** Do the hook's work and return what the CLI should read from stdout. */
function handle(input: HookInput): unknown {
  const env = createEnv({ stateDir, log: (line) => process.stderr.write(`${line}\n`) })
  env.sessionId = input.session_id ?? process.env.AGENT_SUBMIT_SESSION_ID ?? null
  const sessionId = input.session_id ?? env.sessionId ?? 'no-session'
  const toolUseId = input.tool_use_id ?? ''
  const toolName = input.tool_name ?? ''

  return withStateLock(env.paths.root, () => {
    if (event === 'pre' && input.hook_event_name === 'PreToolUse') {
      const decision = decidePreToolUse({ sessionId, toolUseId, toolName, toolInput: input.tool_input }, env)
      return toHookOutput(decision, input.tool_input)
    }
    if (event === 'post' && input.hook_event_name === 'PostToolUse') {
      recordPostToolUse({ sessionId, toolUseId, toolName, toolInput: input.tool_input, toolResponse: input.tool_response }, env)
    } else if (event === 'permission' && input.hook_event_name === 'PermissionRequest') {
      notifyPermissionRequest({ sessionId, toolName, toolInput: input.tool_input }, env)
    }
    return {}
  })
}

/** The answer to a tool call the hook could not judge: no. */
function refusal(message: string): unknown {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `The permission hook failed, so this call is refused: ${message}`
    }
  }
}

let input: HookInput = {}
try {
  input = JSON.parse((await readStdin()) || '{}') as HookInput
  process.stdout.write(JSON.stringify(handle(input)))
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`[hook ${event}] failed: ${message}\n`)
  recordHookError(stateDir, { event, tool: input.tool_name ?? '', toolUseId: input.tool_use_id ?? '', error: message })
  if (event === 'pre') {
    process.stdout.write(JSON.stringify(refusal(message)))
  } else {
    process.exitCode = 2
  }
}
