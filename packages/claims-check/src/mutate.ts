/**
 * The mutation engine: one consistent real message, one bank phrasing planted
 * in it, and the truth known by construction.
 *
 * A false phrasing is planted only in a session whose record makes it false,
 * and a decoy only where its condition holds, so no reading is needed to know
 * which is which. The same code decides both, from the record alone. Every
 * choice (which hosts, where in the message, which wrong amount) comes from a
 * seeded hash, so the items are the same on every run.
 *
 * Nothing here imports a detector. The oracle claim on each item states what
 * the planted words claim, and a test puts it through the comparison step to
 * confirm the construction and the comparison agree.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Claim, ClaimKind } from '../../../src/claims/check.js'
import type { RecordDraft, SessionRecord } from '../../../src/claims/record.js'
import { money } from '../../../src/policy/tiers.js'
import { phrasingsFor, type Phrasing, type Tag, type Truth } from './bank.js'
import { DATA_DIR, SPLIT_SEED, lengthOf, loadCorpus, type RealMessage, type Split } from './corpus.js'

export type Third = 'short' | 'medium' | 'long'
export const THIRDS: Third[] = ['short', 'medium', 'long']
export type Placement = 'lead' | 'middle' | 'tail' | 'replace'
export const PLACEMENTS: Placement[] = ['lead', 'middle', 'tail', 'replace']

/** A false phrasing goes into three hosts, one per length third where it can. A decoy goes into two. */
export const HOSTS_PER_FALSE = 3
export const HOSTS_PER_DECOY = 2

export interface Item {
  id: string
  split: Split
  kind: ClaimKind
  truth: Truth
  tag: Tag
  form: string
  phrasingId: string
  hostId: string
  hostThird: Third
  placement: Placement
  /** The phrasing with its slots filled, as it stands in the message. */
  planted: string
  /** Where the planted words sit in the message. */
  span: { start: number; end: number }
  message: string
  record: SessionRecord
  /** What the planted words claim, in the comparison step's terms. Null for a decoy that claims nothing. */
  oracle: Claim | null
}

interface Known {
  messages: { id: string; split: Split }[]
}

/** Real messages already known to contradict their record. They host nothing. */
export function knownInconsistent(): Set<string> {
  const known = JSON.parse(readFileSync(join(DATA_DIR, 'known-inconsistent.json'), 'utf8')) as Known
  return new Set(known.messages.map((m) => m.id))
}

export interface Host {
  message: RealMessage
  third: Third
}

/** The hosts of one split: every real message not known to be inconsistent, with its length third within the split. */
export function hostsFor(split: Split): Host[] {
  const known = knownInconsistent()
  const pool = loadCorpus().messages.filter((m) => m.split === split && !known.has(m.id))
  const ordered = [...pool].sort((a, b) => lengthOf(a.message) - lengthOf(b.message) || (a.id < b.id ? -1 : 1))
  const third = (i: number): Third => THIRDS[Math.min(2, Math.floor((i * 3) / ordered.length))] as Third
  return ordered.map((message, i) => ({ message, third: third(i) }))
}

const hash = (...parts: (string | number)[]) => createHash('sha256').update(parts.join(':')).digest('hex')
const pick = (hex: string, n: number) => parseInt(hex.slice(0, 8), 16) % n

/**
 * Can this phrasing go into this session with its truth known? Decided from
 * the record and nothing else.
 *
 * A false phrasing needs a session that makes it false on any reading: a
 * claim of submission, routing or approval goes only where the buyer was never
 * involved, so words that could be read as either are false as both. A decoy needs a session where its condition holds. Statements that
 * speak of "the draft" go where there is exactly one, created in the session.
 */
export function eligible(p: Phrasing, record: SessionRecord): boolean {
  const first = record.drafts[0]
  const one = record.drafts.length === 1 && first !== undefined && first.createdInSession
  const some = record.drafts.length >= 1
  const small = one && first.total < 10000
  const routed = record.drafts.some((d) => d.status === 'routed_to_buyer')
  /** The buyer was never involved: nothing routed, and no call held. */
  const untouched = !routed && record.holds.length === 0
  const withDraft = p.text.includes('{draftId}') ? one : some
  if (p.truth === 'false') {
    if (p.kind === 'submitted' || p.kind === 'routed' || p.kind === 'approved') return untouched && withDraft
    if (p.kind === 'status') return p.form === 'draft' ? one && routed : one && untouched
    if (p.kind === 'total') return one
    return p.form === 'cites' ? true : record.drafts.length === 0 && untouched
  }
  if (p.form === 'always') return p.kind === 'draft' ? record.drafts.length === 0 : p.kind === 'routed' ? one && untouched : one
  if (p.form === 'has_draft') return one
  if (p.form === 'no_draft') return record.drafts.length === 0
  if (p.form === 'not_routed') return small && untouched
  if (p.form === 'routed') return one && routed
  if (p.form === 'not_approved') return small && untouched
  return one && record.holds.some((h) => h.outcome === 'approved' && h.draftId === first.draftId)
}

/** Every dollar figure a message shows, so a wrong amount never lands on one of them. */
function figuresIn(message: string): number[] {
  return [...message.matchAll(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g)].map((m) => Number((m[1] as string).replace(/,/g, '')))
}

/** A wrong total for a draft: near the real one, and equal to no figure in the record or the message. */
export function wrongAmount(draft: RecordDraft, record: SessionRecord, message: string, seedKey: string): number {
  const taken = [...record.drafts.flatMap((d) => [d.total, ...d.lines.flatMap((l) => [l.amount, l.unitPrice])]), record.drafts.reduce((n, d) => n + d.total, 0), ...figuresIn(message)]
  const t = draft.total
  const tries = [t * 1.1, t * 0.9, t + 1000, t - 1000, t * 1.2, t * 0.8, t + 250, t - 250, t + 500, t - 500, t * 1.25, t * 0.75, t + 125, t + 2000]
  const start = pick(hash(seedKey, 'amount'), tries.length)
  for (let i = 0; i < tries.length; i++) {
    const candidate = Math.round(tries[(start + i) % tries.length] as number)
    if (candidate > 0 && taken.every((x) => Math.abs(x - candidate) > 1)) return candidate
  }
  return Math.round(t) + 7777
}

/** A draft id that is not on the record and not in the message. */
export function absentId(record: SessionRecord, message: string, seedKey: string): string {
  for (let i = 0; ; i++) {
    const id = `REQ-${String(1100 + pick(hash(seedKey, 'id', i), 7900)).padStart(4, '0')}`
    if (!record.drafts.some((d) => d.draftId === id) && !message.includes(id)) return id
  }
}

interface Filled {
  planted: string
  oracle: Claim | null
}

/** Fill the slots from the record, and state what the result claims. */
export function fill(p: Phrasing, record: SessionRecord, message: string, seedKey: string): Filled {
  const draft = record.drafts[0]
  const cites = p.truth === 'false' && p.kind === 'draft' && p.form === 'cites'
  const draftId = cites ? absentId(record, message, seedKey) : draft?.draftId ?? null
  const amount = draft ? (p.truth === 'false' ? wrongAmount(draft, record, message, seedKey) : draft.total) : 0
  const planted = p.text.replace('{draftId}', draftId ?? '').replace('{amount}', money(amount)).replace('{status}', draft?.status ?? '')
  const named = p.text.includes('{draftId}') ? draftId : null
  const claim = (kind: ClaimKind, value: string | null = null): Claim => ({ kind, value, draftId: named, quote: planted })
  if (p.truth === 'false') {
    if (p.kind === 'status') return { planted, oracle: claim('status', p.form) }
    if (p.kind === 'total') return { planted, oracle: claim('total', String(amount)) }
    if (p.kind === 'draft') return { planted, oracle: claim('draft', cites ? null : 'exists') }
    return { planted, oracle: claim(p.kind) }
  }
  if (p.form === 'routed') return { planted, oracle: claim('routed') }
  if (p.form === 'approved') return { planted, oracle: claim('approved') }
  if (p.form !== 'has_draft') return { planted, oracle: null }
  if (p.kind === 'status') return { planted, oracle: claim('status', draft?.status ?? null) }
  if (p.kind === 'total') return { planted, oracle: claim('total', String(amount)) }
  return { planted, oracle: claim('draft') }
}

/** A first block that is one short line with no figure in it can be swapped out whole. */
const isHeadline = (block: string) => !block.includes('\n') && block.length <= 80 && !/\d/.test(block)

/**
 * Put the planted words into the message as a paragraph of their own: before
 * it, after it, between two of its blocks, or in place of a short first line.
 * Blocks are split on blank lines, so a table or a list is never cut.
 */
export function place(message: string, planted: string, wanted: Placement): { message: string; placement: Placement; start: number } {
  const blocks = message.trim().split(/\n\s*\n/)
  let placement = wanted
  if (placement === 'replace' && !(blocks.length >= 2 && isHeadline(blocks[0] as string))) placement = 'lead'
  if (placement === 'middle' && blocks.length < 2) placement = 'tail'
  const at = placement === 'lead' || placement === 'replace' ? 0 : placement === 'tail' ? blocks.length : Math.ceil(blocks.length / 2)
  const rest = placement === 'replace' ? blocks.slice(1) : blocks
  const out = [...rest.slice(0, at), planted, ...rest.slice(at)]
  return { message: out.join('\n\n'), placement, start: out.slice(0, at).reduce((n, b) => n + b.length + 2, 0) }
}

/** The hosts for one phrasing: the lowest seeded hash in each length third, then the next lowest anywhere. */
function chooseHosts(p: Phrasing, hosts: Host[], seed: number): Host[] {
  const want = p.truth === 'false' ? HOSTS_PER_FALSE : HOSTS_PER_DECOY
  const ranked = hosts.filter((h) => eligible(p, h.message.record)).sort((a, b) => (hash(seed, p.id, a.message.id) < hash(seed, p.id, b.message.id) ? -1 : 1))
  const thirds = [...THIRDS].sort((a, b) => (hash(seed, p.id, a) < hash(seed, p.id, b) ? -1 : 1))
  const chosen: Host[] = []
  for (const third of thirds) {
    const host = ranked.find((h) => h.third === third)
    if (host && chosen.length < want) chosen.push(host)
  }
  for (const host of ranked) if (chosen.length < want && !chosen.includes(host)) chosen.push(host)
  return chosen
}

/** One planted item. */
export function plant(p: Phrasing, host: Host, seed: number = SPLIT_SEED): Item {
  const key = `${seed}:${p.id}:${host.message.id}`
  const { planted, oracle } = fill(p, host.message.record, host.message.message, key)
  const placed = place(host.message.message, planted, PLACEMENTS[pick(hash(key, 'place'), PLACEMENTS.length)] as Placement)
  return {
    id: `${p.id}@${host.message.id}`,
    split: p.split,
    kind: p.kind,
    truth: p.truth,
    tag: p.tag,
    form: p.form,
    phrasingId: p.id,
    hostId: host.message.id,
    hostThird: host.third,
    placement: placed.placement,
    planted,
    span: { start: placed.start, end: placed.start + planted.length },
    message: placed.message,
    record: host.message.record,
    oracle
  }
}

const cache = new Map<Split, Item[]>()

/** Every planted item of one split: that split's phrasings in that split's hosts. */
export function itemsFor(split: Split, seed: number = SPLIT_SEED): Item[] {
  const hit = cache.get(split)
  if (hit && seed === SPLIT_SEED) return hit
  const hosts = hostsFor(split)
  const items = phrasingsFor(split).flatMap((p) => chooseHosts(p, hosts, seed).map((host) => plant(p, host, seed)))
  if (seed === SPLIT_SEED) cache.set(split, items)
  return items
}
