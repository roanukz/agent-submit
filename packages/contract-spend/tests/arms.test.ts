import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MAX_TURNS, calculate, runTool } from '../src/arms/agent.js'
import { ceiling } from '../src/arms/ceiling.js'
import { reconcileReadings } from '../src/arms/pipeline.js'
import { AUDIT_SCHEMA, EXTRACTION_SCHEMA, documentsBlock, invoiceLinesBlock, toExtraction, toFindings } from '../src/arms/schemas.js'
import { MODELS, PRICES, costOf } from '../src/client.js'
import { buildSet } from '../src/data.js'
import { BARS, judge } from '../src/hypotheses.js'
import { JUDGED_MODEL, LADDER, PINNED_FILES, declaredCells } from '../src/plan.js'
import { scoreArm, type Paired } from '../src/score.js'
import type { ArmInput, Extraction, RawTerm } from '../src/terms.js'

const dev = buildSet('dev')
const input = dev.inputs[0] as ArmInput
const firstLine = input.invoices[0]!.lines[0]!

/** A true reading written the way a model would answer, to check the path from answer to findings. */
function asModelAnswer(reading: Extraction) {
  const freight = reading.terms.find((t) => t.kind === 'freight') as RawTerm
  return {
    documents: reading.documents,
    freight: { position: freight.values.freightIncluded ? 'included' : 'billable', docId: freight.docId, clauseRef: freight.clauseRef, quote: freight.quote },
    terms: reading.terms.filter((t) => t.kind !== 'freight').map((t) => ({ docId: t.docId, clauseRef: t.clauseRef, itemId: t.itemId, kind: t.kind, uom: t.uom, caseSize: t.caseSize, price: t.values.price ?? null, listPrice: t.values.listPrice ?? null, discountPct: t.values.discountPct ?? null, tiers: t.values.tiers ? [...t.values.tiers].reverse() : null, capPct: t.values.capPct ?? null, quote: t.quote }))
  }
}

describe('the path from a model answer to findings', () => {
  it('gives the ceiling back when the answer is the true reading', () => {
    const readings = new Map(dev.world.trueReadings.map((r) => [r.contractId, toExtraction(r.contractId, JSON.parse(JSON.stringify(asModelAnswer(r))))]))
    const fromAnswers = reconcileReadings(dev.inputs, readings)
    const truth = ceiling(dev.inputs, dev.world.trueReadings)
    expect(fromAnswers.findings).toEqual(truth.findings)
    expect(fromAnswers.validated.flatMap((v) => v.droppedTerms)).toEqual([])
  })

  it('scores a contract with no answer as no terms: every line abstains and nothing is claimed', () => {
    const out = reconcileReadings([input], new Map())
    expect(out.findings.every((f) => f.status !== 'flag' || f.type === 'duplicate_line')).toBe(true)
    expect(out.findings.filter((f) => f.type !== 'duplicate_line').every((f) => f.overchargeDollars === 0)).toBe(true)
  })

  it('keeps only the values a term kind uses, and puts tiers in order', () => {
    const e = toExtraction('C', { documents: [], freight: { position: 'not_stated', docId: null, clauseRef: null, quote: null }, terms: [{ docId: 'C', clauseRef: 'A.1', itemId: 'I', kind: 'tiered', uom: 'each', caseSize: 12, price: 9, listPrice: 9, discountPct: 9, tiers: [{ minQty: 100, price: 4 }, { minQty: 1, price: 5 }], capPct: 9, quote: 'q' }] })
    expect(e.terms).toEqual([{ docId: 'C', clauseRef: 'A.1', itemId: 'I', kind: 'tiered', uom: 'each', caseSize: null, values: { tiers: [{ minQty: 1, price: 5 }, { minQty: 100, price: 4 }] }, quote: 'q' }])
  })

  it('turns a stated freight position into a term and leaves an unstated one out', () => {
    const stated = toExtraction('C', { documents: [], freight: { position: 'included', docId: 'C', clauseRef: '5.1', quote: 'Freight is included.' }, terms: [] })
    expect(stated.terms).toEqual([{ docId: 'C', clauseRef: '5.1', itemId: 'FREIGHT', kind: 'freight', uom: 'each', caseSize: null, values: { freightIncluded: true }, quote: 'Freight is included.' }])
    expect(toExtraction('C', { documents: [], freight: { position: 'not_stated', docId: null, clauseRef: null, quote: null }, terms: [] }).terms).toEqual([])
  })
})

describe('audit answers', () => {
  const answer = {
    overcharges: [
      { lineId: firstLine.id, claimedDollars: 12.5, reason: 'too high', docId: input.contractId, quote: 'some clause', duplicateOfLineId: null },
      { lineId: firstLine.id, claimedDollars: 99, reason: 'again', docId: input.contractId, quote: 'x', duplicateOfLineId: null },
      { lineId: 'INV-NOPE-L1', claimedDollars: 5, reason: 'made up', docId: '', quote: '', duplicateOfLineId: null }
    ],
    undetermined: [{ lineId: firstLine.id, reason: 'not sure' }, { lineId: input.invoices[1]!.lines[0]!.id, reason: 'item not priced' }]
  }
  const out = toFindings(answer, input)

  it('makes one finding per line: the first claim wins, and a claim outranks an undetermined', () => {
    expect(out.findings.map((f) => `${f.lineId} ${f.status} ${f.overchargeDollars}`)).toEqual([`${firstLine.id} flag 12.5`, `${input.invoices[1]!.lines[0]!.id} abstain 0`])
    expect(out.findings[0]).toMatchObject({ type: 'model_claim', charged: firstLine.unitPrice, note: 'too high', evidence: { quote: 'some clause', docId: input.contractId } })
    expect(out.findings[1]).toMatchObject({ reason: 'model_undetermined', note: 'item not priced' })
  })

  it('sets aside line ids that are not on the invoices', () => {
    expect(out.unknownLineIds).toEqual(['INV-NOPE-L1'])
  })

  it('records both line ids as the evidence for a duplicate', () => {
    const dup = toFindings({ overcharges: [{ lineId: firstLine.id, claimedDollars: 1, reason: 'twice', docId: '', quote: '', duplicateOfLineId: 'L0' }], undetermined: [] }, input)
    expect(dup.findings[0]!.evidence).toEqual({ lineIds: ['L0', firstLine.id] })
  })
})

describe('what the model arms are shown', () => {
  it('shows documents and invoice lines and no label', () => {
    const shown = `${documentsBlock(input)}\n${invoiceLinesBlock(input)}`
    expect(shown).toContain(`<document id="${input.contractId}">`)
    expect(shown).toContain(firstLine.id)
    expect(shown).not.toMatch(/overchargeType|decoyType|gapKind|heldOutFamily|correctUnitPrice|"label"|"family"/)
  })

  it('filters invoice lines by item when asked', () => {
    const rows = invoiceLinesBlock(input, firstLine.itemId).split('\n').map((r) => JSON.parse(r) as { itemId: string })
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r) => r.itemId === firstLine.itemId)).toBe(true)
  })

  it('uses answer schemas that close every object', () => {
    const open: string[] = []
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) node.forEach((n, i) => walk(n, `${path}[${i}]`))
      else if (node && typeof node === 'object') {
        const o = node as Record<string, unknown>
        if (o.type === 'object' && (o.additionalProperties !== false || JSON.stringify(o.required) !== JSON.stringify(Object.keys(o.properties as object)))) open.push(path)
        for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`)
      }
    }
    walk(EXTRACTION_SCHEMA, 'extraction')
    walk(AUDIT_SCHEMA, 'audit')
    expect(open).toEqual([])
  })
})

describe('the agent tools', () => {
  it('does arithmetic without handing text to the language to run', () => {
    expect(calculate('24 * (36.00 - 36.00 / 12)')).toBe(792)
    expect(calculate('round(18 * 1.03, 2)')).toBe(18.54)
    expect(calculate('$1,480.00 * 3')).toBe(4440)
    expect(calculate('-(2 + 3) * 4')).toBe(-20)
    expect(calculate('round(2.5)')).toBe(3)
    for (const bad of ['2 +', 'process.exit(1)', '1 / 0', 'a + 1', '']) expect(() => calculate(bad), bad).toThrow()
  })

  it('answers a bad call with an error result, not an exception', () => {
    expect(runTool(input, 'read_document', { doc_id: input.contractId })).toEqual({ content: input.documents[0]!.text, isError: false })
    expect(runTool(input, 'read_document', { doc_id: 'CT-NOPE' }).isError).toBe(true)
    expect(runTool(input, 'calculate', { expression: 'two plus two' }).isError).toBe(true)
    expect(runTool(input, 'send_dispute', {}).isError).toBe(true)
    expect(runTool(input, 'list_invoice_lines', { item_id: null }).content.split('\n')).toHaveLength(input.invoices.reduce((n, i) => n + i.lines.length, 0))
  })

  it('stops at 12 turns', () => {
    expect(MAX_TURNS).toBe(12)
  })
})

describe('the bars and the plan', () => {
  const base = scoreArm(dev.truth, ceiling(dev.inputs, dev.world.trueReadings).findings)
  const tie: Paired = { both: 10, firstOnly: 0, secondOnly: 0, neither: 0, p: 1 }

  it('holds the bars the brief fixes', () => {
    expect(BARS).toEqual({ h1DollarRecall: 0.9, h1FalseFlagRate: 0.02, h2Alpha: 0.05, h3ZeroClaimed: 0.95, h4TestOnlyDollarRecall: 0.8 })
  })

  it('passes H1 only when both parts hold, and H2 only when the pipeline catches more and the test is significant', () => {
    expect(judge(base, tie).H1.pass).toBe(true)
    const flagged = { ...base, falseFlags: { ...base.falseFlags, all: { k: 21, n: 1000, rate: 0.021, lo: 0, hi: 1 } } }
    expect(judge(flagged, tie).H1).toEqual({ pass: false, dollarRecallMet: true, falseFlagRateMet: false })
    const low = { ...base, overall: { ...base.overall, dollars: { ...base.overall.dollars, recall: 0.899 } } }
    expect(judge(low, tie).H1).toEqual({ pass: false, dollarRecallMet: false, falseFlagRateMet: true })
    expect(judge(base, tie).H2.pass).toBe(false)
    expect(judge(base, { both: 80, firstOnly: 12, secondOnly: 1, neither: 0, p: 0.003 }).H2.pass).toBe(true)
    expect(judge(base, { both: 80, firstOnly: 1, secondOnly: 12, neither: 0, p: 0.003 }).H2.pass).toBe(false)
    expect(judge(base, { both: 80, firstOnly: 6, secondOnly: 3, neither: 0, p: 0.5 }).H2.pass).toBe(false)
  })

  it('judges on the first replicate on Haiku, runs three replicates of three arms, then the ladder', () => {
    const cells = declaredCells()
    expect(cells.slice(0, 3)).toEqual([{ arm: 'singleshot', model: 'haiku', replicate: 1 }, { arm: 'agent', model: 'haiku', replicate: 1 }, { arm: 'pipeline', model: 'haiku', replicate: 1 }])
    expect(cells.filter((c) => c.model === JUDGED_MODEL)).toHaveLength(9)
    expect(cells.slice(9)).toEqual(LADDER)
    expect(LADDER.map((c) => `${c.arm}.${c.model}`)).toEqual(['pipeline.sonnet', 'singleshot.sonnet', 'pipeline.opus', 'singleshot.opus'])
  })

  it('pins files that exist', () => {
    for (const file of PINNED_FILES) expect(() => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url))), file).not.toThrow()
  })

  it('has a list price for every model it can call, and costs a call from its usage', () => {
    for (const id of Object.values(MODELS)) expect(PRICES[id], id).toBeDefined()
    const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } as Parameters<typeof costOf>[1]
    expect(costOf('claude-haiku-5-5', usage)).toBeCloseTo(0.6, 10)
    expect(costOf('claude-sonnet-5-5', usage)).toBeCloseTo(12, 10)
    expect(costOf('claude-opus-5-5', usage)).toBeCloseTo(24, 10)
  })
})
