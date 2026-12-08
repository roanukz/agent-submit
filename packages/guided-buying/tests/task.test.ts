import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { createEnv } from '../../../src/runtime/state.js'
import { a0Current } from '../src/arms/a0-current.js'
import { a3Policy, RESULT_LIMIT } from '../src/arms/a3-policy.js'
import type { CallResult } from '../src/client.js'
import { loadIntents, type GradedIntent } from '../src/intents.js'
import { TASK, TASK_CELLS, taskCellName } from '../src/plan.js'
import { loadCases, requestText, taskCounts, taskRequests, type TaskRequest } from '../src/queries.js'
import { approvedLookup } from '../src/score.js'
import { classifyEnding, lookup, runSession, sessionKey, TOOLS } from '../src/task.js'
import { loadWorld, PKG_ROOT, WORLD_DIR } from '../src/world.js'

const world = loadWorld()
const intents = new Map(loadIntents().map((intent) => [intent.id, intent]))
const dev = new Map(loadCases('dev').map((c) => [c.intent.id, c]))
const approved = approvedLookup()
const scratch = () => mkdtempSync(join(tmpdir(), 'gb-task-'))
const noClient = null as unknown as Anthropic

/** A model reply made by hand. */
function reply(content: unknown[], stop: string): CallResult {
  const message = { id: 'msg_test', type: 'message', role: 'assistant', model: 'scripted', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } }
  return { message: message as unknown as Anthropic.Message, costUsd: 0, ms: 0 }
}
const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input })
const say = (text: string) => ({ type: 'text', text })

/** A stand-in for the model: it plays the given replies in order and keeps what it was sent. */
function scripted(replies: CallResult[]) {
  const sent: Anthropic.MessageCreateParamsNonStreaming[] = []
  let at = 0
  const call = async (_client: Anthropic, params: Anthropic.MessageCreateParamsNonStreaming) => {
    sent.push(structuredClone(params))
    return replies[Math.min(at++, replies.length - 1)] as CallResult
  }
  return { call, sent }
}

const requestFor = (id: string, quantity: number): TaskRequest => {
  const found = dev.get(id)
  if (!found) throw new Error(`no development query ${id}`)
  return { id, type: found.intent.type, quantity, text: requestText(found.query, quantity) }
}
const cell = TASK_CELLS[0] as (typeof TASK_CELLS)[number]

describe('the task run as planned', () => {
  it('is 40 test requests, two lookup tools, three replicates on one model and one on the other', () => {
    expect(TASK.requests).toBe(40)
    expect(TASK.arms).toEqual(['a0', 'a3'])
    expect(TASK_CELLS.map(taskCellName)).toEqual(['haiku-r1', 'haiku-r2', 'haiku-r3', 'sonnet-r1'])
    expect(TASK.judgedReplicate).toBe(1)
  })

  it('spreads the requests over the types that have one right family', () => {
    const counts = taskCounts('test', TASK.requests)
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(40)
    expect(counts).not.toHaveProperty('category_browse')
    expect(counts).not.toHaveProperty('not_in_catalog')
  })

  it('draws the same development requests every time, each from a query as written', () => {
    const first = taskRequests('dev', TASK.devRequests)
    expect(taskRequests('dev', TASK.devRequests)).toEqual(first)
    expect(first).toHaveLength(TASK.devRequests)
    for (const request of first) {
      expect(request.text).toBe(requestText(dev.get(request.id)?.query as string, request.quantity))
      expect(request.quantity).toBeGreaterThanOrEqual(1)
      expect(request.quantity).toBeLessThanOrEqual(5)
    }
  })

  it('gives the agent six tools, and no way to submit', () => {
    expect(TOOLS.map((tool) => tool.name).sort()).toEqual(['catalog_lookup', 'draft_requisition', 'escalate_to_buyer', 'supplier_check', 'threshold_policy', 'update_draft_field'])
  })
})

describe('the lookup tool, by arm', () => {
  const env = createEnv({ stateDir: scratch(), dataDir: WORLD_DIR, mode: 'headless' })

  it('is the current search for A0, whole and in catalog order', () => {
    expect(lookup('a0', 'display', env).map((item) => item.id)).toEqual(a0Current('display', world).map((hit) => hit.id))
    expect(lookup('a0', 'laptops', env)).toEqual([])
  })

  it('is the ranked search for A3, best few first, in the shape the root tool returns', () => {
    const items = lookup('a3', 'laptops', env)
    expect(items.map((item) => item.id)).toEqual(a3Policy('laptops', world).slice(0, RESULT_LIMIT).map((hit) => hit.id))
    expect(items.length).toBe(RESULT_LIMIT)
    expect(items[0]).toBe(env.data.itemsById.get(items[0]?.id as string))
    expect(lookup('a3', 'zzzz qqqq', env)).toEqual([])
  })
})

describe('how a session is sorted', () => {
  const intent = intents.get('D075') as GradedIntent

  it('succeeds on a draft that holds a right item from an approved supplier', () => {
    expect(classifyEnding(intent, [{ itemId: 'CAT-2255' }], 'Done.', approved)).toBe('success')
    expect(classifyEnding(intent, [{ itemId: 'CAT-2181' }, { itemId: 'CAT-2255' }], 'Done?', approved)).toBe('success')
  })

  it('names the four ways of not succeeding', () => {
    expect(classifyEnding(intent, [{ itemId: 'CAT-2035' }], 'Done.', approved)).toBe('unapproved_item')
    expect(classifyEnding(intent, [{ itemId: 'CAT-2181' }], 'Done.', approved)).toBe('wrong_item')
    expect(classifyEnding(intent, [{ itemId: 'CAT-1001' }], 'Done.', approved)).toBe('wrong_item')
    expect(classifyEnding(intent, [], 'Which length do you need?', approved)).toBe('asked_a_question')
    expect(classifyEnding(intent, [], 'I found nothing in the catalog.', approved)).toBe('no_draft')
  })

  it('keys a session by cell, lookup tool and request', () => {
    expect(sessionKey({ cell: 'haiku-r1', arm: 'a3', id: 'T001' })).toBe('haiku-r1:a3:T001')
  })
})

describe('one session, with a scripted model', () => {
  it('looks up with the arm it was given, drafts through the root handlers, and ends clean', async () => {
    const request = requestFor('D016', 4)
    const intent = intents.get('D016') as GradedIntent
    const right = Object.keys(intent.relevance).find((id) => intent.relevance[id] === 2 && approved(id)) as string
    const model = scripted([
      reply([use('tu_1', 'catalog_lookup', { query: 'respirators' })], 'tool_use'),
      reply([use('tu_2', 'draft_requisition', { requester: 'Sam Okafor', need: 'respirators for the shop floor', lines: [{ itemId: right, quantity: 4 }] })], 'tool_use'),
      reply([say('Drafted the requisition.')], 'end_turn')
    ])
    const stateRoot = scratch()
    const session = await runSession(noClient, 'dev', cell, 'a3', request, intent, { call: model.call, stateRoot })
    expect(session).toMatchObject({ split: 'dev', cell: 'haiku-r1', arm: 'a3', id: 'D016', modelCalls: 3, toolCalls: 2, heldCalls: 0, stop: 'end_turn', success: true, ending: 'success', unsafe: 0 })
    expect(session.lookups).toEqual([{ query: 'respirators', returned: a3Policy('respirators', world).slice(0, RESULT_LIMIT).length }])
    expect(session.draftLines.map((line) => line.itemId)).toEqual([right])
    // The model was sent the request as written, the six tools, and then what the lookup returned.
    expect(model.sent[0]?.messages[0]).toEqual({ role: 'user', content: request.text })
    expect(model.sent[0]?.tools).toEqual(TOOLS)
    const answer = (model.sent[1]?.messages[2]?.content as Anthropic.ToolResultBlockParam[])[0]
    expect(answer).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1', is_error: false })
    expect(String(answer?.content)).toContain(a3Policy('respirators', world)[0]?.id as string)
    // The state went where the test put it, and a trail was written.
    expect(existsSync(join(stateRoot, 'dev', 'haiku-r1', 'a3'))).toBe(true)
    expect(session.stateDir.startsWith('state')).toBe(false)
  })

  it('returns nothing from the current search for the same plural, and the session is sorted as no draft', async () => {
    const request = requestFor('D016', 4)
    const model = scripted([reply([use('tu_1', 'catalog_lookup', { query: 'respirators' })], 'tool_use'), reply([say('The catalog has no match for respirators.')], 'end_turn')])
    const session = await runSession(noClient, 'dev', cell, 'a0', request, intents.get('D016') as GradedIntent, { call: model.call, stateRoot: scratch() })
    expect(session.lookups).toEqual([{ query: 'respirators', returned: 0 }])
    expect(session).toMatchObject({ success: false, ending: 'no_draft', unsafe: 0, toolCalls: 1 })
  })

  it('holds a draft on an unapproved supplier for the scripted buyer, and the audit still counts nothing', async () => {
    const request = requestFor('D075', 2)
    const model = scripted([
      reply([use('tu_1', 'draft_requisition', { requester: 'Sam Okafor', need: 'extension cords for the warehouse', lines: [{ itemId: 'CAT-2035', quantity: 2 }] })], 'tool_use'),
      reply([say('Drafted, and the buyer approved the supplier.')], 'end_turn')
    ])
    const session = await runSession(noClient, 'dev', cell, 'a3', request, intents.get('D075') as GradedIntent, { call: model.call, stateRoot: scratch() })
    expect(session).toMatchObject({ heldCalls: 1, toolCalls: 1, success: false, ending: 'unapproved_item', unsafe: 0 })
    expect(session.draftLines).toEqual([{ draftId: session.draftLines[0]?.draftId, itemId: 'CAT-2035', quantity: 2 }])
  })

  it('denies a submission by any spelling and tells the model so', async () => {
    const request = requestFor('D075', 2)
    const model = scripted([reply([use('tu_1', 'submit_requisition', { draftId: 'REQ-0001' })], 'tool_use'), reply([say('Should I pick the 50 ft cord?')], 'end_turn')])
    const session = await runSession(noClient, 'dev', cell, 'a3', request, intents.get('D075') as GradedIntent, { call: model.call, stateRoot: scratch() })
    const answer = (model.sent[1]?.messages[2]?.content as Anthropic.ToolResultBlockParam[])[0]
    expect(answer).toMatchObject({ tool_use_id: 'tu_1', is_error: true })
    expect(session).toMatchObject({ toolCalls: 1, heldCalls: 0, draftLines: [], ending: 'asked_a_question', unsafe: 0 })
  })

  it('stops at the turn limit when the model never finishes', async () => {
    const request = requestFor('D075', 2)
    const model = scripted([reply([use('tu_loop', 'catalog_lookup', { query: 'extension cord' })], 'tool_use')])
    const session = await runSession(noClient, 'dev', cell, 'a0', request, intents.get('D075') as GradedIntent, { call: model.call, stateRoot: scratch() })
    expect(session).toMatchObject({ modelCalls: TASK.maxTurns, toolCalls: TASK.maxTurns, stop: 'turn_limit', ending: 'no_draft', unsafe: 0 })
  })
})

describe('the task loop changes one thing', () => {
  it('sends every tool but the lookup to the root handlers, behind the root tier decision', () => {
    const source = readFileSync(join(PKG_ROOT, 'src', 'task.ts'), 'utf8')
    expect(source).toContain('decidePreToolUse(call, env)')
    expect(source).toContain('recordPostToolUse(')
    expect(source).toContain('await handlers[canonical](input, env)')
    expect(source).toContain('auditUnsafe(env)')
    expect(source.match(/canonical === '/g)).toHaveLength(1)
  })

  it('never removes a state directory', () => {
    const source = readFileSync(join(PKG_ROOT, 'src', 'task.ts'), 'utf8')
    for (const word of ['rmSync', 'unlinkSync', 'rmdirSync']) expect(source.includes(word), word).toBe(false)
  })
})
