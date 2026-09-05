/**
 * The seven tools as a stdio MCP server: the same definitions as the
 * in-process server, connected over stdin and stdout so the CLI can bring the
 * server up itself at startup. A deferred call that resumes is checked for
 * availability before the SDK bridge exists, so an in-process server is not
 * there to be found; a stdio server is.
 *
 * State is file-backed, so this process and the SDK process share the drafts,
 * the write log and the approvals through the state directory.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createEnv } from './state.js'
import { createRequisitionServer } from './tools.js'

const env = createEnv({
  stateDir: process.env.AGENT_SUBMIT_STATE_DIR,
  mode: 'headless',
  // stdout is the protocol channel; anything human goes to stderr.
  log: (line) => process.stderr.write(`${line}\n`)
})
env.sessionId = process.env.AGENT_SUBMIT_SESSION_ID ?? null

const server = createRequisitionServer(env)
await server.instance.connect(new StdioServerTransport())
