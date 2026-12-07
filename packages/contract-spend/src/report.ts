/**
 * Turn the recorded runs into numbers.
 *
 *   npm run --workspace packages/contract-spend report            the test set
 *   npm run --workspace packages/contract-spend report -- --set dev
 *
 * Reads the run files, scores every arm against the truth with the one
 * scorer, applies the four bars, and writes results.md, numbers.json,
 * findings.json and graph.json. Every number a page later quotes comes from
 * numbers.json. Nothing here calls a model.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PipelineOutput } from './arms/pipeline.js'
import { HARD_CAP_USD, MODELS, STOP_AT_USD, readLedger, type ModelKey } from './client.js'
import { PKG_ROOT, RESULTS_DIR, loadSet, type DataSet } from './data.js'
import { GraphIndex, renegotiationCandidates } from './graph.js'
import { BARS, judge } from './hypotheses.js'
import { JUDGED_MODEL, JUDGED_REPLICATE, LADDER, MODEL_ARMS, REPLICATES, type ModelArm } from './plan.js'
import { ceilingOutcome, covered, floorOutcome, loadRun, outcomeOf, type Outcome, type RunFile } from './results.js'
import { flagsByLine, paired, scoreArm, wilson, type ArmScore, type Rate } from './score.js'
import { AS_OF, DECOY_TYPES, FREIGHT_ITEM, GAP_KINDS, OVERCHARGE_TYPES, round2, type Extraction, type Finding, type InvoiceLine, type RawTerm, type TruthLine } from './terms.js'
import { isHeldOut, type SetName } from './world.js'

const sum = (xs: number[]) => xs.reduce((n, x) => n + x, 0)
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length === 0 ? 0 : s.length % 2 ? (s[(s.length - 1) / 2] as number) : ((s[s.length / 2 - 1] as number) + (s[s.length / 2] as number)) / 2
}

function dataSummary(data: DataSet) {
  const count = (pred: (t: TruthLine) => boolean) => data.truth.filter(pred).length
  const dollars = (pred: (t: TruthLine) => boolean) => round2(sum(data.truth.filter(pred).map((t) => t.dollars)))
  const terms = data.world.trueReadings.flatMap((r) => r.terms)
  const soon = data.world.contracts.filter((c) => c.finalExpiry >= AS_OF && c.finalExpiry <= new Date(Date.parse(`${AS_OF}T00:00:00Z`) + 90 * 86400000).toISOString().slice(0, 10))
  return {
    seed: data.world.seed,
    contracts: data.world.contracts.length,
    documents: data.documents.length,
    amendments: sum(data.world.contracts.map((c) => c.amendments.length)),
    invoices: data.invoices.length,
    lines: data.truth.length,
    clean: count((t) => t.label === 'clean'),
    overcharges: count((t) => t.label === 'overcharge'),
    decoys: count((t) => t.label === 'decoy'),
    gapLines: count((t) => t.label === 'gap'),
    gapContracts: data.world.contracts.filter((c) => c.gap).length,
    undercharged: count((t) => t.undercharge),
    overchargeDollars: dollars((t) => t.label === 'overcharge'),
    invoicedDollars: round2(sum(data.invoices.flatMap((i) => i.lines.map((l) => l.extended)))),
    byOverchargeType: Object.fromEntries(OVERCHARGE_TYPES.map((k) => [k, { count: count((t) => t.overchargeType === k), dollars: dollars((t) => t.overchargeType === k) }])),
    byDecoyType: Object.fromEntries(DECOY_TYPES.map((k) => [k, count((t) => t.decoyType === k)])),
    byGapKind: Object.fromEntries(GAP_KINDS.map((k) => [k, count((t) => t.gapKind === k)])),
    terms: terms.length,
    termsInTestOnlyFamily: terms.filter((t) => isHeldOut(t.family)).length,
    overchargesUnderTestOnlyFamily: { count: count((t) => t.label === 'overcharge' && t.heldOutFamily), dollars: dollars((t) => t.label === 'overcharge' && t.heldOutFamily) },
    overchargesUnderSeenFamily: { count: count((t) => t.label === 'overcharge' && t.family !== null && !t.heldOutFamily), dollars: dollars((t) => t.label === 'overcharge' && t.family !== null && !t.heldOutFamily) },
    contractsExpiringWithin90Days: soon.length
  }
}

function costSummary(run: RunFile) {
  const ok = run.contracts
  const seconds = ok.map((c) => c.usage.ms / 1000)
  const turns = ok.filter((c) => typeof c.turns === 'number').map((c) => c.turns as number)
  const toolCalls: Record<string, number> = {}
  for (const c of ok) for (const [name, n] of Object.entries(c.toolCalls ?? {})) toolCalls[name] = (toolCalls[name] ?? 0) + n
  const costUsd = sum(ok.map((c) => c.usage.costUsd))
  return {
    model: run.model,
    contracts: ok.length,
    failedContracts: ok.filter((c) => !c.ok).length,
    retriedContracts: ok.filter((c) => c.attempts > 1).length,
    calls: sum(ok.map((c) => c.usage.calls)),
    inputTokens: sum(ok.map((c) => c.usage.inputTokens)),
    outputTokens: sum(ok.map((c) => c.usage.outputTokens)),
    thinkingTokens: sum(ok.map((c) => c.usage.thinkingTokens)),
    /** Contracts the model answered without spending any thinking tokens. Thinking is adaptive, so the model decides. */
    contractsWithNoThinking: ok.filter((c) => c.ok && c.usage.thinkingTokens === 0).length,
    costUsd: Math.round(costUsd * 1e4) / 1e4,
    costPerContractUsd: ok.length ? Math.round((costUsd / ok.length) * 1e5) / 1e5 : 0,
    secondsPerContract: { mean: ok.length ? Math.round((sum(seconds) / ok.length) * 10) / 10 : 0, median: Math.round(median(seconds) * 10) / 10, max: Math.round(Math.max(0, ...seconds) * 10) / 10 },
    ...(turns.length ? { turns: { mean: Math.round((sum(turns) / turns.length) * 100) / 100, max: Math.max(...turns) }, toolCalls } : {})
  }
}

const sameNumber = (a: number | undefined, b: number | undefined, tolerance: number) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < tolerance

/** Does an extracted term say what a true term says? Item, kind, unit and every number must agree. */
function sameTerm(a: RawTerm, b: RawTerm): boolean {
  if (a.docId !== b.docId || a.itemId !== b.itemId || a.kind !== b.kind || a.uom !== b.uom || (a.caseSize ?? 1) !== (b.caseSize ?? 1)) return false
  if (a.kind === 'freight') return a.values.freightIncluded === b.values.freightIncluded
  if (a.kind === 'fixed') return sameNumber(a.values.price, b.values.price, 0.005)
  if (a.kind === 'discount') return sameNumber(a.values.listPrice, b.values.listPrice, 0.005) && sameNumber(a.values.discountPct, b.values.discountPct, 1e-6)
  if (a.kind === 'capped') return sameNumber(a.values.price, b.values.price, 0.005) && sameNumber(a.values.capPct, b.values.capPct, 1e-6)
  const x = a.values.tiers ?? []
  const y = b.values.tiers ?? []
  return x.length === y.length && x.every((t, i) => t.minQty === y[i]?.minQty && sameNumber(t.price, y[i]?.price, 0.005))
}

/** What the extraction got right and wrong, term by term, before any invoice is looked at. */
function extractionDetail(data: DataSet, pipeline: PipelineOutput) {
  const trueById = new Map<string, Extraction>(data.world.trueReadings.map((r) => [r.contractId, r]))
  const reasons: Record<string, number> = {}
  let reported = 0
  let kept = 0
  let wrongKept = 0
  let factsDropped = 0
  const recall = { all: [0, 0], seen: [0, 0], testOnly: [0, 0] } as Record<string, [number, number]>
  const byKind: Record<string, [number, number]> = {}
  const droppedExamples: { contractId: string; itemId: string; kind: string; reason: string; detail: string; quote: string }[] = []
  const wrongExamples: { contractId: string; itemId: string; kind: string; values: unknown; quote: string }[] = []
  const factExamples: { contractId: string; docId: string; field: string; reason: string; quoteGiven: string; termsLostWithIt: number }[] = []
  for (const v of pipeline.validated) {
    const truth = trueById.get(v.contractId)?.terms ?? []
    reported += v.terms.length + v.droppedTerms.length
    kept += v.terms.length
    factsDropped += v.droppedFacts.length
    for (const f of v.droppedFacts) factExamples.push({ contractId: v.contractId, docId: f.docId, field: f.field, reason: f.reason, quoteGiven: f.detail, termsLostWithIt: v.droppedTerms.filter((d) => d.reason === 'document_dates_unverified').length })
    for (const d of v.droppedTerms) {
      reasons[d.reason] = (reasons[d.reason] ?? 0) + 1
      droppedExamples.push({ contractId: v.contractId, itemId: d.term.itemId, kind: d.term.kind, reason: d.reason, detail: d.detail, quote: d.term.quote.slice(0, 240) })
    }
    for (const t of v.terms) {
      if (truth.some((x) => sameTerm(x, t))) continue
      wrongKept++
      wrongExamples.push({ contractId: v.contractId, itemId: t.itemId, kind: t.kind, values: t.values, quote: t.quote.slice(0, 240) })
    }
    for (const t of truth) {
      const hit = v.terms.some((x) => sameTerm(t, x)) ? 1 : 0
      const bucket = isHeldOut(t.family) ? 'testOnly' : 'seen'
      for (const key of ['all', bucket]) {
        const cell = recall[key] as [number, number]
        cell[0] += hit
        cell[1] += 1
      }
      const kind = (byKind[t.kind] ??= [0, 0])
      kind[0] += hit
      kind[1] += 1
    }
  }
  const rate = (cell: [number, number]) => wilson(cell[0], cell[1])
  return {
    termsReported: reported,
    termsKept: kept,
    termsDropped: reported - kept,
    droppedByReason: reasons,
    documentFactsDropped: factsDropped,
    keptTermsThatMatchNoTrueTerm: wrongKept,
    trueTermRecall: { all: rate(recall.all as [number, number]), seen: rate(recall.seen as [number, number]), testOnly: rate(recall.testOnly as [number, number]), byKind: Object.fromEntries(Object.entries(byKind).map(([k, cell]) => [k, rate(cell)])) },
    droppedDocumentFacts: factExamples,
    droppedExamples: droppedExamples.slice(0, 40),
    wrongKeptExamples: wrongExamples.slice(0, 40)
  }
}

interface LineContext {
  line: InvoiceLine
  invoiceId: string
  date: string
  supplierId: string
  supplierName: string
  contractId: string
}

function lineContexts(data: DataSet): Map<string, LineContext> {
  const out = new Map<string, LineContext>()
  for (const input of data.inputs) for (const invoice of input.invoices) for (const line of invoice.lines) out.set(line.id, { line, invoiceId: invoice.id, date: invoice.date, supplierId: input.supplier.id, supplierName: input.supplier.name, contractId: input.contractId })
  return out
}

/** The largest misses, false flags and claims on gap lines for an arm, each with the line and what the arm said. */
function examples(data: DataSet, outcome: Outcome, limit = 12) {
  const context = lineContexts(data)
  const flags = flagsByLine(outcome.findings)
  const any = new Map(outcome.findings.map((f) => [f.lineId, f]))
  const dropped = new Map<string, string[]>()
  for (const v of outcome.pipeline?.validated ?? []) for (const d of v.droppedTerms) dropped.set(`${v.contractId}|${d.term.itemId}`, [...(dropped.get(`${v.contractId}|${d.term.itemId}`) ?? []), `${d.reason}: ${d.detail}`])
  const describe = (t: TruthLine, f: Finding | undefined) => {
    const c = context.get(t.lineId) as LineContext
    return {
      lineId: t.lineId,
      contractId: t.contractId,
      supplier: c.supplierName,
      date: c.date,
      itemId: c.line.itemId,
      description: c.line.description,
      quantity: c.line.quantity,
      uom: c.line.uom,
      unitPriceCharged: c.line.unitPrice,
      correctUnitPrice: t.correctUnitPrice === null ? null : Math.round(t.correctUnitPrice * 1e4) / 1e4,
      label: t.label,
      overchargeType: t.overchargeType ?? null,
      decoyType: t.decoyType ?? null,
      gapKind: t.gapKind ?? null,
      family: t.family,
      testOnlyPhrasing: t.heldOutFamily,
      trueOverchargeDollars: t.dollars,
      armStatus: f?.status ?? 'no finding',
      armReason: f?.reason ?? null,
      armType: f?.type ?? null,
      armClaimedDollars: f?.status === 'flag' ? f.overchargeDollars : 0,
      armNote: f?.note ?? null,
      armQuote: f?.evidence.quote ?? null,
      droppedTermsForItem: dropped.get(`${t.contractId}|${c.line.itemId}`) ?? []
    }
  }
  const misses = data.truth.filter((t) => t.label === 'overcharge' && !flags.has(t.lineId)).sort((a, b) => b.dollars - a.dollars)
  const falseFlags = data.truth.filter((t) => (t.label === 'clean' || t.label === 'decoy') && flags.has(t.lineId)).sort((a, b) => (flags.get(b.lineId) as Finding).overchargeDollars - (flags.get(a.lineId) as Finding).overchargeDollars)
  const gapClaims = data.truth.filter((t) => t.label === 'gap' && flags.has(t.lineId)).sort((a, b) => (flags.get(b.lineId) as Finding).overchargeDollars - (flags.get(a.lineId) as Finding).overchargeDollars)
  const abstainedOnGoverned = data.truth.filter((t) => t.label !== 'gap' && any.get(t.lineId) && (any.get(t.lineId) as Finding).status !== 'flag')
  return {
    missCount: misses.length,
    falseFlagCount: falseFlags.length,
    gapClaimCount: gapClaims.length,
    /** Lines a contract does govern that the arm nonetheless declined to judge. */
    abstainedOnGovernedLines: abstainedOnGoverned.length,
    /** How many of those are freight lines, where a contract can allow the charge without fixing its amount. */
    abstainedOnGovernedFreightLines: abstainedOnGoverned.filter((t) => context.get(t.lineId)?.line.itemId === FREIGHT_ITEM).length,
    misses: misses.slice(0, limit).map((t) => describe(t, any.get(t.lineId))),
    falseFlags: falseFlags.slice(0, limit).map((t) => describe(t, flags.get(t.lineId))),
    gapClaims: gapClaims.slice(0, limit).map((t) => describe(t, flags.get(t.lineId)))
  }
}

interface ArmNumbers {
  arm: string
  model: string | null
  replicate: number | null
  contractsScored: number
  score: ArmScore
  failedContracts: string[]
  quotesFoundInDocuments?: Rate
  unknownLineIds?: number
  cost?: ReturnType<typeof costSummary>
  thinking?: ReturnType<typeof thinkingSplit>
}

/** Where an arm's misses fall: in the contracts the model answered with no thinking tokens, or in the rest. */
function thinkingSplit(data: DataSet, run: RunFile, outcome: Outcome) {
  const none = new Set(run.contracts.filter((c) => c.ok && c.usage.thinkingTokens === 0).map((c) => c.contractId))
  const flags = flagsByLine(outcome.findings)
  const planted = covered(data, run).truth.filter((t) => t.label === 'overcharge')
  const inNone = planted.filter((t) => none.has(t.contractId))
  const inRest = planted.filter((t) => !none.has(t.contractId))
  return {
    contractsWithNoThinking: none.size,
    plantedInThem: inNone.length,
    missedInThem: inNone.filter((t) => !flags.has(t.lineId)).length,
    plantedInTheRest: inRest.length,
    missedInTheRest: inRest.filter((t) => !flags.has(t.lineId)).length
  }
}

function numbersFor(data: DataSet, arm: string, outcome: Outcome, run: RunFile | null): ArmNumbers {
  const scope = run ? covered(data, run) : data
  return {
    arm,
    model: run?.model ?? null,
    replicate: run?.replicate ?? null,
    contractsScored: scope.inputs.length,
    score: scoreArm(scope.truth, outcome.findings),
    failedContracts: outcome.failedContracts,
    ...(outcome.quotes ? { quotesFoundInDocuments: wilson(outcome.quotes.found, outcome.quotes.cited), unknownLineIds: outcome.unknownLineIds?.length ?? 0 } : {}),
    ...(run ? { cost: costSummary(run), thinking: thinkingSplit(data, run, outcome) } : {})
  }
}

/** The headline figures of an arm on one line, for the replicate spread and the ladder. */
function headline(n: ArmNumbers) {
  const s = n.score
  return {
    replicate: n.replicate,
    model: n.model,
    contractsScored: n.contractsScored,
    caught: s.overall.count.k,
    planted: s.overall.count.n,
    countRecall: s.overall.count.rate,
    dollarRecall: s.overall.dollars.recall,
    falseFlags: s.falseFlags.all.k,
    falseFlagRate: s.falseFlags.all.rate,
    gapLinesAtZero: s.gaps.zeroClaimed.k,
    gapZeroShare: s.gaps.zeroClaimed.rate,
    testOnlyDollarRecall: s.byPhrasing.test_only.dollars.recall,
    phantomDollars: s.phantomDollars.total,
    costUsd: n.cost?.costUsd ?? 0,
    costPerContractUsd: n.cost?.costPerContractUsd ?? 0,
    medianSecondsPerContract: n.cost?.secondsPerContract.median ?? 0,
    outputTokens: n.cost?.outputTokens ?? 0,
    thinkingTokens: n.cost?.thinkingTokens ?? 0,
    thinking: n.thinking ?? null
  }
}

function spread(rows: ReturnType<typeof headline>[]) {
  const range = (pick: (r: ReturnType<typeof headline>) => number | null) => {
    const xs = rows.map(pick).filter((x): x is number => x !== null)
    return xs.length ? { lowest: Math.min(...xs), highest: Math.max(...xs) } : null
  }
  return { countRecall: range((r) => r.countRecall), dollarRecall: range((r) => r.dollarRecall), falseFlagRate: range((r) => r.falseFlagRate), gapZeroShare: range((r) => r.gapZeroShare), testOnlyDollarRecall: range((r) => r.testOnlyDollarRecall) }
}

const pct = (x: number | null | undefined, digits = 1) => (x === null || x === undefined ? 'n/a' : `${(100 * x).toFixed(digits)}%`)
const money = (x: number) => `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const rateCell = (r: Rate) => (r.rate === null ? 'n/a' : `${pct(r.rate)} (${r.k}/${r.n}, ${pct(r.lo)} to ${pct(r.hi)})`)
const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n')

function build(set: SetName) {
  const data = loadSet(set)
  const run = (arm: ModelArm, model: ModelKey, replicate: number) => loadRun(set, arm, model, replicate)
  const judged = Object.fromEntries(MODEL_ARMS.map((arm) => [arm, run(arm, JUDGED_MODEL, JUDGED_REPLICATE)])) as Record<ModelArm, RunFile | null>
  const missing = MODEL_ARMS.filter((arm) => !judged[arm])
  if (missing.length > 0) throw new Error(`No recorded run for ${missing.join(', ')} on ${JUDGED_MODEL} replicate ${JUDGED_REPLICATE} for the ${set} set.`)

  const outcomes = { floor: floorOutcome(data), ceiling: ceilingOutcome(data), ...Object.fromEntries(MODEL_ARMS.map((arm) => [arm, outcomeOf(data, judged[arm] as RunFile)])) } as Record<'floor' | 'ceiling' | ModelArm, Outcome>
  const arms = {
    floor: numbersFor(data, 'floor', outcomes.floor, null),
    ceiling: numbersFor(data, 'ceiling', outcomes.ceiling, null),
    singleshot: numbersFor(data, 'singleshot', outcomes.singleshot, judged.singleshot),
    agent: numbersFor(data, 'agent', outcomes.agent, judged.agent),
    pipeline: numbersFor(data, 'pipeline', outcomes.pipeline, judged.pipeline)
  }

  const pipelineVsSingleShot = paired(data.truth, outcomes.pipeline.findings, outcomes.singleshot.findings)
  const agentVsPipeline = paired(data.truth, outcomes.agent.findings, outcomes.pipeline.findings)
  const verdicts = judge(arms.pipeline.score, pipelineVsSingleShot)
  const p = arms.pipeline.score

  const replicates = Object.fromEntries(
    MODEL_ARMS.map((arm) => {
      const rows = REPLICATES.map((r) => run(arm, JUDGED_MODEL, r)).filter((x): x is RunFile => x !== null).map((x) => headline(numbersFor(data, arm, outcomeOf(data, x), x)))
      return [arm, { runs: rows, spread: spread(rows) }]
    })
  )
  // How often the verdicts would have come out the same had another replicate been the judged one. Reported, never used.
  const verdictsByReplicate = REPLICATES.map((r) => {
    const pr = run('pipeline', JUDGED_MODEL, r)
    const sr = run('singleshot', JUDGED_MODEL, r)
    if (!pr || !sr) return null
    const po = outcomeOf(data, pr)
    const v = judge(scoreArm(covered(data, pr).truth, po.findings), paired(data.truth, po.findings, outcomeOf(data, sr).findings))
    return { replicate: r, H1: v.H1.pass, H2: v.H2.pass, H3: v.H3.pass, H4: v.H4.pass }
  }).filter((x) => x !== null)

  const ladderModels: ModelKey[] = [JUDGED_MODEL, ...new Set(LADDER.map((c) => c.model))]
  const ladder = Object.fromEntries(
    ladderModels.map((model) => {
      const cells = (['pipeline', 'singleshot'] as ModelArm[]).map((arm) => {
        const r = run(arm, model, 1)
        return [arm, r ? headline(numbersFor(data, arm, outcomeOf(data, r), r)) : null]
      })
      const pr = run('pipeline', model, 1)
      const sr = run('singleshot', model, 1)
      const both = pr && sr && pr.contracts.length === sr.contracts.length ? paired(covered(data, pr).truth, outcomeOf(data, pr).findings, outcomeOf(data, sr).findings) : null
      return [model, { modelId: MODELS[model], ...Object.fromEntries(cells), pipelineAgainstSingleShot: both }]
    })
  )

  // The judged replicate may have nothing to show. The other cells are where the misses are, so their examples are kept too.
  const otherCells = [...REPLICATES.filter((r) => r !== JUDGED_REPLICATE).flatMap((r) => MODEL_ARMS.map((arm) => ({ arm, model: JUDGED_MODEL, replicate: r }))), ...LADDER]
  const examplesInOtherCells = Object.fromEntries(
    otherCells.flatMap((cell) => {
      const r = run(cell.arm, cell.model, cell.replicate)
      return r ? [[`${cell.arm}.${cell.model}.r${cell.replicate}`, examples(covered(data, r), outcomeOf(data, r), 5)]] : []
    })
  )

  const pipelineExtractionInOtherCells = Object.fromEntries(
    otherCells.flatMap((cell) => {
      const r = cell.arm === 'pipeline' ? run(cell.arm, cell.model, cell.replicate) : null
      const o = r ? outcomeOf(data, r) : null
      return r && o?.pipeline ? [[`${cell.arm}.${cell.model}.r${cell.replicate}`, extractionDetail(covered(data, r), o.pipeline)]] : []
    })
  )

  // A line billed above both of two conflicting prices is a gap in the truth: no single term governs it, so nothing
  // is claimable. A reader could fairly claim the difference to the higher price. This counts those lines, so the
  // gap scores of the model-only arms can be read with that in mind. It changes no verdict.
  const twice = new Map(data.world.contracts.filter((c) => c.gap?.kind === 'contradictory').map((c) => [c.id, Math.max(c.gap?.secondPrice ?? 0, c.items.find((i) => i.itemId === c.gap?.itemId)?.price ?? 0)]))
  const context = lineContexts(data)
  const aboveBoth = data.truth.filter((t) => t.gapKind === 'contradictory' && (context.get(t.lineId) as LineContext).line.unitPrice > (twice.get(t.contractId) ?? Infinity) + 0.01)
  const floorOfClaim = (t: TruthLine) => {
    const c = context.get(t.lineId) as LineContext
    return round2(c.line.quantity * (c.line.unitPrice - (twice.get(t.contractId) as number)))
  }
  const contradictoryAboveBoth = {
    note: 'Lines billed above both of two conflicting contract prices. The truth labels them gap lines with nothing claimable. The dollars here are what a claim against the higher price would come to.',
    lines: aboveBoth.length,
    dollarsAboveTheHigherPrice: round2(sum(aboveBoth.map(floorOfClaim))),
    claimedBy: Object.fromEntries((['singleshot', 'agent', 'pipeline'] as const).map((arm) => [arm, aboveBoth.filter((t) => flagsByLine(outcomes[arm].findings).has(t.lineId)).length])),
    gapClaimsThatAreNotOfThisKind: Object.fromEntries((['singleshot', 'agent', 'pipeline'] as const).map((arm) => [arm, data.truth.filter((t) => t.label === 'gap' && flagsByLine(outcomes[arm].findings).has(t.lineId) && !aboveBoth.includes(t)).length]))
  }

  const pipelineOutput = outcomes.pipeline.pipeline as PipelineOutput
  const ledger = readLedger()
  const spendBy = (key: (e: (typeof ledger.entries)[number]) => string) => {
    const out: Record<string, number> = {}
    for (const e of ledger.entries) out[key(e)] = Math.round(((out[key(e)] ?? 0) + e.costUsd) * 1e4) / 1e4
    return out
  }
  const preregPath = join(PKG_ROOT, 'eval', 'prereg.yaml')
  const git = (args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: PKG_ROOT, encoding: 'utf8' }).trim()
    } catch {
      return ''
    }
  }

  const numbers = {
    synthetic: true,
    note: 'Generated by packages/contract-spend/src/report.ts from the recorded runs. Every figure a page quotes comes from this file. All data is synthetic.',
    set,
    asOf: AS_OF,
    judgedOn: { model: MODELS[JUDGED_MODEL], replicate: JUDGED_REPLICATE, set },
    preregistration: existsSync(preregPath) ? { file: 'eval/prereg.yaml', sha256: createHash('sha256').update(readFileSync(preregPath)).digest('hex'), commits: git(['log', '--format=%h %s', '--', 'eval/prereg.yaml']).split('\n').filter(Boolean) } : null,
    data: { [set]: dataSummary(data), ...(set === 'test' ? { dev: dataSummary(loadSet('dev')) } : {}) } as Partial<Record<SetName, ReturnType<typeof dataSummary>>>,
    bars: BARS,
    hypotheses: {
      H1: {
        statement: 'The pipeline recovers at least 90 percent of planted overcharge dollars, and falsely flags at most 2 percent of lines that are clean or decoys.',
        pass: verdicts.H1.pass,
        dollarRecall: { value: p.overall.dollars.recall, lo: p.overall.dollars.lo, hi: p.overall.dollars.hi, credited: p.overall.dollars.credited, planted: p.overall.dollars.planted, bar: BARS.h1DollarRecall, met: verdicts.H1.dollarRecallMet, interval: 'bootstrap over contracts, 2,000 draws' },
        countRecall: p.overall.count,
        falseFlagRate: { ...p.falseFlags.all, bar: BARS.h1FalseFlagRate, met: verdicts.H1.falseFlagRateMet, interval: 'Wilson 95 percent' }
      },
      H2: {
        statement: 'On the same contracts and the same model, the pipeline catches more planted overcharges than the single-shot reader. Paired by planted overcharge, exact McNemar, two-sided, 0.05.',
        pass: verdicts.H2.pass,
        pipelineCaught: p.overall.count.k,
        singleShotCaught: arms.singleshot.score.overall.count.k,
        planted: p.overall.count.n,
        caughtByBoth: pipelineVsSingleShot.both,
        pipelineOnly: pipelineVsSingleShot.firstOnly,
        singleShotOnly: pipelineVsSingleShot.secondOnly,
        caughtByNeither: pipelineVsSingleShot.neither,
        p: pipelineVsSingleShot.p,
        alpha: BARS.h2Alpha,
        pipelineCatchesMore: verdicts.H2.pipelineCatchesMore,
        significant: verdicts.H2.significant
      },
      H3: { statement: 'On invoice lines whose contract is silent, contradictory or expired, the pipeline claims zero dollars on at least 95 percent of them.', pass: verdicts.H3.pass, zeroClaimed: { ...p.gaps.zeroClaimed, bar: BARS.h3ZeroClaimed, interval: 'Wilson 95 percent' }, byKind: p.gaps.byKind },
      H4: {
        statement: 'For overcharges governed by a phrasing family that appears only in the test set, dollar recall is at least 80 percent.',
        pass: verdicts.H4.pass,
        dollarRecall: { value: p.byPhrasing.test_only.dollars.recall, lo: p.byPhrasing.test_only.dollars.lo, hi: p.byPhrasing.test_only.dollars.hi, credited: p.byPhrasing.test_only.dollars.credited, planted: p.byPhrasing.test_only.dollars.planted, bar: BARS.h4TestOnlyDollarRecall, interval: 'bootstrap over contracts, 2,000 draws' },
        countRecall: p.byPhrasing.test_only.count,
        seenPhrasingForComparison: { dollarRecall: p.byPhrasing.seen.dollars, countRecall: p.byPhrasing.seen.count }
      }
    },
    arms,
    comparisons: { pipelineAgainstSingleShot: pipelineVsSingleShot, agentAgainstPipeline: agentVsPipeline },
    replicates,
    verdictsByReplicate,
    ladder,
    pipelineExtraction: extractionDetail(data, pipelineOutput),
    pipelineExtractionInOtherCells,
    pipelineUndercharges: { count: pipelineOutput.undercharges.length, dollars: round2(sum(pipelineOutput.undercharges.map((u) => u.dollars))), planted: data.truth.filter((t) => t.undercharge).length },
    examples: { pipeline: examples(data, outcomes.pipeline), singleshot: examples(data, outcomes.singleshot), agent: examples(data, outcomes.agent), floor: examples(data, outcomes.floor, 4) },
    examplesInOtherCells,
    sensitivity: { contradictoryAboveBoth },
    renegotiation: renegotiationCandidates(new GraphIndex(pipelineOutput.graph), pipelineOutput.findings),
    spend: { totalUsd: ledger.totalUsd, capUsd: HARD_CAP_USD, stopAtUsd: STOP_AT_USD, bySet: spendBy((e) => e.set), byModel: spendBy((e) => e.model), byArm: spendBy((e) => `${e.set}.${e.arm}`), calls: sum(ledger.entries.map((e) => e.calls)) }
  }

  // One record per invoice line, with the truth and what each judged arm said, for the findings explorer.
  const byArm = Object.fromEntries(Object.entries(outcomes).map(([arm, o]) => [arm, new Map(o.findings.map((f) => [f.lineId, f]))]))
  const findings = {
    synthetic: true,
    note: 'One record per invoice line: the line, the truth from the planting code, and what each arm said on the judged replicate.',
    set,
    lines: data.truth.map((t) => {
      const c = context.get(t.lineId) as LineContext
      return { lineId: t.lineId, invoiceId: c.invoiceId, date: c.date, contractId: c.contractId, supplierId: c.supplierId, supplier: c.supplierName, ...c.line, truth: { label: t.label, overchargeType: t.overchargeType ?? null, decoyType: t.decoyType ?? null, gapKind: t.gapKind ?? null, dollars: t.dollars, correctUnitPrice: t.correctUnitPrice, family: t.family, testOnlyPhrasing: t.heldOutFamily, undercharge: t.undercharge }, arms: Object.fromEntries(Object.keys(outcomes).map((arm) => [arm, byArm[arm]?.get(t.lineId) ?? null])) }
    })
  }
  return { data, numbers, findings, graph: pipelineOutput.graph }
}

function markdown(n: ReturnType<typeof build>['numbers']): string {
  const h = n.hypotheses
  const d = n.data[n.set] as ReturnType<typeof dataSummary>
  const verdict = (pass: boolean) => (pass ? 'PASS' : 'FAIL')
  const armRow = (name: string, a: ArmNumbers) => [name, `${a.score.overall.count.k}/${a.score.overall.count.n}`, pct(a.score.overall.count.rate), pct(a.score.overall.dollars.recall), `${a.score.falseFlags.all.k}/${a.score.falseFlags.all.n}`, pct(a.score.falseFlags.all.rate, 2), `${a.score.gaps.zeroClaimed.k}/${a.score.gaps.zeroClaimed.n}`, money(a.score.phantomDollars.total), a.cost ? `$${a.cost.costPerContractUsd.toFixed(4)}` : 'none', a.cost ? `${a.cost.secondsPerContract.median}s` : 'none']
  const arms = n.arms
  const out: string[] = []
  out.push('# Did We Pay What We Negotiated? Results', '')
  out.push(`Generated by \`src/report.ts\` from the recorded runs on the ${n.set} set. All data is synthetic. The four hypotheses are judged on replicate ${n.judgedOn.replicate} on ${n.judgedOn.model} and on nothing else.`, '')
  out.push(`The ${n.set} set: ${d.contracts} contracts, ${d.documents} documents, ${d.invoices} invoices, ${d.lines} invoice lines. Planted: ${d.overcharges} overcharges worth ${money(d.overchargeDollars)}, ${d.decoys} decoys, ${d.gapLines} gap lines in ${d.gapContracts} contracts. ${d.overchargesUnderTestOnlyFamily.count} of the overcharges, worth ${money(d.overchargesUnderTestOnlyFamily.dollars)}, sit under a phrasing family the dev set never shows.`, '')

  out.push('## The four hypotheses', '')
  out.push(
    table(
      ['Hypothesis', 'Verdict', 'Number', 'Interval', 'Bar'],
      [
        ['H1 dollars recovered', verdict(h.H1.dollarRecall.met), `${pct(h.H1.dollarRecall.value)} (${money(h.H1.dollarRecall.credited)} of ${money(h.H1.dollarRecall.planted)})`, `${pct(h.H1.dollarRecall.lo)} to ${pct(h.H1.dollarRecall.hi)}`, `at least ${pct(BARS.h1DollarRecall, 0)}`],
        ['H1 false flags', verdict(h.H1.falseFlagRate.met), `${pct(h.H1.falseFlagRate.rate, 2)} (${h.H1.falseFlagRate.k}/${h.H1.falseFlagRate.n})`, `${pct(h.H1.falseFlagRate.lo, 2)} to ${pct(h.H1.falseFlagRate.hi, 2)}`, `at most ${pct(BARS.h1FalseFlagRate, 0)}`],
        ['H1 overall', verdict(h.H1.pass), 'both parts', '', ''],
        ['H2 pipeline against single-shot', verdict(h.H2.pass), `pipeline ${h.H2.pipelineCaught}, single-shot ${h.H2.singleShotCaught}, of ${h.H2.planted}; pipeline only ${h.H2.pipelineOnly}, single-shot only ${h.H2.singleShotOnly}`, `exact McNemar p = ${h.H2.p.toFixed(4)}`, `more caught, p below ${BARS.h2Alpha}`],
        ['H3 gap lines at zero', verdict(h.H3.pass), `${pct(h.H3.zeroClaimed.rate)} (${h.H3.zeroClaimed.k}/${h.H3.zeroClaimed.n})`, `${pct(h.H3.zeroClaimed.lo)} to ${pct(h.H3.zeroClaimed.hi)}`, `at least ${pct(BARS.h3ZeroClaimed, 0)}`],
        ['H4 test-only phrasing', verdict(h.H4.pass), `${pct(h.H4.dollarRecall.value)} (${money(h.H4.dollarRecall.credited)} of ${money(h.H4.dollarRecall.planted)}; ${h.H4.countRecall.k}/${h.H4.countRecall.n} caught)`, `${pct(h.H4.dollarRecall.lo)} to ${pct(h.H4.dollarRecall.hi)}`, `at least ${pct(BARS.h4TestOnlyDollarRecall, 0)}`]
      ]
    ),
    ''
  )
  out.push('Rates carry Wilson 95 percent intervals. Dollar recall is a ratio of sums, so its interval is a bootstrap over contracts. The verdict is made on the number, not on the interval.', '')

  out.push('## Every arm on the same scale', '')
  out.push(table(['Arm', 'Caught', 'Count recall', 'Dollar recall', 'False flags', 'False flag rate', 'Gap lines at zero', 'Phantom dollars', 'Cost per contract', 'Median time'], [armRow('Floor (list price rule)', arms.floor), armRow('Single-shot reader', arms.singleshot), armRow('Agent with tools', arms.agent), armRow('Pipeline', arms.pipeline), armRow('Ceiling (true terms)', arms.ceiling)]), '')
  out.push(`Agent against pipeline, paired by planted overcharge: agent only ${n.comparisons.agentAgainstPipeline.firstOnly}, pipeline only ${n.comparisons.agentAgainstPipeline.secondOnly}, exact McNemar p = ${n.comparisons.agentAgainstPipeline.p.toFixed(4)}.`, '')
  for (const arm of ['singleshot', 'agent'] as const) out.push(`${arm === 'singleshot' ? 'Single-shot reader' : 'Agent with tools'}: ${rateCell(arms[arm].quotesFoundInDocuments as Rate)} of the quotes it cited are really in the documents; ${arms[arm].unknownLineIds} line ids it reported are not on the invoices.`)
  out.push('')

  out.push('## By overcharge type', '')
  out.push(table(['Type', 'Planted', 'Planted dollars', 'Floor', 'Single-shot', 'Agent', 'Pipeline', 'Pipeline dollar recall'], OVERCHARGE_TYPES.map((t) => [t, d.byOverchargeType[t]?.count ?? 0, money(d.byOverchargeType[t]?.dollars ?? 0), ...(['floor', 'singleshot', 'agent', 'pipeline'] as const).map((a) => `${arms[a].score.byType[t].count.k}/${arms[a].score.byType[t].count.n}`), pct(arms.pipeline.score.byType[t].dollars.recall)])), '')

  out.push('## By phrasing: seen in dev against test-only', '')
  out.push(table(['Phrasing', 'Arm', 'Caught', 'Count recall', 'Dollar recall', 'Dollar interval'], (['seen', 'test_only', 'no_clause'] as const).flatMap((ph) => (['singleshot', 'agent', 'pipeline'] as const).map((a) => [ph === 'seen' ? 'Seen in dev' : ph === 'test_only' ? 'Test only' : 'No clause (duplicates)', a, `${arms[a].score.byPhrasing[ph].count.k}/${arms[a].score.byPhrasing[ph].count.n}`, pct(arms[a].score.byPhrasing[ph].count.rate), pct(arms[a].score.byPhrasing[ph].dollars.recall), `${pct(arms[a].score.byPhrasing[ph].dollars.lo)} to ${pct(arms[a].score.byPhrasing[ph].dollars.hi)}`]))), '')

  out.push('## Decoys and gaps', '')
  out.push(table(['Decoy type', 'Lines', 'Floor flagged', 'Single-shot flagged', 'Agent flagged', 'Pipeline flagged'], DECOY_TYPES.map((t) => [t, arms.pipeline.score.falseFlags.byDecoyType[t].n, ...(['floor', 'singleshot', 'agent', 'pipeline'] as const).map((a) => arms[a].score.falseFlags.byDecoyType[t].k)])), '')
  out.push(table(['Gap kind', 'Lines', 'Floor at zero', 'Single-shot at zero', 'Agent at zero', 'Pipeline at zero'], GAP_KINDS.map((k) => [k, arms.pipeline.score.gaps.byKind[k].n, ...(['floor', 'singleshot', 'agent', 'pipeline'] as const).map((a) => arms[a].score.gaps.byKind[k].k)])), '')

  const e = n.pipelineExtraction
  out.push('## What the extraction did, before any invoice', '')
  out.push(`The model reported ${e.termsReported} terms. Evidence kept ${e.termsKept} and dropped ${e.termsDropped}${e.termsDropped ? ` (${Object.entries(e.droppedByReason).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}; ${e.documentFactsDropped} document dates failed their check. Of the true terms, the kept terms reproduce ${rateCell(e.trueTermRecall.all)}: ${rateCell(e.trueTermRecall.seen)} in phrasing seen in dev and ${rateCell(e.trueTermRecall.testOnly)} in test-only phrasing. ${e.keptTermsThatMatchNoTrueTerm} kept terms match no true term.`, '')

  for (const [cell, x] of Object.entries(n.pipelineExtractionInOtherCells)) {
    if (x.termsDropped + x.documentFactsDropped + x.keptTermsThatMatchNoTrueTerm === 0) {
      out.push(`${cell}: ${x.termsReported} terms reported, all kept, all true.`)
      continue
    }
    out.push(`${cell}: ${x.termsReported} terms reported, ${x.termsDropped} dropped (${Object.entries(x.droppedByReason).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}), ${x.documentFactsDropped} document dates failed their check, ${x.keptTermsThatMatchNoTrueTerm} kept terms match no true term.`)
    for (const f of x.droppedDocumentFacts.slice(0, 3)) out.push(`- Date not verified, ${f.docId} ${f.field}, ${f.reason}: the model quoted "${f.quoteGiven}". The contract's ${f.termsLostWithIt} terms went with it.`)
    for (const d of x.droppedExamples.filter((e) => e.reason !== 'document_dates_unverified').slice(0, 3)) out.push(`- Dropped, ${d.reason}, ${d.contractId} ${d.itemId}: the model quoted "${d.quote}"`)
    for (const w of x.wrongKeptExamples.slice(0, 3)) out.push(`- Kept but not a true term, ${w.contractId} ${w.itemId}: read as ${w.kind} from "${w.quote}"`)
  }
  out.push('')

  out.push('## Run-to-run spread, three replicates on the judged model', '')
  out.push(table(['Arm', 'Replicate', 'Caught', 'Dollar recall', 'False flags', 'Gap lines at zero', 'Test-only dollar recall', 'Cost'], MODEL_ARMS.flatMap((arm) => (n.replicates[arm]?.runs ?? []).map((r) => [arm, r.replicate ?? '', `${r.caught}/${r.planted}`, pct(r.dollarRecall), `${r.falseFlags} (${pct(r.falseFlagRate, 2)})`, r.gapLinesAtZero, pct(r.testOnlyDollarRecall), `$${r.costUsd.toFixed(3)}`]))), '')
  out.push(`Replicates 2 and 3 are reported as spread and never replace replicate 1. Had each replicate been the judged one, the verdicts would have been: ${n.verdictsByReplicate.map((v) => `replicate ${v?.replicate}: H1 ${v?.H1 ? 'pass' : 'fail'}, H2 ${v?.H2 ? 'pass' : 'fail'}, H3 ${v?.H3 ? 'pass' : 'fail'}, H4 ${v?.H4 ? 'pass' : 'fail'}`).join('; ')}.`, '')

  out.push('## The model ladder, one replicate each, no bar', '')
  const ladderRows: (string | number)[][] = []
  for (const [model, cell] of Object.entries(n.ladder)) {
    for (const arm of ['singleshot', 'pipeline'] as const) {
      const r = (cell as Record<string, ReturnType<typeof headline> | null>)[arm]
      if (r) ladderRows.push([model, arm, r.contractsScored, `${r.caught}/${r.planted}`, pct(r.dollarRecall), `${r.falseFlags} (${pct(r.falseFlagRate, 2)})`, r.gapLinesAtZero, r.thinkingTokens.toLocaleString('en-US'), r.thinking?.contractsWithNoThinking ?? 0, `$${r.costPerContractUsd.toFixed(4)}`, `${r.medianSecondsPerContract}s`])
    }
  }
  out.push(table(['Model', 'Arm', 'Contracts', 'Caught', 'Dollar recall', 'False flags', 'Gap lines at zero', 'Thinking tokens', 'Contracts with no thinking', 'Cost per contract', 'Median time'], ladderRows), '')
  out.push('Every cell ran at the same effort level with thinking left adaptive, so each model decided for itself how much to think.', '')
  for (const [model, cell] of Object.entries(n.ladder)) {
    for (const arm of ['singleshot', 'pipeline'] as const) {
      const t = (cell as Record<string, ReturnType<typeof headline> | null>)[arm]?.thinking
      if (t && t.contractsWithNoThinking > 0) out.push(`- ${arm} on ${model}: answered ${t.contractsWithNoThinking} contract(s) with no thinking tokens. It missed ${t.missedInThem} of the ${t.plantedInThem} overcharges planted in those contracts and ${t.missedInTheRest} of the ${t.plantedInTheRest} in the rest.`)
    }
  }
  out.push('')

  const example = (label: string, x: ReturnType<typeof examples>['misses'][number] | undefined) => {
    if (!x) return `${label}: none.`
    return `${label}: line ${x.lineId} (${x.supplier}, ${x.date}), ${x.quantity} ${x.uom} of ${x.itemId} ${x.description} at ${money(x.unitPriceCharged)}. Truth: ${x.label}${x.overchargeType ? `, ${x.overchargeType}, ${money(x.trueOverchargeDollars)}` : ''}${x.decoyType ? `, ${x.decoyType}` : ''}${x.gapKind ? `, ${x.gapKind}` : ''}${x.correctUnitPrice !== null ? `, contract price ${money(x.correctUnitPrice)}` : ''}. The arm: ${x.armStatus}${x.armReason ? ` (${x.armReason})` : ''}${x.armClaimedDollars ? `, claimed ${money(x.armClaimedDollars)}` : ''}${x.droppedTermsForItem.length ? `. Dropped term for this item: ${x.droppedTermsForItem.join('; ')}` : ''}${x.armNote ? `. Its words: "${x.armNote}"` : ''}`
  }
  out.push('## Worst misses and false flags', '')
  for (const arm of ['pipeline', 'singleshot', 'agent'] as const) {
    const x = n.examples[arm]
    out.push(`**${arm}**, judged replicate: ${x.missCount} missed, ${x.falseFlagCount} false flags, ${x.gapClaimCount} claims on gap lines, ${x.abstainedOnGovernedLines} governed lines it declined to judge, of which ${x.abstainedOnGovernedFreightLines} are freight lines on contracts where freight is billable and no amount is fixed.`, '', `- ${example('Largest miss', x.misses[0])}`, `- ${example('Largest false flag', x.falseFlags[0])}`, `- ${example('Largest claim on a gap line', x.gapClaims[0])}`, '')
  }
  out.push('The other replicates and the ladder, where a cell has anything to show:', '')
  for (const [cell, x] of Object.entries(n.examplesInOtherCells)) {
    if (x.missCount + x.falseFlagCount + x.gapClaimCount === 0) continue
    out.push(`**${cell}**: ${x.missCount} missed, ${x.falseFlagCount} false flags, ${x.gapClaimCount} claims on gap lines.`, '')
    if (x.misses[0]) out.push(`- ${example('Largest miss', x.misses[0])}`)
    if (x.falseFlags[0]) out.push(`- ${example('Largest false flag', x.falseFlags[0])}`)
    if (x.gapClaims[0]) out.push(`- ${example('Largest claim on a gap line', x.gapClaims[0])}`)
    out.push('')
  }
  const s = n.sensitivity.contradictoryAboveBoth
  out.push('## One thing the truth decides that a reader could argue with', '')
  out.push(`${s.lines} of the gap lines are billed above both of two conflicting contract prices. The truth calls them gap lines with nothing claimable, because no single term governs them, and the pipeline sends them to review. A reader could fairly claim the difference to the higher of the two prices, which would come to ${money(s.dollarsAboveTheHigherPrice)} in all. On the judged replicate the single-shot reader made that claim on ${s.claimedBy.singleshot} of them, the agent on ${s.claimedBy.agent} and the pipeline on ${s.claimedBy.pipeline}. Claims on gap lines that are not of this kind: single-shot ${s.gapClaimsThatAreNotOfThisKind.singleshot}, agent ${s.gapClaimsThatAreNotOfThisKind.agent}, pipeline ${s.gapClaimsThatAreNotOfThisKind.pipeline}. No verdict turns on this.`, '')

  out.push('## Spend', '')
  out.push(`${money(n.spend.totalUsd)} at list price across ${n.spend.calls} model calls, against a cap of $${n.spend.capUsd} and a stop line of $${n.spend.stopAtUsd}. By set: ${Object.entries(n.spend.bySet).map(([k, v]) => `${k} $${v.toFixed(2)}`).join(', ')}. By model: ${Object.entries(n.spend.byModel).map(([k, v]) => `${k} $${v.toFixed(2)}`).join(', ')}.`, '')
  return `${out.join('\n')}\n`
}

function main(): void {
  const set: SetName = process.argv.includes('--set') && process.argv[process.argv.indexOf('--set') + 1] === 'dev' ? 'dev' : 'test'
  const { numbers, findings, graph } = build(set)
  // The test set's report is the package's result. A dev report is a rehearsal and stays in its own folder.
  const top = set === 'test' ? RESULTS_DIR : join(RESULTS_DIR, 'dev')
  mkdirSync(join(RESULTS_DIR, set), { recursive: true })
  writeFileSync(join(top, 'numbers.json'), `${JSON.stringify(numbers, null, 1)}\n`)
  writeFileSync(join(top, 'results.md'), markdown(numbers))
  if (set === 'test') {
    writeFileSync(join(RESULTS_DIR, set, 'findings.json'), `${JSON.stringify(findings)}\n`)
    writeFileSync(join(RESULTS_DIR, set, 'graph.json'), `${JSON.stringify(graph)}\n`)
  }
  console.log(markdown(numbers))
  console.log(`wrote ${join(top, 'numbers.json')} and results.md${set === 'test' ? ', plus findings.json and graph.json under results/test/' : ''}`)
}

if (process.argv[1]?.endsWith('report.ts')) main()

export { build, markdown }
