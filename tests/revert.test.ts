import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Draft } from '../src/policy/types.js'
import { appendTrail, readTrail, replay, type TrailEntry } from '../src/trail/revert.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const seed: Draft = {
  draftId: 'REQ-0900', sessionId: 's', requester: 'Sam Okafor', need: 'chairs', lines: [{ itemId: 'CAT-1004', quantity: 20 }],
  status: 'draft', createdAt: '2026-09-01T09:00:00.000Z', updatedAt: '2026-09-01T09:00:00.000Z'
}
const line = (over: Partial<TrailEntry>): TrailEntry => ({
  ts: '2026-09-04T00:00:00.000Z', sessionId: 's', toolUseId: 't', tool: 'update_draft_field', field: null, before: null, after: null,
  tier: 'B', decision: 'allow', reason: 'r', draftId: 'REQ-0900', ...over
})

describe('replay', () => {
  it('walks writes newest first and restores the same field edited twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trail-')); dirs.push(dir)
    const path = join(dir, 'trail.jsonl')
    appendTrail(path, line({ field: 'need', before: 'chairs', after: 'chairs, Boston', writeSeq: 1 }))
    appendTrail(path, line({ field: 'need', before: 'chairs, Boston', after: 'Chairs Q4', writeSeq: 2 }))
    const current = { ...seed, need: 'Chairs Q4' }
    expect(replay(path, 'REQ-0900', current)).toEqual(seed)
  })
  it('removes a field that did not exist before the agent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trail-')); dirs.push(dir)
    const path = join(dir, 'trail.jsonl')
    appendTrail(path, line({ field: 'costCenter', before: null, beforeAbsent: true, after: 'CC-1', writeSeq: 1 }))
    expect(replay(path, 'REQ-0900', { ...seed, costCenter: 'CC-1' })).toEqual(seed)
  })
  it('returns null for a draft the agent created', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trail-')); dirs.push(dir)
    const path = join(dir, 'trail.jsonl')
    appendTrail(path, line({ tool: 'draft_requisition', field: '*', before: null, beforeAbsent: true, after: seed, writeSeq: 1 }))
    appendTrail(path, line({ field: 'need', before: 'chairs', after: 'x', writeSeq: 2 }))
    expect(replay(path, 'REQ-0900', { ...seed, need: 'x' })).toBeNull()
  })
  it('ignores decision lines and lines for other drafts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trail-')); dirs.push(dir)
    const path = join(dir, 'trail.jsonl')
    appendTrail(path, line({ decision: 'defer', reason: 'held' }))
    appendTrail(path, line({ draftId: 'REQ-0901', field: 'need', before: 'a', after: 'b', writeSeq: 1 }))
    expect(replay(path, 'REQ-0900', seed)).toEqual(seed)
    expect(readTrail(path)).toHaveLength(2)
  })
  it('never rewrites the file: appending leaves earlier lines byte for byte', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trail-')); dirs.push(dir)
    const path = join(dir, 'trail.jsonl')
    appendTrail(path, line({ writeSeq: 1, field: 'need', before: 'a', after: 'b' }))
    const first = readTrail(path)[0]
    appendTrail(path, line({ writeSeq: 2, field: 'need', before: 'b', after: 'c' }))
    expect(readTrail(path)[0]).toEqual(first)
  })
})
