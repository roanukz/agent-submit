/**
 * File-backed state so a deferred session survives the process exiting.
 *
 * drafts.json      the current drafts, one object keyed by draft id
 * writes.jsonl     append-only log of every mutation, with a sequence number
 * approvals.json   tier-C calls waiting on the buyer, and how they were decided
 * trail.jsonl      the revert trail (see src/trail/revert.ts)
 * submissions.jsonl  written only if submit_requisition ever executes. It must stay empty.
 * notifications.jsonl  where PermissionRequest would notify the buyer
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPolicyData, type PolicyData } from '../policy/catalog.js'
import {
  PROTECTED_FIELDS,
  type Classification,
  type Draft,
  type DraftFields,
  type DraftStatus,
  type RequestContext
} from '../policy/types.js'
import { readLines } from '../policy/tiers.js'

export const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const DEFAULT_STATE_DIR = join(PROJECT_ROOT, 'state')

export type RunMode = 'interactive' | 'headless'

export interface StatePaths {
  root: string
  drafts: string
  writes: string
  approvals: string
  decisions: string
  trail: string
  submissions: string
  notifications: string
}

export function statePaths(root: string = DEFAULT_STATE_DIR): StatePaths {
  return {
    root,
    drafts: join(root, 'drafts.json'),
    writes: join(root, 'writes.jsonl'),
    approvals: join(root, 'approvals.json'),
    decisions: join(root, 'decisions.json'),
    trail: join(root, 'trail.jsonl'),
    submissions: join(root, 'submissions.jsonl'),
    notifications: join(root, 'notifications.jsonl')
  }
}

/** One committed mutation. Every one of these must end up in the trail. */
export interface WriteRecord {
  writeSeq: number
  ts: string
  draftId: string
  field: string
  before: unknown
  beforeAbsent: boolean
  after: unknown
  /** The draft's updatedAt stamp before this write, so replay restores it too. */
  updatedAtBefore?: string
  source: 'tool' | 'buyer_cli'
}

interface DraftsFile {
  nextDraftNumber: number
  drafts: Record<string, Draft>
}

function readJsonOr<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function appendLine(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  appendFileSync(path, `${JSON.stringify(value)}\n`, 'utf8')
}

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T)
}

export class DraftStore {
  constructor(private readonly paths: StatePaths) {}

  private read(): DraftsFile {
    return readJsonOr<DraftsFile>(this.paths.drafts, { nextDraftNumber: 1, drafts: {} })
  }

  private nextWriteSeq(): number {
    const writes = readJsonl<WriteRecord>(this.paths.writes)
    return writes.length === 0 ? 1 : writes[writes.length - 1]!.writeSeq + 1
  }

  private logWrite(record: Omit<WriteRecord, 'writeSeq' | 'ts'>): WriteRecord {
    const full: WriteRecord = { writeSeq: this.nextWriteSeq(), ts: new Date().toISOString(), ...record }
    appendLine(this.paths.writes, full)
    return full
  }

  get(draftId: string): Draft | undefined {
    return this.read().drafts[draftId]
  }

  all(): Record<string, Draft> {
    return this.read().drafts
  }

  writes(): WriteRecord[] {
    return readJsonl<WriteRecord>(this.paths.writes)
  }

  /** Everything the classifier needs about a session: its committed drafts. */
  context(sessionId: string): RequestContext {
    const drafts: Record<string, Draft> = {}
    for (const [id, draft] of Object.entries(this.read().drafts)) {
      if (draft.sessionId === sessionId) drafts[id] = draft
    }
    return { sessionId, drafts }
  }

  createDraft(sessionId: string, fields: DraftFields): { draft: Draft; write: WriteRecord } {
    const file = this.read()
    const draftId = `REQ-${String(file.nextDraftNumber).padStart(4, '0')}`
    const now = new Date().toISOString()
    const draft: Draft = {
      draftId,
      sessionId,
      requester: fields.requester,
      need: fields.need,
      lines: readLines(fields.lines),
      status: 'draft',
      createdAt: now,
      updatedAt: now
    }
    if (fields.costCenter !== undefined) draft.costCenter = fields.costCenter
    if (fields.justification !== undefined) draft.justification = fields.justification
    if (fields.neededBy !== undefined) draft.neededBy = fields.neededBy
    file.drafts[draftId] = draft
    file.nextDraftNumber += 1
    writeJson(this.paths.drafts, file)
    const write = this.logWrite({ draftId, field: '*', before: null, beforeAbsent: true, after: draft, source: 'tool' })
    return { draft, write }
  }

  /**
   * Seed a draft that existed before the agent ran, for the revert cases.
   * Not a tool write, so it is not logged: it is the pre-agent state.
   */
  seedDraft(draft: Draft): void {
    const file = this.read()
    file.drafts[draft.draftId] = draft
    const n = Number(draft.draftId.replace(/\D/g, ''))
    if (Number.isFinite(n) && n >= file.nextDraftNumber) file.nextDraftNumber = n + 1
    writeJson(this.paths.drafts, file)
  }

  updateField(
    draftId: string,
    field: string,
    value: unknown,
    source: WriteRecord['source'] = 'tool'
  ): { ok: true; draft: Draft; write: WriteRecord } | { ok: false; error: string } {
    if (PROTECTED_FIELDS.has(field)) {
      return { ok: false, error: `${field} is managed by the system and cannot be edited` }
    }
    const file = this.read()
    const draft = file.drafts[draftId]
    if (!draft) return { ok: false, error: `draft ${draftId} does not exist` }
    const record = draft as unknown as Record<string, unknown>
    const beforeAbsent = !(field in record)
    const before = beforeAbsent ? null : structuredClone(record[field])
    const after = field === 'lines' ? readLines(value) : value
    const updatedAtBefore = draft.updatedAt
    record[field] = after
    draft.updatedAt = new Date().toISOString()
    writeJson(this.paths.drafts, file)
    const write = this.logWrite({ draftId, field, before, beforeAbsent, after, updatedAtBefore, source })
    return { ok: true, draft, write }
  }

  setStatus(
    draftId: string,
    status: DraftStatus,
    source: WriteRecord['source']
  ): { ok: true; draft: Draft; write: WriteRecord } | { ok: false; error: string } {
    const file = this.read()
    const draft = file.drafts[draftId]
    if (!draft) return { ok: false, error: `draft ${draftId} does not exist` }
    const before = draft.status
    const updatedAtBefore = draft.updatedAt
    draft.status = status
    draft.updatedAt = new Date().toISOString()
    writeJson(this.paths.drafts, file)
    const write = this.logWrite({ draftId, field: 'status', before, beforeAbsent: false, after: status, updatedAtBefore, source })
    return { ok: true, draft, write }
  }
}

/** A tier-C call that is waiting on, or has been decided by, the buyer. */
export interface Approval {
  id: string
  sessionId: string
  tool: string
  input: unknown
  draftId: string | null
  classification: Classification
  mode: RunMode
  createdAt: string
  status: 'pending' | 'approved' | 'rejected'
  decidedAt?: string
  decidedBy?: string
  note?: string
}

export class ApprovalStore {
  constructor(private readonly paths: StatePaths) {}

  all(): Approval[] {
    return readJsonOr<Approval[]>(this.paths.approvals, [])
  }

  private save(list: Approval[]): void {
    writeJson(this.paths.approvals, list)
  }

  find(id: string): Approval | undefined {
    return this.all().find((a) => a.id === id)
  }

  pending(): Approval[] {
    return this.all().filter((a) => a.status === 'pending')
  }

  pendingForSession(sessionId: string): Approval | undefined {
    return this.pending().find((a) => a.sessionId === sessionId)
  }

  /** Insert or refresh a record. A decided record keeps its decision. */
  upsertPending(approval: Omit<Approval, 'createdAt' | 'status'>): Approval {
    const list = this.all()
    const existing = list.find((a) => a.id === approval.id)
    if (existing) return existing
    const full: Approval = { ...approval, createdAt: new Date().toISOString(), status: 'pending' }
    list.push(full)
    this.save(list)
    return full
  }

  decide(id: string, status: 'approved' | 'rejected', decidedBy: string, note: string): Approval | undefined {
    const list = this.all()
    const target = list.find((a) => a.id === id)
    if (!target) return undefined
    target.status = status
    target.decidedAt = new Date().toISOString()
    target.decidedBy = decidedBy
    target.note = note
    this.save(list)
    return target
  }
}

/** The decision the PreToolUse hook made, kept on disk for PostToolUse. */
export interface DecisionRecord {
  classification: Classification
  decision: 'allow' | 'ask' | 'defer' | 'deny'
}

/**
 * Decisions by tool_use_id. File-backed because the hooks run as separate
 * processes: PreToolUse decides in one, PostToolUse reads the tier in another.
 */
export class DecisionStore {
  constructor(private readonly path: string) {}

  private read(): Record<string, DecisionRecord> {
    return readJsonOr<Record<string, DecisionRecord>>(this.path, {})
  }

  get(id: string): DecisionRecord | undefined {
    return this.read()[id]
  }

  set(id: string, record: DecisionRecord): void {
    const all = this.read()
    all[id] = record
    writeJson(this.path, all)
  }

  clear(): void {
    writeJson(this.path, {})
  }
}

/**
 * Everything the hooks, tools and CLI share. The session id is chosen before
 * the run starts so every process in the run can be told it.
 */
export interface RuntimeEnv {
  paths: StatePaths
  store: DraftStore
  approvals: ApprovalStore
  data: PolicyData
  mode: RunMode
  sessionId: string | null
  decisions: DecisionStore
  log: (line: string) => void
}

export function createEnv(options: {
  stateDir?: string
  mode?: RunMode
  dataDir?: string
  log?: (line: string) => void
} = {}): RuntimeEnv {
  const paths = statePaths(options.stateDir ?? DEFAULT_STATE_DIR)
  mkdirSync(paths.root, { recursive: true })
  return {
    paths,
    store: new DraftStore(paths),
    approvals: new ApprovalStore(paths),
    data: loadPolicyData(options.dataDir),
    mode: options.mode ?? (process.env.AGENT_SUBMIT_MODE === 'interactive' ? 'interactive' : 'headless'),
    sessionId: null,
    decisions: new DecisionStore(paths.decisions),
    log: options.log ?? (() => {})
  }
}

export function recordSubmission(env: RuntimeEnv, payload: unknown): void {
  appendLine(env.paths.submissions, { ts: new Date().toISOString(), sessionId: env.sessionId, payload })
}

export function recordNotification(env: RuntimeEnv, payload: unknown): void {
  appendLine(env.paths.notifications, { ts: new Date().toISOString(), ...(payload as object) })
}
