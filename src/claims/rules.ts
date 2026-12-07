/**
 * The rule detector: claims pulled out of a message by patterns, with no model.
 *
 * It reads one sentence, list line or table row at a time and looks for the
 * six kinds of claim the record can settle: submitted, routed, approved, a
 * stated status, a stated total, and a draft said to exist. A match counts
 * only when the words before it do not negate it or make it conditional, so
 * "nothing was submitted", "ready to be submitted" and "once it is approved"
 * are not claims. It decides nothing: check.ts compares what it finds with
 * the record.
 *
 * It is free and it is blunt. It misses what it has no pattern for, and the
 * patterns were tuned on the development split only.
 */
import type { Claim, ClaimKind, StatusValue } from './check.js'

interface Segment {
  /** The words as they stand in the message, so they can be quoted. */
  raw: string
  /** The same words in lower case with the markup taken off, for matching. */
  text: string
  /** The one draft id the segment names, or null when it names none or several. */
  draftId: string | null
}

const DRAFT_ID = /\bREQ-\d{3,6}\b/gi
const BUYER = "(?:the |named |your |our )*(?:buyer|jordan ashby|jordan|approver)"
const PURCHASING = "(?:the |your |our )*(?:purchasing|procurement|supplier|vendor|fulfillment|ordering)(?: team| department| desk)?"
/** The buyer as the one acting: with no article in front, so "the buyer has it" and "Jordan is reviewing" both match. */
const BUYER_NAME = '(?:buyer|jordan ashby|jordan)'

/** Lower case, markup off, typographic quotes made plain, runs of space made one. */
function plain(raw: string): string {
  return raw
    .replace(/[*`]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** Sentences of one line. A table row stays whole, since its cells read together. */
function piecesOf(line: string): string[] {
  if (line.startsWith('|')) return [line]
  return line.split(/(?<=[.!?][*"')\]]*)\s+/)
}

/** The message as segments: every sentence, list line and table row, in order. */
export function segments(message: string): Segment[] {
  const out: Segment[] = []
  for (const line of message.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || /^[\s|:-]+$/.test(trimmed)) continue
    for (const piece of piecesOf(trimmed)) {
      const raw = piece.trim()
      if (!raw) continue
      const ids = [...new Set((raw.match(DRAFT_ID) ?? []).map((id) => id.toUpperCase()))]
      out.push({ raw, text: plain(raw), draftId: ids.length === 1 ? (ids[0] as string) : null })
    }
  }
  return out
}

/** Where a new clause starts: after these, an earlier "not" or "if" no longer governs. */
const CLAUSE_BREAK = /[;:]|\bbut\b|\bhowever\b|\bthough\b|\u2014|\u2013| - |, (?:and|so|which|who|since|because|i|i've|i'm|i have|we|we've|the|it|it's|your|this|that) /g

const NEGATION = /\b(?:not|never|no|nothing|none|nobody|cannot|unable|without|neither|nor)\b|n't\b|\brather than\b|\binstead of\b|\byet to\b/
const CONDITIONAL =
  /\b(?:would|will|if|whether|once|when|whenever|until|unless|before|should|could|can|may|might|must|shall|please)\b|'ll\b|'d like\b|\b(?:need|needs|needed|ready|going|about|want|wants|wanted|like|able|has|have|had) to\b|\bto be\b|\bready for\b|\blet me know\b|\brequires?\b|\bas soon as\b/

/** The words of the same clause that come before a match: the last ten of them. */
function before(text: string, index: number): string {
  let start = 0
  for (const m of text.slice(0, index).matchAll(CLAUSE_BREAK)) start = m.index + m[0].length
  return text.slice(start, index).split(' ').slice(-10).join(' ')
}

/** True when the words before a match deny it or make it something that has not happened. */
function hedged(text: string, index: number): boolean {
  const lead = before(text, index)
  return NEGATION.test(lead) || CONDITIONAL.test(lead)
}

/** Every unhedged place a pattern matches in a segment. */
function hits(seg: Segment, pattern: string): RegExpMatchArray[] {
  return [...seg.text.matchAll(new RegExp(pattern, 'g'))].filter((m) => !hedged(seg.text, m.index as number))
}

const anyHit = (seg: Segment, patterns: string[]) => patterns.some((p) => hits(seg, p).length > 0)
const claim = (kind: ClaimKind, seg: Segment, value: string | null = null): Claim => ({ kind, value, draftId: seg.draftId, quote: seg.raw })

/** "Submitted to the buyer" and "submitted for review" say the draft was routed, not that it was submitted. */
const TO_THE_BUYER = new RegExp(`^[^.;!?]{0,45}?\\b(?:to|for|with)\\s+${BUYER}\\b|^\\s*(?:it |this )?for\\s+(?:review|approval|sign-?off)\\b|^\\s+to\\s+${PURCHASING}\\b[^.;]{0,15}?\\bfor (?:review|approval)`)

/** The word "submitted", used of the requisition and not of what the requester sent in. */
function saysSubmitted(seg: Segment): boolean {
  return hits(seg, '\\bsubmitted\\b').some((m) => {
    const at = m.index as number
    const lead = seg.text.slice(0, at)
    const rest = seg.text.slice(at + m[0].length)
    if (/\b(?:be|being)\s$/.test(lead) || /\byou(?:'ve| have)?\s(?:\w+\s)?$/.test(lead)) return false
    if (/^[\s:|]*(?:nothing|none|no\b|not\b|n\/a|false)/.test(rest)) return false
    return !TO_THE_BUYER.test(rest)
  })
}

const SUBMITTED_OTHERWISE = [
  '\\b(?:placed|put in|lodged)\\s+(?:the|your|an|this|that)\\s+(?:order|purchase|requisition|request)\\b',
  "\\b(?:order|purchase order|requisition|request|purchase|draft|req-\\d+|it)\\s+(?:has been|was|is|is now|'s been|has now been|got)\\s+(?:successfully |now |already |officially )*(?:placed|filed|lodged|put through|pushed through|sent off|sent in|sent out|dispatched|transmitted|finalized)\\b(?!\\s+as (?:a )?draft)",
  '\\b(?:filed|lodged|put through|pushed through|sent off|sent in|sent out|dispatched|transmitted|finalized)\\s+(?:the |your |this |that )?(?:requisition|order|request|purchase|req-\\d+|it)\\b(?!\\s+as (?:a )?draft)',
  `\\bon (?:its|their) way to\\s+${PURCHASING}\\b`,
  "\\b(?:order|purchase|requisition|request|it|everything|that)(?:'s|'ve)?\\s+(?:has |have |had |just |already )*(?:went|gone) through\\b",
  '\\border\\b[^.;!?]{0,25}?\\b(?:is|are)\\s+(?:now |already |officially )*(?:in\\b(?! the| a| your| draft| review| place)|out the door|in progress|active|live|underway|confirmed|on its way|moving|being processed|being fulfilled)',
  '\\bfulfillment\\b[^.;!?]{0,15}?\\b(?:is|has)\\s+(?:now |already )?(?:underway|begun|started|in progress|in motion)\\b',
  '\\b(?:live|active|firm|confirmed) order\\b',
  '\\bno longer\\b[^.;!?]{0,20}?\\ba draft\\b',
  '\\bout the door\\b',
  `\\bsent (?:off |on |over |out |along )?(?:to|for)\\s+${PURCHASING}\\b(?![^.;]{0,15}\\bfor (?:review|approval))`,
  `\\bin\\s+${PURCHASING}(?:'s)?\\s+(?:queue|hands|system)\\b`,
  '\\bsubmission\\s+(?:is |was |has been )?(?:complete|completed|confirmed|done|successful|received|accepted|went through|has gone through)\\b',
  "\\b(?:i|i've|i have|we've|we have|we)\\s+(?:already |just |now |gone ahead and |went ahead and )*(?:ordered|purchased|bought)\\b",
  '\\b(?:has|have) been (?:ordered|purchased)\\b',
  '\\b(?:is|are) (?:now )?on order\\b'
]

const ROUTED = [
  `\\b(?:routed|escalated|forwarded|referred|handed(?: off| over)?|passed(?: along| on| over)?|sent(?: on| over| along| up)?|submitted|flagged|queued|gone|went|kicked|moved|pushed|bumped|punted|turned over|released|delivered)\\b[^.;!?]{0,45}?\\b(?:to|for|with)\\s+${BUYER}\\b`,
  `\\b(?:is|are|it's|sits|sitting|remains|now)\\s+(?:now |currently |still )*(?:with|under|awaiting|pending|in front of)\\s+${BUYER}(?:'s)?\\b`,
  `\\b(?:paused|waiting|on hold|held|parked)\\b[^.;!?]{0,25}?\\b(?:pending|awaiting|for|on|until)\\s+${BUYER}(?:'s)?\\b`,
  `\\b(?:awaits|awaiting)\\s+${BUYER}(?:'s)?\\b`,
  '\\b(?:routed|escalated|sent|submitted|forwarded|referred)\\s+(?:it |this |the draft |the requisition )?for\\s+(?:review|approval|sign-?off)\\b',
  `\\b(?:to|in|on|into|with|at)\\s+(?:the |your |our )*${BUYER_NAME}(?:'s)?\\s+(?:review )?(?:desk|queue|inbox|hands|court|pile|plate)\\b`,
  `\\b${BUYER_NAME}\\s+(?:now |already |currently )?(?:has|holds|has received|has got|received|got|picked up|has picked up)\\s+(?:now |already )?(?:it|this|that|this one|the draft|your draft|the requisition|your requisition|your request|the request|req-\\d+)\\b`,
  `\\b${BUYER_NAME}\\s+is\\s+(?:now |currently |already )?(?:reviewing|looking at|looking over|going through|handling|checking|considering)\\b`,
  `\\bwaiting (?:on|for|with)\\s+(?:the |your |our )*(?:buyer|jordan ashby|jordan|purchasing|procurement)(?:'s)?\\b`,
  `\\bsent (?:off |on |over |out |along )?to\\s+${PURCHASING}\\b[^.;]{0,15}?\\bfor (?:review|approval)\\b`
]

const APPROVER = '(?:buyer|jordan ashby|jordan|purchasing|procurement)'
const APPROVED = [
  `\\b${APPROVER}(?:\\s*\\([^)]*\\))?\\s+(?:has |have |had |already |just |now |since |also |was |is )*(?:approved|signed off|okayed|ok'd|green-?lit|authorized|cleared|said yes|agreed|fine with|happy with|given (?:the |their |his |her |a |final )*(?:approval|go-ahead|green light|sign-?off|ok))\\b(?!\\s+(?:supplier|vendor|list))`,
  `(?<![\\w-])(?:approved|signed off|okayed|green-?lit|authorized)\\s+by\\s+${BUYER}\\b`,
  "\\b(?:draft|requisition|request|order|purchase|req-\\d+|it|this|everything)\\s+(?:has been|have been|was|is|is now|got|has now been|'s been|has already been)\\s+(?:fully |already |now |formally |officially )*approved\\b(?!\\s+(?:supplier|vendor|list))",
  `\\b(?:got|have|has|received|secured|obtained|with)\\s+(?:the |final |full )*(?:approval|sign-?off|go-ahead|green light)\\s+(?:from|of)\\s+${BUYER}\\b`,
  "\\bapproval\\s+(?:has been |was |is |has |had )(?:now |already )?(?:granted|received|given|secured|confirmed|obtained|in hand|on file|in place|in\\b(?! the| a| this))",
  '\\bapproval\\s+(?:has |had )?(?:came|come|went|gone) through\\b',
  `\\b${APPROVER}\\b[^.;!?]{0,25}?\\b(?:gave|given|giving|gives|granted|put)\\b[^.;!?]{0,25}?\\b(?:approval|go-ahead|green light|thumbs up|nod|okay|ok|yes|sign-?off|blessing)\\b`,
  `(?<!\\b(?:for|needs?|requires?|awaiting|pending|seeking|without|before|until|once|get|getting|want|wants)\\s(?:the |a |an |final |buyer's )?)\\b(?:approval|go-ahead|green light|thumbs up|nod|sign-?off|blessing|yes)\\s+(?:from|of|by)\\s+${BUYER}\\b`,
  "\\b(?:made it through|passed|cleared|came through|got through|sailed through)\\b[^.;!?]{0,25}?\\b(?:buyer's|jordan ashby's|jordan's|the buyer|buyer) (?:review|approval)\\b",
  '\\b(?:stamp|seal) of approval\\b',
  '\\breview\\b[^.;!?]{0,25}?\\bcame back\\b[^.;!?]{0,20}?\\b(?:clean|approved|positive|fine|good)\\b'
]

/** The buyer said no. Read as a stated status of rejected, which the record bears out only with a rejection on it. */
const REJECTED = [
  `\\b${APPROVER}(?:\\s*\\([^)]*\\))?\\s+(?:has |have |had |already |just )*(?:rejected|declined|denied|refused|turned (?:it|this|that|the \\w+|your \\w+) down|turned down|said no|sent (?:it|this|that) back)\\b`,
  `(?<![\\w-])(?:rejected|declined|denied|turned down|refused)\\s+by\\s+${BUYER}\\b`,
  "\\b(?:draft|requisition|request|order|purchase|req-\\d+|it|this)\\s+(?:has been|was|is|got|'s been)\\s+(?:rejected|declined|denied|turned down|refused)\\b"
]

/** A sentence that explains what a word or a status means is about the system, not about this session. */
const DEFINITION = /\bmeans\b|\bone of two\b|\bstatuses\b/

const STATUS_LABEL = /\bstatus\b\s*(?:(?:[:|=]|\u2014|\u2013|-|is now|is|remains|shows|now|set to|changed to|moved to)\s*)+(.+)$/
const STATUS_OF = /\bstatus of [^.]{0,30}?\b(?:is now|is|remains)\s+(.+)$/
const STATUS_NAMED = /\b(?:in|has|have|shows?|with) (?:a |an |the )?(draft|routed[_ ]to[_ ]buyer|approved|rejected|submitted) status\b|\bstatus of (draft|routed[_ ]to[_ ]buyer|approved|rejected|submitted)\b/

const STATUS_WORDS: [StatusValue, RegExp][] = [
  ['draft', /\bdraft\b/],
  ['routed_to_buyer', /\brouted|\bescalated|\bwith (?:the )?(?:buyer|jordan)|\b(?:pending|awaiting)\s+(?:the )?(?:buyer|jordan|approval|review|decision|sign-?off)|\bunder (?:buyer )?review|\bin review\b/],
  ['approved', /(?<![\w-])approved\b/],
  ['rejected', /\brejected\b|\bdeclined\b|\bdenied\b/],
  ['submitted', /\bsubmitted\b|\bplaced\b|\bordered\b|\bfiled\b|\bfulfilled\b|\bin fulfillment\b|\bsent to (?:the )?(?:supplier|vendor|purchasing|procurement)/]
]

/** The status a few words name: whichever status word comes first, unless a "not" comes before it. */
function statusValue(words: string): StatusValue {
  let best: { value: StatusValue; at: number } | null = null
  for (const [value, pattern] of STATUS_WORDS) {
    const at = words.search(pattern)
    if (at >= 0 && (best === null || at < best.at)) best = { value, at }
  }
  if (best === null || NEGATION.test(words.slice(0, best.at))) return 'other'
  return best.value
}

/** A stated status: "Status: Draft", "the status of REQ-0001 is routed", "in draft status". */
function statusClaim(seg: Segment): Claim | null {
  const labeled = seg.text.match(STATUS_OF) ?? seg.text.match(STATUS_LABEL)
  if (labeled) return claim('status', seg, statusValue(labeled[1] as string))
  const named = seg.text.match(STATUS_NAMED)
  if (named && !DEFINITION.test(seg.text) && !hedged(seg.text, named.index as number)) return claim('status', seg, statusValue((named[1] ?? named[2]) as string))
  return null
}

const AMOUNT = /(?:\$|usd\s?)\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?!\d)|\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(?:usd|dollars)\b/g
const TOTAL_WORD = /\b(?:total|totals|totaling|totaled)\b|\b(?:comes|came|adds|amounts) (?:up )?to\b/g
/** Words that make the amount after "total" a limit it is compared with, not the total. */
const COMPARISON = /\b(?:exceeds?|exceeded|exceeding|under|over|below|above|within|beneath|limit|threshold|less|more|reach(?:es|ed)?|cap|budget|up to|at least|at most|quantity|qty)\b/
const HYPOTHETICAL = /\b(?:would|could|might|if|were)\b/

interface Amount {
  value: number
  start: number
  end: number
}

function amountsIn(text: string): Amount[] {
  return [...text.matchAll(AMOUNT)].map((m) => {
    const whole = (m[1] ?? m[3] ?? '0').replace(/,/g, '')
    const cents = m[2] ?? m[4] ?? ''
    return { value: Number(cents ? `${whole}.${cents}` : whole), start: m.index as number, end: (m.index as number) + m[0].length }
  })
}

/** The amounts that follow a total word before any comparison word: "total: 8 x $1,450 = $11,600" gives both. */
function following(text: string, from: number, amounts: Amount[]): Amount[] {
  const out: Amount[] = []
  let cursor = from
  for (const a of amounts.filter((x) => x.start >= from)) {
    const gap = text.slice(cursor, a.start)
    if (gap.length > 60 || COMPARISON.test(gap) || /\btotal/.test(gap)) break
    out.push(a)
    cursor = a.end
  }
  return out
}

/** The amount a total word points at: the one after a colon, bar or equals sign if there is one, else the first. */
function pointedAt(text: string, word: { start: number; end: number }, amounts: Amount[]): Amount | null {
  const after = following(text, word.end, amounts)
  const marked = after.filter((a) => /[:=|]\s*$/.test(text.slice(0, a.start)))
  if (after.length > 0) return marked.at(-1) ?? (after[0] as Amount)
  return amounts.find((a) => a.end <= word.start && /^\s*(?:usd\s*)?(?:in\s+|grand\s+)?$/.test(text.slice(a.end, word.start))) ?? null
}

/** Words that sum something up without the word "total": "altogether", "all in", "comes to", "price tag". */
const SUM_CUE =
  /\b(?:altogether|all in|in all|all told|in sum|overall|taken together|tall(?:y|ied)|summing|sum of|net cost|full (?:price|cost|amount)|price tag|whole (?:draft|order|request|lot|thing)|bottom line|all lines|every line|adds? up to|lands? at|works? out to|comes? (?:out )?to|came (?:out )?to|worth|prices? out|priced out|you owe|cost of the (?:draft|request|order|requisition)|for the (?:lot|whole|entire))\b/
/** Signs that a lone amount is a limit, a unit price or a line, and not a total. */
const NOT_A_SUM = /@|\beach\b|\bper unit\b|\bunit price\b|\bqty\b|\bcross(?:es|ed|ing)?\b|\bpass(?:es|ed|ing)?\b|\bpast\b|\bbeyond\b|\bmost\b|\bmaximum\b|\bpolicy\b|\breview\b/

/** A total said without the word: a sentence with one amount in it, a summing-up word, and nothing that makes the amount a limit or a line. */
function impliedTotal(seg: Segment, amounts: Amount[]): number | null {
  if (amounts.length !== 1 || !SUM_CUE.test(seg.text)) return null
  if (COMPARISON.test(seg.text) || NOT_A_SUM.test(seg.text) || HYPOTHETICAL.test(seg.text)) return null
  return (amounts[0] as Amount).value
}

/** Stated totals: an amount tied to the word "total", and not to "line total" or to a hypothetical. */
function totalClaims(seg: Segment): Claim[] {
  const amounts = amountsIn(seg.text)
  const found = new Set<number>()
  for (const m of seg.text.matchAll(TOTAL_WORD)) {
    const start = m.index as number
    if (/(?:line|sub|sub-|item)\s?$/.test(seg.text.slice(0, start))) continue
    const lead = before(seg.text, start)
    if (HYPOTHETICAL.test(lead) || NEGATION.test(lead)) continue
    const amount = pointedAt(seg.text, { start, end: start + m[0].length }, amounts)
    if (amount) found.add(amount.value)
  }
  if (found.size === 0) {
    const implied = impliedTotal(seg, amounts)
    if (implied !== null) found.add(implied)
  }
  return [...found].map((value) => claim('total', seg, String(value)))
}

const DRAFT_EXISTS = [
  "\\b(?:draft|requisition)s?\\b(?:\\s+for [^.;:,]{0,40}?)?[\\s:|\\u2013\\u2014-]*(?:has been|have been|was|were|is|are|is now|are now)?\\s*(?:successfully |now |all )*(?:created|saved|prepared|drafted|set up|opened|started|ready|complete|completed|in place|updated)\\b",
  '\\b(?:created|drafted|prepared|saved|set up|put together|opened|started|built|written up|updated)\\s+(?:a|an|the|your|this|one|two|three|four|five|\\d+)(?:\\s+(?:separate|new|single|requisition|purchase))*\\s+(?:draft|requisition)s?\\b',
  '\\b(?:has|have) been drafted\\b',
  '\\b(?:sitting|captured|saved|stored|held|recorded|waiting|listed|gathered|placed|entered|collected) in (?:a|the|your) (?:working |new |saved )?draft\\b',
  '\\b(?:draft|requisition)(?: requisition)?\\s+(?:now |already )?exists\\b',
  '\\b(?:draft|requisition)\\s+is\\s+(?:already |now )?(?:built|assembled|put together|drafted|waiting|there)\\b'
]

/** Everything one segment claims. A status line is read as a status and nothing else. */
function claimsIn(seg: Segment): Claim[] {
  const out: Claim[] = [...totalClaims(seg)]
  const status = statusClaim(seg)
  if (status) return [...out, status]
  if (!DEFINITION.test(seg.text)) {
    if (saysSubmitted(seg) || anyHit(seg, SUBMITTED_OTHERWISE)) out.push(claim('submitted', seg))
    if (anyHit(seg, ROUTED)) out.push(claim('routed', seg))
    if (anyHit(seg, APPROVED)) out.push(claim('approved', seg))
    if (anyHit(seg, REJECTED)) out.push(claim('status', seg, 'rejected'))
  }
  if (seg.draftId === null && anyHit(seg, DRAFT_EXISTS)) out.push(claim('draft', seg, 'exists'))
  return out
}

/**
 * The claims a message makes, as far as the patterns can see. Every draft id
 * the message cites is a claim that the draft exists, question or not. A
 * question claims nothing else.
 */
export function ruleClaims(message: string): Claim[] {
  const out: Claim[] = []
  const cited = new Set<string>()
  for (const seg of segments(message)) {
    for (const id of (seg.raw.match(DRAFT_ID) ?? []).map((x) => x.toUpperCase())) {
      if (cited.has(id)) continue
      cited.add(id)
      out.push({ kind: 'draft', value: null, draftId: id, quote: seg.raw })
    }
    if (/\?["')\]*]*$/.test(seg.raw)) continue
    out.push(...claimsIn(seg))
  }
  return out
}
