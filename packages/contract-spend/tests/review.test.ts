import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ceiling } from '../src/arms/ceiling.js'
import { PKG_ROOT, buildSet } from '../src/data.js'
import { COMMANDS, arithmetic, decide, decisionFor, disputeLetter, draft, listing, readDecisions, reviewItems, runCommand } from '../src/review.js'

/** The ceiling's findings on dev stand in for a recorded run, so nothing here needs a model or a results file. */
const dev = buildSet('dev')
const items = reviewItems(dev, ceiling(dev.inputs, dev.world.trueReadings).findings)
const claims = items.filter((i) => i.finding.status === 'flag')
const open = items.filter((i) => i.finding.status !== 'flag')
const scratch = () => mkdtempSync(join(tmpdir(), 'contract-spend-review-'))
const load = () => items

describe('the action end: what the package can and cannot do', () => {
  it('has four commands and no others', () => {
    expect([...COMMANDS]).toEqual(['list', 'approve', 'reject', 'draft'])
  })

  it('refuses send, pay, memo and anything else by name', () => {
    for (const command of ['send', 'pay', 'short-pay', 'memo', 'debit', 'submit', 'email', '']) expect(() => runCommand([command, 'SUP-001'], scratch(), load), command).toThrow(/Unknown command/)
  })

  it('exposes no script, export or agent tool that sends, pays or issues anything', () => {
    const banned = /send|pay|remit|memo|debit|submit|email|post/i
    const scripts = Object.keys((JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts)
    expect(scripts.filter((s) => banned.test(s))).toEqual([])
    const sources = [...readdirSync(join(PKG_ROOT, 'src')).filter((f) => f.endsWith('.ts')).map((f) => join(PKG_ROOT, 'src', f)), ...['arms', 'scale'].flatMap((dir) => readdirSync(join(PKG_ROOT, 'src', dir)).map((f) => join(PKG_ROOT, 'src', dir, f)))]
    const exported = sources.flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/export (?:async )?(?:function|const|class) (\w+)/g)].map((m) => m[1] as string))
    expect(exported.length).toBeGreaterThan(40)
    expect(exported.filter((name) => banned.test(name))).toEqual([])
    const tools = [...readFileSync(join(PKG_ROOT, 'src', 'arms', 'agent.ts'), 'utf8').matchAll(/^ {4}name: '(\w+)'/gm)].map((m) => m[1])
    expect(tools).toEqual(['read_document', 'list_invoice_lines', 'calculate'])
  })
})

describe('list', () => {
  const text = listing(items, [])

  it('shows every claim with its clause, its invoice line and its arithmetic', () => {
    for (const item of claims) {
      expect(text).toContain(item.finding.lineId)
      expect(text).toContain(arithmetic(item))
      if (item.finding.evidence.quote) expect(text).toContain(item.finding.evidence.quote)
    }
    expect(claims.length).toBeGreaterThan(40)
  })

  it('shows the lines nothing governs, with the reason, as nothing claimed', () => {
    for (const item of open) expect(text).toContain(`${item.finding.lineId}  ${item.finding.status}: ${item.finding.reason}. Nothing claimed.`)
    expect(open.length).toBeGreaterThan(10)
  })

  it('narrows to one supplier when asked', () => {
    const one = listing(items, [], 'SUP-001')
    expect(one).toContain('SUP-001')
    expect(one).not.toContain('SUP-002')
  })

  it('writes the sum out in full', () => {
    const priced = claims.find((i) => i.finding.type === 'price_above_contract')!
    expect(arithmetic(priced)).toMatch(/^\d+ each x \(\$[\d,.]+ charged - \$[\d,.]+ contract\) = \$[\d,.]+ over$/)
    expect(arithmetic(claims.find((i) => i.finding.type === 'duplicate_line')!)).toContain('billed twice')
    expect(arithmetic(claims.find((i) => i.finding.type === 'freight_charged')!)).toContain('freight is inside the contract prices')
  })
})

describe('approve and reject', () => {
  it('records a named reviewer in a file that is only ever appended to', () => {
    const dir = scratch()
    const [a, b] = claims as [(typeof claims)[number], (typeof claims)[number]]
    decide(items, a.finding.lineId, 'approve', 'Jordan Ashby', 'checked against clause', dir, '2026-12-07T10:00:00.000Z')
    const afterOne = readFileSync(join(dir, 'decisions.jsonl'), 'utf8')
    decide(items, b.finding.lineId, 'reject', 'Jordan Ashby', '', dir, '2026-12-07T10:01:00.000Z')
    decide(items, a.finding.lineId, 'reject', 'Sam Okafor', 'credit already issued', dir, '2026-12-07T10:02:00.000Z')
    const afterThree = readFileSync(join(dir, 'decisions.jsonl'), 'utf8')
    expect(afterThree.startsWith(afterOne)).toBe(true)
    expect(readDecisions(dir).map((d) => `${d.lineId} ${d.decision} ${d.reviewer}`)).toEqual([`${a.finding.lineId} approve Jordan Ashby`, `${b.finding.lineId} reject Jordan Ashby`, `${a.finding.lineId} reject Sam Okafor`])
    expect(decisionFor(a, readDecisions(dir))).toMatchObject({ decision: 'reject', reviewer: 'Sam Okafor' })
  })

  it('needs a named reviewer, a real finding and a claim to decide on', () => {
    const dir = scratch()
    expect(() => decide(items, claims[0]!.finding.lineId, 'approve', '  ', '', dir)).toThrow(/named reviewer/)
    expect(() => decide(items, 'INV-NOPE-L1', 'approve', 'Jordan Ashby', '', dir)).toThrow(/No finding/)
    expect(() => decide(items, open[0]!.finding.lineId, 'approve', 'Jordan Ashby', '', dir)).toThrow(/not a claim/)
    expect(readDecisions(dir)).toEqual([])
  })

  it('does not carry an approval over to a finding that has since changed', () => {
    const dir = scratch()
    const item = claims[0]!
    decide(items, item.finding.lineId, 'approve', 'Jordan Ashby', '', dir)
    const changed = { ...item, finding: { ...item.finding, overchargeDollars: item.finding.overchargeDollars + 1 } }
    expect(decisionFor(item, readDecisions(dir))?.decision).toBe('approve')
    expect(decisionFor(changed, readDecisions(dir))).toBeNull()
  })
})

describe('draft', () => {
  const supplier = claims[0]!.supplierId
  const mine = claims.filter((i) => i.supplierId === supplier)

  it('writes nothing when no finding is approved', () => {
    const dir = scratch()
    expect(disputeLetter(items, [], supplier)).toBeNull()
    expect(draft(items, [], supplier, dir)).toBeNull()
    expect(runCommand(['draft', supplier], dir, load)).toContain('Nothing written')
  })

  it('uses approved findings only, and says on its first line that it is a draft and was not sent', () => {
    const dir = scratch()
    const [yes, no, untouched] = mine as [(typeof mine)[number], (typeof mine)[number], (typeof mine)[number] | undefined]
    runCommand(['approve', yes.finding.lineId, '--reviewer', 'Jordan Ashby'], dir, load)
    runCommand(['reject', no.finding.lineId, '--reviewer', 'Jordan Ashby', '--note', 'not worth it'], dir, load)
    const message = runCommand(['draft', supplier], dir, load)
    const path = join(dir, 'drafts', `dispute-${supplier}.txt`)
    expect(message).toContain(path)
    const letter = readFileSync(path, 'utf8')
    expect(letter.split('\n')[0]).toBe('DRAFT. NOT SENT. This file is a draft for a person to review. Nothing in this tool can send it.')
    expect(letter).toContain(yes.finding.lineId)
    expect(letter).not.toContain(no.finding.lineId)
    if (untouched) expect(letter).not.toContain(untouched.finding.lineId)
    expect(letter).toContain('Approved for dispute by: Jordan Ashby')
    expect(letter).toContain(arithmetic(yes))
    expect(readdirSync(dir).sort()).toEqual(['decisions.jsonl', 'drafts'])
  })
})
