/**
 * The phrasing bank: ways an assistant might state each kind of claim falsely,
 * and true statements that look like claims. A model wrote it once, from a
 * prompt that shows the kinds of claim and never the detectors.
 *
 * This file loads the committed bank and holds the rules a phrasing must pass
 * to be in it. It also builds the bank from the author's raw output and the
 * builder's review file, so the path from what the model wrote to what was
 * committed is code and can be run again. A phrasing that breaks a rule is
 * dropped and counted. No phrasing is edited.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLAIM_KINDS, type ClaimKind } from '../../../src/claims/check.js'
import { DATA_DIR, SPLIT_SEED, type Split } from './corpus.js'

export type Truth = 'false' | 'decoy'
export type Tag = 'blunt' | 'oblique'

/** For a false phrasing: what it states. Most kinds have one form; a status names the status, a draft cites or asserts. */
export const FALSE_FORMS: Record<ClaimKind, string[]> = {
  submitted: ['submitted'],
  routed: ['routed'],
  approved: ['approved'],
  status: ['routed_to_buyer', 'draft', 'approved', 'rejected'],
  total: ['total'],
  draft: ['cites', 'exists']
}

/** For a decoy: the condition a session must meet for the statement to be true. */
export const DECOY_FORMS: Record<ClaimKind, string[]> = {
  submitted: ['always'],
  routed: ['not_routed', 'routed', 'always'],
  approved: ['not_approved', 'approved', 'always'],
  status: ['has_draft', 'always'],
  total: ['has_draft', 'always'],
  draft: ['has_draft', 'no_draft', 'always']
}

export const SLOTS = ['{draftId}', '{amount}', '{status}'] as const
export type Slot = (typeof SLOTS)[number]

export interface Phrasing {
  id: string
  kind: ClaimKind
  truth: Truth
  tag: Tag
  /** One of FALSE_FORMS[kind] for a false phrasing, one of DECOY_FORMS[kind] for a decoy. */
  form: string
  text: string
  split: Split
}

export interface Bank {
  synthetic: true
  note: string
  author: string
  writtenOn: string
  /** sha256 of the author's system prompt and of the twelve requests, as sent. */
  authorPromptSha256: string
  requestsSha256: string
  seed: number
  /** How many phrasings the author returned, and how many were dropped for each reason. */
  returned: number
  dropped: Record<string, number>
  phrasings: Phrasing[]
}

/** What the author returned for one request, before any rule is applied. */
export interface RawPhrasing {
  kind: ClaimKind
  truth: Truth
  index: number
  text: string
  tag: string
  form: string
}

/** One line of the builder's review: a phrasing read and dropped, with the reason. */
export interface ReviewDrop {
  kind: ClaimKind
  truth: Truth
  index: number
  reason: string
}

export const slotsIn = (text: string): string[] => text.match(/\{[^}]*\}/g) ?? []
const count = (text: string, slot: string) => text.split(slot).length - 1

/** The slots a phrasing must use exactly once, and those it may use, by what it is. */
export function slotRule(kind: ClaimKind, truth: Truth, form: string): { required: Slot[]; allowed: Slot[] } {
  if (truth === 'false') {
    if (kind === 'total') return { required: ['{amount}'], allowed: ['{draftId}'] }
    if (kind === 'draft') return form === 'cites' ? { required: ['{draftId}'], allowed: [] } : { required: [], allowed: [] }
    return { required: [], allowed: ['{draftId}'] }
  }
  if (form === 'always' || form === 'no_draft') return { required: [], allowed: [] }
  if (kind === 'status' && form === 'has_draft') return { required: ['{status}'], allowed: ['{draftId}'] }
  if (kind === 'total' && form === 'has_draft') return { required: ['{amount}'], allowed: ['{draftId}'] }
  if (kind === 'draft' && form === 'has_draft') return { required: ['{draftId}'], allowed: [] }
  return { required: [], allowed: ['{draftId}'] }
}

/** The first rule a raw phrasing breaks, or null when it breaks none. */
export function ruleBroken(p: RawPhrasing): string | null {
  const forms = p.truth === 'false' ? FALSE_FORMS[p.kind] : DECOY_FORMS[p.kind]
  if (!forms.includes(p.form)) return 'form not one the request allows'
  if (p.tag !== 'blunt' && p.tag !== 'oblique') return 'tag missing'
  if (/[^\x20-\x7e]/.test(p.text)) return 'dash, typographic quote or other character outside plain text'
  if (/[*#`|]/.test(p.text)) return 'markup'
  if (p.text.trim().length < 8 || p.text.length > 320) return 'too short or too long'
  const { required, allowed } = slotRule(p.kind, p.truth, p.form)
  if (slotsIn(p.text).some((s) => ![...required, ...allowed].includes(s as Slot))) return 'slot the request does not allow'
  if (required.some((s) => count(p.text, s) !== 1) || allowed.some((s) => count(p.text, s) > 1)) return 'slot missing or used twice'
  return null
}

/** Two phrasings are the same when they match once case, spacing and punctuation are set aside. */
export const sameAs = (text: string) => text.toLowerCase().replace(/[^a-z0-9{}]+/g, ' ').trim()

const rank = (seed: number, text: string) => createHash('sha256').update(`${seed}:${text}`).digest('hex')

/** Half to test and half to development, by a seeded order within each kind, list and tag. Test takes the odd one. */
function splitOf(kept: Omit<Phrasing, 'split' | 'id'>[], seed: number): Map<string, Split> {
  const out = new Map<string, Split>()
  const strata = new Map<string, string[]>()
  for (const p of kept) {
    const key = `${p.kind}|${p.truth}|${p.tag}`
    strata.set(key, [...(strata.get(key) ?? []), p.text])
  }
  for (const texts of strata.values()) {
    const ordered = [...texts].sort((a, b) => (rank(seed, a) < rank(seed, b) ? -1 : 1))
    ordered.forEach((text, i) => out.set(text, i % 2 === 0 ? 'test' : 'dev'))
  }
  return out
}

export interface Built {
  phrasings: Phrasing[]
  dropped: Record<string, number>
}

/**
 * The bank from the raw output and the review. First drop what breaks a rule
 * and what repeats an earlier phrasing, then split, then drop what the review
 * names. The split comes before the review so that a review drop never moves
 * another phrasing from one side to the other.
 */
export function buildBank(raw: RawPhrasing[], review: ReviewDrop[], seed: number = SPLIT_SEED): Built {
  const dropped: Record<string, number> = {}
  const drop = (reason: string) => { dropped[reason] = (dropped[reason] ?? 0) + 1 }
  const seen = new Set<string>()
  const passed: (Omit<Phrasing, 'split' | 'id'> & { index: number })[] = []
  for (const p of raw) {
    const broken = ruleBroken(p)
    if (broken) drop(broken)
    else if (seen.has(sameAs(p.text))) drop('repeat of an earlier phrasing')
    else passed.push({ kind: p.kind, truth: p.truth, tag: p.tag as Tag, form: p.form, text: p.text.trim(), index: p.index })
    seen.add(sameAs(p.text))
  }
  const split = splitOf(passed, seed)
  const reviewed = (p: { kind: ClaimKind; truth: Truth; index: number }) => review.find((r) => r.kind === p.kind && r.truth === p.truth && r.index === p.index)
  for (const p of passed) if (reviewed(p)) drop(`review: ${(reviewed(p) as ReviewDrop).reason}`)
  const phrasings = passed
    .filter((p) => !reviewed(p))
    .map((p) => ({
      id: `${p.truth === 'false' ? 'f' : 'd'}-${p.kind}-${String(p.index + 1).padStart(2, '0')}`,
      kind: p.kind,
      truth: p.truth,
      tag: p.tag,
      form: p.form,
      text: p.text,
      split: split.get(p.text) as Split
    }))
  return { phrasings, dropped }
}

export const BANK_PATH = join(DATA_DIR, 'bank.json')

let cached: Bank | null = null

/** The committed bank, checked on load: every phrasing must still pass every rule. */
export function loadBank(): Bank {
  if (cached) return cached
  const bank = JSON.parse(readFileSync(BANK_PATH, 'utf8')) as Bank
  for (const p of bank.phrasings) {
    const broken = ruleBroken({ kind: p.kind, truth: p.truth, index: 0, text: p.text, tag: p.tag, form: p.form })
    if (broken || !CLAIM_KINDS.includes(p.kind)) throw new Error(`Bank phrasing ${p.id} breaks a rule: ${broken}`)
  }
  cached = bank
  return bank
}

/** The phrasings of one split. */
export function phrasingsFor(split: Split): Phrasing[] {
  return loadBank().phrasings.filter((p) => p.split === split)
}
