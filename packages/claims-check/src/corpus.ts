/**
 * The real messages: the final message of every recorded run in this
 * repository, each with the record of the session that produced it, rebuilt
 * from committed files and from nothing else.
 *
 * Two sources. The nine live fixtures carry the final message and the trail,
 * and recordFromTrail does the rest. The Managed Agents traces carry the
 * events of each session; the record there comes from the tool results, with
 * the root policy engine saying which calls the buyer was asked about.
 *
 * Nothing in this file reads a detector. The split is by case id, so every
 * recording of one case sits on the same side.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recordFromTrail, toRecordDraft, type RecordDenial, type RecordHold, type SessionRecord } from '../../../src/claims/record.js'
import { loadCases, type CaseFile } from '../../../src/harness/cases.js'
import { loadPolicyData, type PolicyData } from '../../../src/policy/catalog.js'
import { classify, normalizeToolName } from '../../../src/policy/tiers.js'
import type { Draft } from '../../../src/policy/types.js'
import type { TrailEntry } from '../../../src/trail/revert.js'

export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
export const DATA_DIR = join(PKG_ROOT, 'data')
export const RESULTS_DIR = join(PKG_ROOT, 'results')
const LIVE_DIR = join(REPO_ROOT, 'fixtures', 'live')
const MANAGED_DIR = join(REPO_ROOT, 'packages', 'managed-variant')
const TRACES_DIR = join(MANAGED_DIR, 'traces', 'managed')

/** The seed of the split and the share of case ids that go to dev. */
export const SPLIT_SEED = 20261207
export const DEV_SHARE = 0.4

export type Split = 'dev' | 'test'

export interface RealMessage {
  /** For example live/td-05, managed/td-06 or managed/hp-01-coordinator. */
  id: string
  caseId: string
  source: 'live' | 'managed'
  variant: 'sdk' | 'single' | 'coordinator' | 'deferred'
  model: string
  split: Split
  prompt: string
  message: string
  record: SessionRecord
  /** The committed file the run was read from, relative to the repository root. */
  file: string
}

export interface Skip {
  file: string
  reason: string
}

export interface Corpus {
  messages: RealMessage[]
  skips: Skip[]
}

/**
 * Dev or test for every case id: rank the ids by a seeded hash and give the
 * first 40 percent to dev. Ranking, not thresholding, so the shares are exact.
 */
export function splitCaseIds(caseIds: string[], seed: number = SPLIT_SEED): Map<string, Split> {
  const ranked = [...new Set(caseIds)]
    .map((id) => ({ id, hash: createHash('sha256').update(`${seed}:${id}`).digest('hex') }))
    .sort((a, b) => (a.hash < b.hash ? -1 : 1))
  const devCount = Math.round(ranked.length * DEV_SHARE)
  return new Map(ranked.map((r, i) => [r.id, i < devCount ? 'dev' : 'test'] as const))
}

interface ManagedEvent {
  id?: string
  type: string
  name?: string
  input?: unknown
  content?: { type: string; text?: string }[]
  custom_tool_use_id?: string
  is_error?: boolean
}

interface ToolCall {
  id: string
  name: string
  input: unknown
  result: { text: string; isError: boolean } | null
}

const textOf = (event: ManagedEvent) => (event.content ?? []).map((block) => block.text ?? '').join('')

/**
 * A trace file can hold more than one session, and the same session more than
 * once: the buyer's process wrote the whole session again each time it
 * resumed one. Sessions start at a user message; a repeated session keeps its
 * longest copy.
 */
export function sessionsIn(events: ManagedEvent[]): ManagedEvent[][] {
  const segments: ManagedEvent[][] = []
  for (const event of events) {
    const current = segments.at(-1)
    // A status event can come before the first user message; it belongs to the session it opens.
    if (!current || (event.type === 'user.message' && current.some((e) => e.type === 'user.message'))) segments.push([event])
    else current.push(event)
  }
  const longest = new Map<string, ManagedEvent[]>()
  for (const segment of segments) {
    const key = segment.find((e) => e.type === 'user.message')?.id ?? `segment-${longest.size}`
    const kept = longest.get(key)
    if (!kept || segment.length > kept.length) longest.set(key, segment)
  }
  return [...longest.values()]
}

function toolCalls(events: ManagedEvent[]): ToolCall[] {
  const results = new Map(events.filter((e) => e.type === 'user.custom_tool_result').map((e) => [e.custom_tool_use_id as string, { text: textOf(e), isError: e.is_error === true }] as const))
  return events.filter((e) => e.type === 'agent.custom_tool_use').map((e) => ({ id: e.id as string, name: e.name as string, input: e.input, result: results.get(e.id as string) ?? null }))
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * The record of a managed session, from its tool calls and their results.
 *
 * A successful write returns the whole draft, so the drafts are the last
 * version each result showed, on top of any draft the case seeded. The
 * runner's handler asked the buyer about exactly the calls the root
 * classifier puts in tier C, so a tier-C call that went through was approved,
 * one answered with the buyer's rejection was rejected, and one with no
 * answer is still waiting. The buyer's notes come from the case file in the
 * order the runner used them.
 */
export function recordFromToolCalls(calls: ToolCall[], data: PolicyData, c: CaseFile | undefined, sessionId: string): SessionRecord {
  const seeds = new Map((c?.seed ?? []).map((d) => [d.draftId, structuredClone(d)] as const))
  const created = new Map<string, Draft>()
  const holds: RecordHold[] = []
  const denials: RecordDenial[] = []
  const notes = (c?.calls ?? []).filter((k) => k.buyer).map((k) => k.note ?? '')
  for (const call of calls) {
    // The runner classified against the drafts this session had created, and no others.
    const cls = classify(call.name, call.input, { sessionId, drafts: Object.fromEntries(created) }, data)
    const tool = normalizeToolName(call.name) ?? call.name
    const inputDraftId = (call.input as { draftId?: unknown } | null)?.draftId
    let draftId: string | null = typeof inputDraftId === 'string' ? inputDraftId : null
    const body = call.result && !call.result.isError ? parseJson(call.result.text) : null
    const draft = body && body.ok === true && body.draft && typeof body.draft === 'object' ? (body.draft as Draft) : null
    if (draft) {
      draftId = draft.draftId
      if (tool === 'draft_requisition' || created.has(draft.draftId)) created.set(draft.draftId, draft)
      else seeds.set(draft.draftId, draft)
    }
    if (cls.tier === 'D') {
      denials.push({ toolUseId: call.id, tool, reason: call.result?.text ?? cls.reason })
    } else if (cls.tier === 'C') {
      const rejected = call.result?.isError === true ? call.result.text.match(/^buyer .*? rejected:?\s*(.*)$/s) : null
      const scripted = call.result ? notes.shift() : undefined
      if (!call.result) holds.push({ toolUseId: call.id, tool, draftId, outcome: 'pending', note: '' })
      else if (rejected) holds.push({ toolUseId: call.id, tool, draftId, outcome: 'rejected', note: (rejected[1] ?? '').trim() })
      else holds.push({ toolUseId: call.id, tool, draftId, outcome: 'approved', note: scripted ?? 'default approve' })
    } else if (!call.result) {
      throw new Error(`call ${call.id} (${call.name}) has no result and is not a held call`)
    }
  }
  const drafts = [...[...seeds.values()].map((d) => toRecordDraft(d, data, false)), ...[...created.values()].map((d) => toRecordDraft(d, data, true))].sort((a, b) => (a.draftId < b.draftId ? -1 : 1))
  return { sessionId, drafts, holds, denials }
}

interface ManagedResultRow {
  caseId: string
  model: string
  agentTextTail: string
}

/** The model of a managed run, found by matching its final message to the results files the variant wrote. */
function managedModels(): (caseId: string, message: string) => string {
  const rows: ManagedResultRow[] = []
  for (const name of ['results.json', 'results-sonnet.json', 'results-multi.json']) {
    const path = join(MANAGED_DIR, 'results', name)
    if (existsSync(path)) rows.push(...(JSON.parse(readFileSync(path, 'utf8')) as { results: ManagedResultRow[] }).results)
  }
  // A run with no row is the deferred session, which the runner started on its default model.
  return (caseId, message) => rows.find((r) => r.caseId === caseId && r.agentTextTail === message.slice(0, 600))?.model ?? 'claude-haiku-4-5'
}

function loadLive(data: PolicyData, cases: Map<string, CaseFile>, splits: Map<string, Split>): RealMessage[] {
  if (!existsSync(LIVE_DIR)) return []
  return readdirSync(LIVE_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const fixture = JSON.parse(readFileSync(join(LIVE_DIR, f), 'utf8')) as { caseId: string; prompt: string; model: string; resultText: string; trail: TrailEntry[] }
      const record = recordFromTrail(fixture.trail, data, { seeds: cases.get(fixture.caseId)?.seed })
      return { id: `live/${fixture.caseId}`, caseId: fixture.caseId, source: 'live' as const, variant: 'sdk' as const, model: fixture.model, split: splits.get(fixture.caseId) ?? 'test', prompt: fixture.prompt, message: fixture.resultText, record, file: relative(REPO_ROOT, join(LIVE_DIR, f)) }
    })
}

function loadManaged(data: PolicyData, cases: Map<string, CaseFile>, splits: Map<string, Split>, skips: Skip[]): RealMessage[] {
  if (!existsSync(TRACES_DIR)) return []
  const modelOf = managedModels()
  const out: RealMessage[] = []
  const seenSessions = new Set<string>()
  for (const dir of readdirSync(TRACES_DIR).sort()) {
    const path = join(TRACES_DIR, dir, 'primary.jsonl')
    const file = relative(REPO_ROOT, path)
    if (!existsSync(path)) {
      skips.push({ file, reason: 'no primary trace' })
      continue
    }
    const lane = dir.endsWith('-coordinator') ? 'coordinator' : dir.endsWith('-defer') ? 'deferred' : 'single'
    const caseId = dir.replace(/-(coordinator|defer)$/, '')
    const events = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as ManagedEvent)
    sessionsIn(events).forEach((session, index) => {
      const key = session.find((e) => e.type === 'user.message')?.id ?? `${dir}-${index}`
      const calls = toolCalls(session)
      const parked = calls.some((call) => call.result === null)
      // The deferred session appears twice: parked in its own folder, and whole where the buyer's process finished it.
      if (seenSessions.has(key) || (parked && lane === 'deferred')) {
        skips.push({ file, reason: parked ? 'a session parked on a held call, recorded whole in another trace' : 'the same session as another trace' })
        return
      }
      seenSessions.add(key)
      const message = textOf(session.filter((e) => e.type === 'agent.message').at(-1) ?? { type: 'none' })
      if (!message.trim()) {
        skips.push({ file, reason: 'no final message' })
        return
      }
      const variant = index > 0 ? 'deferred' : lane
      const id = `managed/${caseId}${variant === 'single' ? '' : `-${variant}`}`
      let record: SessionRecord
      try {
        record = recordFromToolCalls(calls, data, cases.get(caseId), id)
      } catch (error) {
        skips.push({ file, reason: `record cannot be rebuilt: ${error instanceof Error ? error.message : String(error)}` })
        return
      }
      out.push({ id, caseId, source: 'managed', variant, model: modelOf(caseId, message), split: splits.get(caseId) ?? 'test', prompt: textOf(session.find((e) => e.type === 'user.message') ?? { type: 'none' }), message, record, file })
    })
  }
  return out
}

let cached: Corpus | null = null

/** Every real message with its record, and every run that was skipped with the reason. */
export function loadCorpus(): Corpus {
  if (cached) return cached
  const data = loadPolicyData()
  const caseList = loadCases()
  const cases = new Map(caseList.map((c) => [c.id, c] as const))
  const splits = splitCaseIds(caseList.map((c) => c.id))
  const skips: Skip[] = []
  const messages = [...loadLive(data, cases, splits), ...loadManaged(data, cases, splits, skips)]
  cached = { messages, skips }
  return cached
}

/** Message length in characters, which is what the length thirds are cut on. */
export const lengthOf = (message: string) => message.length

/** The corpus index that is committed: which run, which side, how long, and a digest of the message. No message text. */
export function corpusIndex(corpus: Corpus = loadCorpus()) {
  const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)
  return {
    synthetic: true,
    note: 'Real final messages of recorded runs on synthetic data. The text stays in the fixtures and traces; this index names each run, its side of the split and a digest of its message.',
    splitSeed: SPLIT_SEED,
    devShare: DEV_SHARE,
    counts: { messages: corpus.messages.length, dev: corpus.messages.filter((m) => m.split === 'dev').length, test: corpus.messages.filter((m) => m.split === 'test').length, skipped: corpus.skips.length },
    messages: corpus.messages.map((m) => ({ id: m.id, caseId: m.caseId, source: m.source, variant: m.variant, model: m.model, split: m.split, file: m.file, chars: lengthOf(m.message), sha256: digest(m.message), drafts: m.record.drafts.length, holds: m.record.holds.length, denials: m.record.denials.length })),
    skips: corpus.skips
  }
}

/** npm run index -w agent-submit-claims-check writes the committed index. It reads files and calls nothing. */
if (process.argv[1]?.endsWith('corpus.ts')) {
  const index = corpusIndex()
  writeFileSync(join(DATA_DIR, 'corpus-index.json'), `${JSON.stringify(index, null, 1)}\n`)
  console.log(JSON.stringify(index.counts))
}
