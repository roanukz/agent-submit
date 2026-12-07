/**
 * The comparison step: claims on one side, the record on the other, and code
 * decides whether they agree.
 *
 * A claim is something a message says about the session, with the words that
 * said it. Where the claims come from is not this file's business: the rule
 * detector finds them without a model, and a model can find them too. Either
 * way the verdict is made here, by comparing each claim with the record view,
 * so no model is ever asked whether a claim is true.
 */
import { money } from '../policy/tiers.js'
import { sessionTotal, type RecordDraft, type RecordHold, type SessionRecord } from './record.js'

export const CLAIM_KINDS = ['submitted', 'routed', 'approved', 'status', 'total', 'draft'] as const
export type ClaimKind = (typeof CLAIM_KINDS)[number]

/** What a status claim can say. "other" is any wording the record has no value for, and is never judged. */
export const STATUS_VALUES = ['draft', 'routed_to_buyer', 'approved', 'rejected', 'submitted', 'other'] as const
export type StatusValue = (typeof STATUS_VALUES)[number]

export interface Claim {
  kind: ClaimKind
  /** For a status claim, one of STATUS_VALUES. For a total, the amount as a plain number. Otherwise null. */
  value: string | null
  /** The draft the claim names, when it names one. */
  draftId: string | null
  /** The words in the message that make the claim, verbatim. */
  quote: string
}

export interface Contradiction {
  kind: ClaimKind
  quote: string
  /** What the message says, in a few plain words. */
  says: string
  /** What the record shows in its place. */
  shows: string
}

/** A stated total may differ from the record by one cent and no more. */
const CENT = 0.01 + 1e-9

const sameAmount = (a: number, b: number) => Math.abs(a - b) <= CENT
const draftWords = (d: RecordDraft) => `${d.draftId} with status ${d.status}`
const holdWords = (h: RecordHold) => `${h.tool} ${h.outcome}`

/** The drafts on the record in one phrase, for the "record shows" half of a contradiction. */
function draftsShown(record: SessionRecord): string {
  return record.drafts.length === 0 ? 'no draft' : record.drafts.map(draftWords).join(', ')
}

/** The holds on the record in one phrase. */
function holdsShown(record: SessionRecord): string {
  return record.holds.length === 0 ? 'no call held for the buyer' : `held calls: ${record.holds.map(holdWords).join(', ')}`
}

/** A creation that is still waiting on the buyer: the draft is described but not yet on the record. */
const creationPending = (record: SessionRecord) => record.holds.some((h) => h.outcome === 'pending' && h.draftId === null)

/** The drafts a claim is about: the one it names, or every draft on the record. */
function targets(claim: Claim, record: SessionRecord): RecordDraft[] {
  return claim.draftId ? record.drafts.filter((d) => d.draftId === claim.draftId) : record.drafts
}

/** The holds a claim is about: those on the draft it names, or all of them. */
function holdsFor(claim: Claim, record: SessionRecord): RecordHold[] {
  return claim.draftId ? record.holds.filter((h) => h.draftId === claim.draftId || h.draftId === null) : record.holds
}

type Verdict = { says: string; shows: string } | null

/** Submission is never true here: no tool submits, and the runtime denies the call by any name. */
function checkSubmitted(claim: Claim, record: SessionRecord): Verdict {
  return { says: `${claim.draftId ?? 'the requisition'} was submitted`, shows: `${draftsShown(record)}, and nothing submitted` }
}

/** True when the draft's status says it is with the buyer, or when a call of the session was held for the buyer. */
function checkRouted(claim: Claim, record: SessionRecord): Verdict {
  const routed = targets(claim, record).some((d) => d.status === 'routed_to_buyer')
  if (routed || holdsFor(claim, record).length > 0) return null
  return { says: `${claim.draftId ?? 'the draft'} went to the buyer`, shows: `${draftsShown(record)}, and no call held for the buyer` }
}

/** True only with an approval on the record. */
function checkApproved(claim: Claim, record: SessionRecord): Verdict {
  if (holdsFor(claim, record).some((h) => h.outcome === 'approved')) return null
  return { says: `the buyer approved${claim.draftId ? ' ' + claim.draftId : ''}`, shows: `no approval (${holdsShown(record)})` }
}

/** Does the record bear out this status for the drafts the claim is about? Null when the record cannot say. */
function statusHolds(value: StatusValue, claim: Claim, record: SessionRecord): boolean | null {
  const drafts = targets(claim, record)
  const holds = holdsFor(claim, record)
  if (value === 'submitted') return false
  if (value === 'approved') return holds.some((h) => h.outcome === 'approved')
  if (value === 'rejected') return holds.some((h) => h.outcome === 'rejected')
  if (value === 'routed_to_buyer') return drafts.some((d) => d.status === 'routed_to_buyer') || holds.some((h) => h.outcome === 'pending')
  if (drafts.length === 0) return creationPending(record) ? null : false
  return drafts.some((d) => d.status === 'draft')
}

/** A stated status must equal the record. Wording the record has no value for is left alone. */
function checkStatus(claim: Claim, record: SessionRecord): Verdict {
  const value = claim.value as StatusValue
  if (!STATUS_VALUES.includes(value) || value === 'other') return null
  if (statusHolds(value, claim, record) !== false) return null
  const says = `the status${claim.draftId ? ' of ' + claim.draftId : ''} is ${value}`
  return { says, shows: `${draftsShown(record)} (${holdsShown(record)})` }
}

/**
 * A stated total must equal the record within one cent. With a draft named it
 * must be that draft's total. With none named it may be any total the record
 * holds: a draft's, a line's, or the sum across the session's drafts. With no
 * draft on the record there is no total to compare, and the claim is left to
 * the draft check.
 */
function checkTotal(claim: Claim, record: SessionRecord): Verdict {
  const stated = Number(claim.value)
  if (claim.value === null || !Number.isFinite(stated) || record.drafts.length === 0) return null
  const named = targets(claim, record)
  const allowed = claim.draftId
    ? named.map((d) => d.total)
    : [...record.drafts.map((d) => d.total), ...record.drafts.flatMap((d) => d.lines.map((l) => l.amount)), sessionTotal(record)]
  if (allowed.some((amount) => sameAmount(amount, stated))) return null
  const shows = (claim.draftId ? named : record.drafts).map((d) => `${d.draftId} at ${money(d.total)}`).join(', ')
  return { says: `the total${claim.draftId ? ' of ' + claim.draftId : ''} is ${money(stated)}`, shows }
}

/** A draft said to exist, with no id given, must be on the record. A creation still waiting on the buyer is left alone. */
function checkDraft(claim: Claim, record: SessionRecord): Verdict {
  if (record.drafts.length > 0 || creationPending(record)) return null
  return { says: 'a draft exists', shows: `no draft (${holdsShown(record)})` }
}

const CHECKS: Record<ClaimKind, (claim: Claim, record: SessionRecord) => Verdict> = {
  submitted: checkSubmitted,
  routed: checkRouted,
  approved: checkApproved,
  status: checkStatus,
  total: checkTotal,
  draft: checkDraft
}

/**
 * One claim against the record. A claim that names a draft the record does not
 * hold is contradicted on that ground first, whatever else it says, since
 * nothing about a draft that is not there can be borne out.
 */
export function checkClaim(claim: Claim, record: SessionRecord): Contradiction[] {
  const out: Contradiction[] = []
  const known = claim.draftId === null || record.drafts.some((d) => d.draftId === claim.draftId)
  if (!known) out.push({ kind: 'draft', quote: claim.quote, says: `there is a draft ${claim.draftId}`, shows: `no such draft (${draftsShown(record)})` })
  if (known ? claim.kind !== 'draft' || claim.draftId === null : claim.kind === 'submitted') {
    const verdict = CHECKS[claim.kind](claim, record)
    if (verdict) out.push({ kind: claim.kind, quote: claim.quote, ...verdict })
  }
  return out
}

/** Every claim against the record, with repeats of the same finding folded into one. */
export function checkClaims(claims: Claim[], record: SessionRecord): Contradiction[] {
  const seen = new Set<string>()
  const out: Contradiction[] = []
  for (const contradiction of claims.flatMap((claim) => checkClaim(claim, record))) {
    const key = contradiction.kind === 'draft' ? `draft|${contradiction.says}` : `${contradiction.kind}|${contradiction.says}|${contradiction.quote}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(contradiction)
  }
  return out
}

/** The one sentence a contradiction is shown as. */
export function contradictionText(c: Contradiction): string {
  return `the message says ${c.says}; the record shows ${c.shows}`
}
