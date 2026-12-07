/**
 * The record view: what a session's state says happened, in one plain object.
 *
 * It lists every draft the session created or changed, with its lines, its
 * total at the catalog price of record and its status; every call that was
 * held for the buyer and how the buyer decided; and every call that was
 * denied. The receipt and the claims check are both written from this view
 * and from nothing else, so neither can repeat something the model said.
 *
 * Two builders give the same view. recordFromState reads a state directory.
 * recordFromTrail replays trail lines, for the places that keep the trail and
 * not the directory, such as the recorded live fixtures. Nothing here writes.
 */
import type { PolicyData } from '../policy/catalog.js'
import { lineAmount, round2 } from '../policy/thresholds.js'
import { normalizeToolName } from '../policy/tiers.js'
import type { Draft, DraftLine, DraftStatus } from '../policy/types.js'
import type { RuntimeEnv } from '../runtime/state.js'
import { readTrail, type TrailEntry } from '../trail/revert.js'

export interface RecordLine {
  itemId: string
  /** The catalog name, or null when the item is not in the catalog. */
  name: string | null
  quantity: number
  /** The catalog price of record. The typed price only when the item is not in the catalog. */
  unitPrice: number
  amount: number
}

export interface RecordDraft {
  draftId: string
  lines: RecordLine[]
  /** The sum of the lines at the catalog price of record. */
  total: number
  status: DraftStatus
  /** False when the draft existed before this session and the session only changed it, or left it alone. */
  createdInSession: boolean
}

export type HoldOutcome = 'pending' | 'approved' | 'rejected'

/** A call that was held for the buyer, and what the buyer said. */
export interface RecordHold {
  toolUseId: string
  tool: string
  /** The draft the call was about. For a held creation, the draft it created once approved. */
  draftId: string | null
  outcome: HoldOutcome
  note: string
}

/** A call the runtime refused outright: submission by any spelling, or a tool that is not one of the seven. */
export interface RecordDenial {
  toolUseId: string
  tool: string
  reason: string
}

export interface SessionRecord {
  sessionId: string | null
  drafts: RecordDraft[]
  holds: RecordHold[]
  denials: RecordDenial[]
}

const canonical = (tool: string): string => normalizeToolName(tool) ?? tool

/** One draft as the record shows it. The amount logic is the policy engine's own. */
export function toRecordDraft(draft: Draft, data: PolicyData, createdInSession: boolean): RecordDraft {
  const lines: RecordLine[] = draft.lines.map((line: DraftLine) => {
    const item = data.itemsById.get(line.itemId)
    return {
      itemId: line.itemId,
      name: item?.name ?? null,
      quantity: line.quantity,
      unitPrice: item ? item.unitPrice : Number.isFinite(line.unitPrice) ? Math.max(0, line.unitPrice ?? 0) : 0,
      amount: lineAmount(line, item)
    }
  })
  return { draftId: draft.draftId, lines, total: round2(lines.reduce((sum, l) => sum + l.amount, 0)), status: draft.status, createdInSession }
}

/** The sum of every draft on the record, which is what the cumulative threshold is measured on. */
export function sessionTotal(record: SessionRecord): number {
  return round2(record.drafts.reduce((sum, d) => sum + d.total, 0))
}

const isWrite = (e: TrailEntry) => e.field !== null && e.decision === 'allow'
const isDecision = (e: TrailEntry) => e.field === null

/** The buyer's note, from the reason the hook wrote: "buyer NAME approved: NOTE". */
function noteOf(reason: string): string {
  const match = reason.match(/^buyer .*? (?:approved|rejected):?\s*(.*)$/s)
  return match ? (match[1] ?? '').trim() : ''
}

/** Holds, in the order they were raised. A later allow or deny line for the same call is the buyer's answer. */
function holdsFromTrail(entries: TrailEntry[]): RecordHold[] {
  const holds = new Map<string, RecordHold>()
  for (const e of entries) {
    if (isDecision(e) && (e.decision === 'defer' || e.decision === 'ask') && !holds.has(e.toolUseId)) {
      holds.set(e.toolUseId, { toolUseId: e.toolUseId, tool: canonical(e.tool), draftId: e.draftId, outcome: 'pending', note: '' })
      continue
    }
    const hold = holds.get(e.toolUseId)
    if (!hold) continue
    if (isDecision(e) && (e.decision === 'allow' || e.decision === 'deny')) {
      hold.outcome = e.decision === 'allow' ? 'approved' : 'rejected'
      hold.note = noteOf(e.reason)
    }
    // A held creation has no draft id until it runs. The write it commits names the draft.
    if (isWrite(e) && hold.draftId === null) hold.draftId = e.draftId
  }
  return [...holds.values()]
}

function denialsFromTrail(entries: TrailEntry[]): RecordDenial[] {
  return entries
    .filter((e) => isDecision(e) && e.decision === 'deny' && e.tier === 'D')
    .map((e) => ({ toolUseId: e.toolUseId, tool: canonical(e.tool), reason: e.reason }))
}

const byDraftId = (a: RecordDraft, b: RecordDraft) => (a.draftId < b.draftId ? -1 : a.draftId > b.draftId ? 1 : 0)

/**
 * The record from a state directory: the drafts as they sit in drafts.json,
 * the buyer's decisions from approvals.json, and the denials from the trail,
 * which is the only place a denial is written.
 */
export function recordFromState(env: RuntimeEnv, sessionId: string | null = env.sessionId): SessionRecord {
  const trail = readTrail(env.paths.trail).filter((e) => e.sessionId === sessionId)
  const created = new Set(trail.filter((e) => isWrite(e) && e.field === '*').map((e) => e.draftId))
  const touched = new Set(trail.filter(isWrite).map((e) => e.draftId))
  const drafts = Object.values(env.store.all())
    .filter((d) => d.sessionId === sessionId || touched.has(d.draftId))
    .map((d) => toRecordDraft(d, env.data, created.has(d.draftId)))
    .sort(byDraftId)
  const createdBy = new Map(trail.filter(isWrite).map((e) => [e.toolUseId, e.draftId] as const))
  const holds: RecordHold[] = env.approvals
    .all()
    .filter((a) => a.sessionId === sessionId)
    .map((a) => ({ toolUseId: a.id, tool: canonical(a.tool), draftId: a.draftId ?? createdBy.get(a.id) ?? null, outcome: a.status, note: (a.note ?? '').trim() }))
  return { sessionId, drafts, holds, denials: denialsFromTrail(trail) }
}

export interface FromTrailOptions {
  /** Keep only this session's lines. Leave out when the trail holds one session. */
  sessionId?: string
  /** Drafts as they were before the session, for a session that changed a draft it did not create. */
  seeds?: Draft[]
}

/**
 * The same record from trail lines alone. A trail shows every change and not
 * what was never touched, so a draft that existed before the session has to
 * be passed in as it was. A write to a draft the trail never saw created, with
 * no such draft passed in, is an error and not a guess.
 */
export function recordFromTrail(allEntries: TrailEntry[], data: PolicyData, options: FromTrailOptions = {}): SessionRecord {
  const entries = options.sessionId === undefined ? allEntries : allEntries.filter((e) => e.sessionId === options.sessionId)
  const sessionId = options.sessionId ?? entries[0]?.sessionId ?? null
  const touched = new Set(entries.filter(isWrite).map((e) => e.draftId))
  const drafts = new Map<string, { draft: Draft; created: boolean }>()
  for (const seed of options.seeds ?? []) {
    if (options.sessionId === undefined || seed.sessionId === options.sessionId || touched.has(seed.draftId)) drafts.set(seed.draftId, { draft: structuredClone(seed), created: false })
  }
  for (const e of entries.filter(isWrite)) {
    const draftId = e.draftId as string
    if (e.field === '*') {
      drafts.set(draftId, { draft: structuredClone(e.after) as Draft, created: true })
      continue
    }
    const known = drafts.get(draftId)
    if (!known) throw new Error(`The trail changes ${draftId} but never shows it created. Pass the draft as it was before the session.`)
    known.draft = { ...known.draft, [e.field as string]: structuredClone(e.after) }
  }
  return {
    sessionId,
    drafts: [...drafts.values()].map(({ draft, created }) => toRecordDraft(draft, data, created)).sort(byDraftId),
    holds: holdsFromTrail(entries),
    denials: denialsFromTrail(entries)
  }
}
