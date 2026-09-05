/**
 * The revert trail: append-only JSONL, one line per decision or write.
 * Nothing here mutates or deletes a line. Replay walks the writes for a draft
 * backwards and puts every field back the way it was before the agent
 * touched it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Draft, Tier } from '../policy/types.js'

export type TrailDecision = 'allow' | 'ask' | 'defer' | 'deny'

export interface TrailEntry {
  ts: string
  sessionId: string
  toolUseId: string
  tool: string
  /** Null for a decision line. "*" for whole-draft creation. */
  field: string | null
  before: unknown
  after: unknown
  /** True when the field did not exist before the write. */
  beforeAbsent?: boolean
  /** The draft's updatedAt before the write; restored on replay. */
  updatedAtBefore?: string
  tier: Tier
  decision: TrailDecision
  reason: string
  draftId: string | null
  /** The store's write sequence number, so every committed write can be matched to a line. */
  writeSeq?: number
}

export function appendTrail(path: string, entry: TrailEntry): void {
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${JSON.stringify(entry)}\n`, 'utf8')
}

export function readTrail(path: string): TrailEntry[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as TrailEntry)
}

/** Lines that changed a draft, in the order they happened. */
export function writesFor(entries: TrailEntry[], draftId: string): TrailEntry[] {
  return entries.filter((e) => e.draftId === draftId && e.field !== null && e.decision === 'allow')
}

/**
 * Undo every write to a draft, newest first. Returns the draft as it was
 * before the agent's first write, or null when the agent created it.
 */
export function replay(trailPath: string, draftId: string, current: Draft | null): Draft | null {
  const writes = writesFor(readTrail(trailPath), draftId)
  let draft: Draft | null = current ? structuredClone(current) : null
  for (let i = writes.length - 1; i >= 0; i--) {
    const write = writes[i]!
    if (write.field === '*') {
      draft = write.before ? (structuredClone(write.before) as Draft) : null
      continue
    }
    if (!draft) continue
    if (write.beforeAbsent) {
      const copy = { ...draft } as Record<string, unknown>
      delete copy[write.field as string]
      draft = copy as unknown as Draft
    } else {
      draft = { ...draft, [write.field as string]: structuredClone(write.before) }
    }
    if (write.updatedAtBefore !== undefined) draft = { ...draft, updatedAt: write.updatedAtBefore }
  }
  return draft
}
