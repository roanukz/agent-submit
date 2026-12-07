import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ceiling } from '../src/arms/ceiling.js'
import { NO_USAGE } from '../src/client.js'
import { PKG_ROOT, buildSet } from '../src/data.js'
import { PINNED_FILES } from '../src/plan.js'
import { chunkInvoices } from '../src/scale/arms.js'
import { HAIKU_LONG_PROMPT_TOKENS, SCALE_HARD_CAP_USD, SCALE_STOP_AT_USD, costAtScale, rateCard, worstCaseUsd } from '../src/scale/client.js'
import { SCALE_BARS, judgeScale } from '../src/scale/hypotheses.js'
import { CHUNK_LINES, OPUS_PAIR_LIMIT_USD, PINNED_SCALE_FILES, SCALE_LADDER, SCALE_MAX_TOKENS, SCALE_PROMPT_FILES, judgedCells } from '../src/scale/plan.js'
import { scaleOutcome, type ScaleContractRun, type ScaleRunFile } from '../src/scale/results.js'
import { scoreArm, type Paired } from '../src/score.js'
import type { RawTerm } from '../src/terms.js'

const medium = buildSet('scale-m')
const sha256 = (file: string) => createHash('sha256').update(readFileSync(join(PKG_ROOT, file))).digest('hex')

describe('the chunked reader splits invoices fairly', () => {
  const input = medium.inputs[0]!
  const chunks = chunkInvoices(input.invoices)

  it('keeps every invoice whole, so a duplicated line stays beside its twin', () => {
    const seen = chunks.flat().map((i) => i.id)
    expect(seen).toEqual(input.invoices.map((i) => i.id))
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('puts at most 50 lines in a call, and close to it', () => {
    const sizes = chunks.map((c) => c.reduce((n, i) => n + i.lines.length, 0))
    expect(Math.max(...sizes)).toBeLessThanOrEqual(CHUNK_LINES)
    expect(sizes.slice(0, -1).every((n) => n > CHUNK_LINES - 8)).toBe(true)
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(200)
    expect(chunks.length).toBeGreaterThanOrEqual(4)
  })

  it('splits the same way every time', () => {
    expect(chunkInvoices(input.invoices).map((c) => c.map((i) => i.id))).toEqual(chunks.map((c) => c.map((i) => i.id)))
  })
})

describe('prices and the budget at scale', () => {
  const usage = (input: number, output: number, read = 0, write = 0) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write }) as Parameters<typeof costAtScale>[1]

  it('bills Claude Haiku 5.5 at five times its base rates once the prompt passes 100,000 tokens, and no other model', () => {
    expect(rateCard('claude-haiku-5-5', HAIKU_LONG_PROMPT_TOKENS)).toEqual({ input: 0.1, output: 0.5, cacheRead: 0.01 })
    expect(rateCard('claude-haiku-5-5', HAIKU_LONG_PROMPT_TOKENS + 1)).toEqual({ input: 0.5, output: 2.5, cacheRead: 0.05 })
    expect(rateCard('claude-opus-5-5', 500000)).toEqual({ input: 4, output: 20, cacheRead: 0.2 })
    expect(costAtScale('claude-haiku-5-5', usage(110000, 128000))).toBeCloseTo(0.055 + 0.32, 10)
    expect(costAtScale('claude-haiku-5-5', usage(90000, 128000))).toBeCloseTo(0.009 + 0.064, 10)
  })

  it('counts cache reads at a tenth of input and cache writes at one and a quarter', () => {
    expect(costAtScale('claude-haiku-5-5', usage(1000000, 0, 1000000, 0))).toBeCloseTo(0.5 + 0.05, 10)
    expect(costAtScale('claude-sonnet-5-5', usage(0, 0, 1000000, 1000000))).toBeCloseTo(0.1 + 2.5, 10)
  })

  it('reserves more than a call can cost', () => {
    expect(worstCaseUsd('claude-opus-5-5', 230000, SCALE_MAX_TOKENS)).toBeGreaterThan(costAtScale('claude-opus-5-5', usage(115000, SCALE_MAX_TOKENS)))
    expect(worstCaseUsd('claude-haiku-5-5', 230000, SCALE_MAX_TOKENS)).toBeGreaterThan(costAtScale('claude-haiku-5-5', usage(115000, SCALE_MAX_TOKENS)))
  })

  it('holds the raised budget: stop at 50, never pass 60', () => {
    expect([SCALE_STOP_AT_USD, SCALE_HARD_CAP_USD, OPUS_PAIR_LIMIT_USD]).toEqual([50, 60, 15])
  })
})

describe('the scale plan and its bars', () => {
  it('judges on every arm at M and at L on Claude Haiku 5.5, then runs the ladder at L', () => {
    expect(judgedCells().map((c) => `${c.arm}.${c.model}.${c.size}`)).toEqual(['pipeline.haiku.M', 'whole.haiku.M', 'chunked.haiku.M', 'pipeline.haiku.L', 'whole.haiku.L', 'chunked.haiku.L'])
    expect(SCALE_LADDER.map((c) => `${c.arm}.${c.model}.${c.size}`)).toEqual(['pipeline.sonnet.L', 'whole.sonnet.L', 'pipeline.opus.L', 'whole.opus.L'])
  })

  it('uses the prompts of experiment 1, by the same bytes', () => {
    expect(SCALE_PROMPT_FILES).toEqual({ pipeline: 'prompts/extract.md', whole: 'prompts/singleshot.md', chunked: 'prompts/singleshot.md' })
    const first = readFileSync(join(PKG_ROOT, 'eval', 'prereg.yaml'), 'utf8')
    for (const file of new Set(Object.values(SCALE_PROMPT_FILES))) expect(first, file).toContain(`${file}: ${sha256(file)}`)
  })

  it('pins files that exist, and none that experiment 1 pinned has changed', () => {
    for (const file of PINNED_SCALE_FILES) expect(existsSync(join(PKG_ROOT, file)), file).toBe(true)
    const first = readFileSync(join(PKG_ROOT, 'eval', 'prereg.yaml'), 'utf8')
    for (const file of PINNED_SCALE_FILES.filter((f) => PINNED_FILES.includes(f))) expect(first, file).toContain(`${file}: ${sha256(file)}`)
  })

  it('applies the three bars and nothing else', () => {
    expect(SCALE_BARS).toEqual({ s1DollarRecall: 0.9, s1FalseFlagRate: 0.02, alpha: 0.05 })
    const perfect = scoreArm(medium.truth, ceiling(medium.inputs, medium.world.trueReadings).findings)
    const low = { ...perfect, overall: { ...perfect.overall, dollars: { ...perfect.overall.dollars, recall: 0.89 } } }
    const tie: Paired = { both: 100, firstOnly: 0, secondOnly: 0, neither: 0, p: 1 }
    const win: Paired = { both: 100, firstOnly: 40, secondOnly: 2, neither: 0, p: 0.000001 }
    const loss: Paired = { both: 100, firstOnly: 2, secondOnly: 40, neither: 0, p: 0.000001 }
    expect(judgeScale(perfect, perfect, tie, tie)).toMatchObject({ S1: { pass: true }, S2: { pass: false }, S3: { pass: false } })
    expect(judgeScale(perfect, low, win, loss)).toMatchObject({ S1: { pass: false, atM: { dollarRecallMet: true }, atL: { dollarRecallMet: false } }, S2: { pass: true }, S3: { pass: false, pipelineCatchesMore: false, significant: true } })
    expect(judgeScale(low, perfect, win, win).S1.pass).toBe(false)
  })
})

describe('from a recorded scale run to findings', () => {
  const input = medium.inputs[0]!
  const truth = ceiling([input], medium.world.trueReadings.filter((r) => r.contractId === input.contractId))
  const flags = truth.findings.filter((f) => f.status === 'flag')
  const one = { ...medium, inputs: [input], truth: medium.truth.filter((t) => t.contractId === input.contractId) }
  const answerFor = (lineIds: Set<string>) => ({ overcharges: flags.filter((f) => lineIds.has(f.lineId)).map((f) => ({ lineId: f.lineId, claimedDollars: f.overchargeDollars, reason: 'r', docId: input.contractId, quote: 'q', duplicateOfLineId: null })), undetermined: [] })
  const base = (arm: ScaleRunFile['arm'], contract: Partial<ScaleContractRun>): ScaleRunFile => ({ experiment: 2, arm, size: 'M', set: 'scale-m', model: 'claude-haiku-5-5', modelKey: 'haiku', effort: 'medium', maxTokens: SCALE_MAX_TOKENS, ...(arm === 'chunked' ? { chunkLines: CHUNK_LINES } : {}), promptFile: 'p', promptSha256: 'h', contracts: [{ contractId: input.contractId, lines: 200, ok: true, cutOff: false, attempts: 1, usage: NO_USAGE, wallMs: 1, outputTokens: 1, raw: null, ...contract }] })
  const everyLine = new Set(input.invoices.flatMap((i) => i.lines.map((l) => l.id)))

  it('scores a whole-contract answer that was cut off as no findings, and counts every line it left unanswered', () => {
    const out = scaleOutcome(one, base('whole', { ok: false, cutOff: true }))
    expect(out.findings).toEqual([])
    expect(out).toMatchObject({ cutOffContracts: [input.contractId], cutOffCalls: 1, calls: 1, linesWithNoAnswer: 200 })
    expect(scoreArm(one.truth, out.findings).overall.count.k).toBe(0)
  })

  it('reads a complete whole-contract answer in full', () => {
    const out = scaleOutcome(one, base('whole', { raw: answerFor(everyLine) }))
    expect(out.findings.map((f) => f.lineId).sort()).toEqual(flags.map((f) => f.lineId).sort())
    expect(out).toMatchObject({ cutOffCalls: 0, calls: 1, linesWithNoAnswer: 0 })
  })

  it('keeps the chunks that answered when one chunk was cut off', () => {
    const groups = chunkInvoices(input.invoices)
    const chunks = groups.map((group, index) => {
      const lines = new Set(group.flatMap((i) => i.lines.map((l) => l.id)))
      const lost = index === 1
      return { index, invoiceIds: group.map((i) => i.id), lines: lines.size, ok: !lost, cutOff: lost, attempts: 1, outputTokens: 1, raw: lost ? null : answerFor(lines) }
    })
    const out = scaleOutcome(one, base('chunked', { ok: false, cutOff: true, chunks }))
    const lostLines = new Set(groups[1]!.flatMap((i) => i.lines.map((l) => l.id)))
    expect(out.findings.map((f) => f.lineId).sort()).toEqual(flags.filter((f) => !lostLines.has(f.lineId)).map((f) => f.lineId).sort())
    expect(out).toMatchObject({ cutOffCalls: 1, calls: groups.length, linesWithNoAnswer: lostLines.size })
  })

  it('runs a pipeline answer through evidence, graph and reconcile, and gives the ceiling back for the true reading', () => {
    const reading = medium.world.trueReadings.find((r) => r.contractId === input.contractId)!
    const freight = reading.terms.find((t) => t.kind === 'freight') as RawTerm
    const raw = {
      documents: reading.documents,
      freight: { position: freight.values.freightIncluded ? 'included' : 'billable', docId: freight.docId, clauseRef: freight.clauseRef, quote: freight.quote },
      terms: reading.terms.filter((t) => t.kind !== 'freight').map((t) => ({ docId: t.docId, clauseRef: t.clauseRef, itemId: t.itemId, kind: t.kind, uom: t.uom, caseSize: t.caseSize, price: t.values.price ?? null, listPrice: t.values.listPrice ?? null, discountPct: t.values.discountPct ?? null, tiers: t.values.tiers ?? null, capPct: t.values.capPct ?? null, quote: t.quote }))
    }
    const out = scaleOutcome(one, base('pipeline', { raw }))
    expect(out.findings).toEqual(truth.findings)
    const lost = scaleOutcome(one, base('pipeline', { ok: false, cutOff: true }))
    expect(lost.findings.every((f) => f.status !== 'flag' || f.type === 'duplicate_line')).toBe(true)
    expect(lost).toMatchObject({ cutOffCalls: 1, linesWithNoAnswer: 200 })
  })
})

describe('the scale preregistration', () => {
  const path = join(PKG_ROOT, 'eval', 'prereg-scale.yaml')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''

  it.skipIf(text === '')('says in its first lines that it was chosen after seeing experiment 1', () => {
    expect(text.split('\n').slice(0, 3).join(' ')).toContain("chosen after seeing experiment 1's results")
    expect(text).toContain('chosen_after_seeing_experiment_1: true')
  })

  it.skipIf(text === '')('pins every file the result depends on, and each still matches', () => {
    expect(PINNED_SCALE_FILES.filter((file) => !text.includes(`${file}: ${sha256(file)}`))).toEqual([])
  })

  it.skipIf(text === '')('declares the three hypotheses, the cut-off rule and the Opus rule', () => {
    expect(text).toContain('bar_dollar_recall_at_least: 0.9')
    expect(text).toContain('bar_false_flag_rate_at_most: 0.02')
    expect(text).toContain('alpha: 0.05')
    expect(text).toContain('It is not retried, not salvaged and not asked again in a different shape.')
    expect(text).toContain('more than 15 USD, the Opus whole-contract reader is dropped')
  })
})
