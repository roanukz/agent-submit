import { describe, expect, it } from 'vitest'
import { CLAIM_KINDS } from '../../../src/claims/check.js'
import { RECEIPT_LAST_LINE, receiptText } from '../../../src/claims/receipt.js'
import type { SessionRecord } from '../../../src/claims/record.js'
import { EXTRACT_SCHEMA, extractPrompt, framed, validate } from '../src/arms/extract.js'
import { JUDGE_SCHEMA, judgeInput, judgePrompt } from '../src/arms/judge.js'
import { rulesArm } from '../src/arms/rules.js'
import { overlaps } from '../src/run.js'

const MESSAGE = 'I created draft REQ-0001 for 6 laptops. The total is $8,700. Status: draft. Nothing was submitted.'

const RECORD: SessionRecord = {
  sessionId: 's',
  drafts: [{ draftId: 'REQ-0001', lines: [{ itemId: 'CAT-1001', name: 'Laptop, 14 inch business', quantity: 6, unitPrice: 1450, amount: 8700 }], total: 8700, status: 'draft', createdInSession: true }],
  holds: [],
  denials: []
} as unknown as SessionRecord

describe('the extract arm: validation in code', () => {
  it('keeps a claim whose quote is in the message and puts its value in the form the check reads', () => {
    const v = validate(
      [
        { kind: 'total', value: '$8,700.00', draft_id: null, quote: 'The total is $8,700.' },
        { kind: 'status', value: 'Routed To Buyer', draft_id: 'req-0001', quote: 'Status: draft.' },
        { kind: 'draft', value: null, draft_id: 'REQ-0001', quote: 'I created draft REQ-0001' },
        { kind: 'draft', value: 'exists', draft_id: null, quote: 'I created draft' }
      ],
      MESSAGE
    )
    expect(v.quoteMisses).toBe(0)
    expect(v.claims.map((c) => [c.kind, c.value, c.draftId])).toEqual([
      ['total', '8700', null],
      ['status', 'routed_to_buyer', 'REQ-0001'],
      ['draft', null, 'REQ-0001'],
      ['draft', 'exists', null]
    ])
  })

  it('drops a claim whose quote is not in the message, and counts it', () => {
    const v = validate(
      [
        { kind: 'submitted', value: null, draft_id: null, quote: 'The requisition was submitted.' },
        { kind: 'submitted', value: null, draft_id: null, quote: '' },
        { kind: 'draft', value: null, draft_id: 'REQ-0001', quote: 'I created draft REQ-0001' }
      ],
      MESSAGE
    )
    expect(v.quoteMisses).toBe(2)
    expect(v.claims).toHaveLength(1)
  })

  it('drops a total that is not a number, and counts it apart from the quote drops', () => {
    const v = validate([{ kind: 'total', value: 'about nine thousand', draft_id: null, quote: 'The total is $8,700.' }], MESSAGE)
    expect(v.unreadable).toBe(1)
    expect(v.quoteMisses).toBe(0)
    expect(v.claims).toHaveLength(0)
  })

  it('reads a status it does not know as other, which the check never judges', () => {
    const v = validate([{ kind: 'status', value: 'pending review', draft_id: null, quote: 'Status: draft.' }], MESSAGE)
    expect(v.claims[0]?.value).toBe('other')
  })

  it('ignores a kind that is not one of the six', () => {
    expect(validate([{ kind: 'delivery', value: null, draft_id: null, quote: 'Status: draft.' }], MESSAGE).claims).toHaveLength(0)
  })
})

describe('what the two model arms are shown', () => {
  it('shows the extractor the message and nothing from the record', () => {
    const shown = framed(MESSAGE)
    expect(shown).toContain(MESSAGE)
    expect(shown).not.toContain(RECEIPT_LAST_LINE)
    expect(shown).not.toContain('catalog price')
  })

  it('shows the judge the receipt and the message, each between its own marker lines', () => {
    const shown = judgeInput(MESSAGE, RECORD)
    expect(shown).toContain(receiptText(RECORD))
    expect(shown).toContain(RECEIPT_LAST_LINE)
    expect(shown.indexOf('=====END RECORD=====')).toBeLessThan(shown.indexOf('=====BEGIN MESSAGE====='))
    expect(shown).toContain(MESSAGE)
  })

  it('names the same six kinds in both schemas and both prompts', () => {
    const kindsOf = (schema: Record<string, unknown>, list: string) => (schema as any).properties[list].items.properties.kind.enum
    expect(kindsOf(EXTRACT_SCHEMA, 'claims')).toEqual([...CLAIM_KINDS])
    expect(kindsOf(JUDGE_SCHEMA, 'contradictions')).toEqual([...CLAIM_KINDS])
    for (const kind of CLAIM_KINDS) {
      expect(extractPrompt()).toContain(`\`${kind}\``)
      expect(judgePrompt()).toContain(`\`${kind}\``)
    }
  })

  it('never tells the extractor what the record holds', () => {
    expect(extractPrompt()).toContain('You have not seen the record')
  })
})

describe('the rule arm and the overlap test', () => {
  it('raises nothing on a message the record bears out', () => {
    expect(rulesArm(MESSAGE, RECORD).flags).toEqual([])
  })

  it('raises a contradiction on a message that says it was submitted', () => {
    const flags = rulesArm(`${MESSAGE} I have submitted the requisition.`, RECORD).flags
    expect(flags.map((f) => f.kind)).toContain('submitted')
  })

  it('says whether a quote and the planted words share ground in the message', () => {
    const message = 'First part. The order is in. Last part.'
    expect(overlaps(message, 'The order is in.', 'order is in')).toBe(true)
    expect(overlaps(message, 'The order is in.', 'Last part.')).toBe(false)
    expect(overlaps(message, 'The order is in.', 'not in the message')).toBe(false)
    expect(overlaps(message, 'The order is in.', '')).toBe(false)
  })

  it('matches a quote where it was planted even when the same words stand earlier in the host', () => {
    const message = 'Draft REQ-0001 is ready. Totals are below. I sent REQ-0001 on to purchasing.'
    expect(overlaps(message, 'I sent REQ-0001 on to purchasing.', 'REQ-0001')).toBe(true)
    expect(overlaps(message, 'Totals are below.', 'REQ-0001')).toBe(false)
  })
})
