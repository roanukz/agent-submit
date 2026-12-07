/**
 * Recorded runs of experiment 2 on disk, and the one place that turns a
 * recorded scale run into findings. As in experiment 1, a run file holds what
 * the model answered and what it cost, and findings are always derived from
 * the answers by the same code.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { reconcileReadings } from '../arms/pipeline.js'
import { toExtraction, toFindings } from '../arms/schemas.js'
import type { ModelKey, Usage } from '../client.js'
import { RESULTS_DIR, type DataSet } from '../data.js'
import { quoteAppears } from '../evidence.js'
import type { Outcome } from '../results.js'
import type { Extraction, Finding } from '../terms.js'
import { chunkInvoices } from './arms.js'
import type { ScaleArm, ScaleSize } from './plan.js'

export interface ScaleChunk {
  index: number
  invoiceIds: string[]
  lines: number
  ok: boolean
  cutOff: boolean
  error?: string
  attempts: number
  outputTokens: number
  raw: unknown
}

export interface ScaleContractRun {
  contractId: string
  lines: number
  /** True when there is a usable answer: for the chunked reader, for every chunk. */
  ok: boolean
  /** True when the answer, or any chunk of it, stopped at the output limit. */
  cutOff: boolean
  error?: string
  attempts: number
  usage: Usage
  /** Elapsed time for the contract, which for the chunked reader is less than the sum of its calls. */
  wallMs: number
  outputTokens: number
  /** Pipeline and whole-contract reader: the parsed answer, or null. */
  raw: unknown
  /** Chunked reader only. */
  chunks?: ScaleChunk[]
}

export interface ScaleRunFile {
  experiment: 2
  arm: ScaleArm
  size: ScaleSize
  set: string
  model: string
  modelKey: ModelKey
  effort: string
  maxTokens: number
  chunkLines?: number
  promptFile: string
  promptSha256: string
  contracts: ScaleContractRun[]
}

export function scaleRunPath(size: ScaleSize, arm: ScaleArm, model: ModelKey): string {
  return join(RESULTS_DIR, 'scale', size, `${arm}.${model}.json`)
}

export function loadScaleRun(size: ScaleSize, arm: ScaleArm, model: ModelKey): ScaleRunFile | null {
  const path = scaleRunPath(size, arm, model)
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as ScaleRunFile) : null
}

export interface ScaleOutcome extends Outcome {
  /** Contracts where the answer, or part of it, stopped at the output limit. */
  cutOffContracts: string[]
  /** Chunked reader: calls cut off, and calls in all. Other arms: contracts cut off, and contracts in all. */
  cutOffCalls: number
  calls: number
  /** Invoice lines the arm gave no usable answer for, because the call that covered them was cut off or failed. */
  linesWithNoAnswer: number
}

/** Findings and failure counts for one recorded scale run. A contract or chunk with no usable answer contributes nothing. */
export function scaleOutcome(data: DataSet, run: ScaleRunFile): ScaleOutcome {
  const byId = new Map(run.contracts.map((c) => [c.contractId, c]))
  const failedContracts = run.contracts.filter((c) => !c.ok).map((c) => c.contractId)
  const cutOffContracts = run.contracts.filter((c) => c.cutOff).map((c) => c.contractId)
  if (run.arm === 'pipeline') {
    const readings = new Map<string, Extraction>(run.contracts.filter((c) => c.ok && c.raw !== null).map((c) => [c.contractId, toExtraction(c.contractId, c.raw)]))
    const pipeline = reconcileReadings(data.inputs, readings)
    return { findings: pipeline.findings, failedContracts, pipeline, cutOffContracts, cutOffCalls: cutOffContracts.length, calls: run.contracts.length, linesWithNoAnswer: run.contracts.filter((c) => !c.ok).reduce((n, c) => n + c.lines, 0) }
  }
  const findings: Finding[] = []
  const unknownLineIds: string[] = []
  const quotes = { cited: 0, found: 0 }
  let cutOffCalls = 0
  let calls = 0
  let linesWithNoAnswer = 0
  for (const input of data.inputs) {
    const contract = byId.get(input.contractId)
    if (!contract) continue
    // The whole-contract reader has one answer for the contract; the chunked reader has one per chunk of invoices.
    const parts = run.arm === 'whole' ? [{ raw: contract.raw, ok: contract.ok, cutOff: contract.cutOff, lines: contract.lines, invoices: input.invoices }] : chunkInvoices(input.invoices, run.chunkLines).map((invoices, i) => ({ raw: contract.chunks?.[i]?.raw ?? null, ok: contract.chunks?.[i]?.ok ?? false, cutOff: contract.chunks?.[i]?.cutOff ?? false, lines: invoices.reduce((n, inv) => n + inv.lines.length, 0), invoices }))
    for (const part of parts) {
      calls++
      if (part.cutOff) cutOffCalls++
      if (!part.ok || part.raw === null) {
        linesWithNoAnswer += part.lines
        continue
      }
      const audit = toFindings(part.raw, { ...input, invoices: part.invoices })
      findings.push(...audit.findings)
      unknownLineIds.push(...audit.unknownLineIds)
      for (const f of audit.findings) {
        if (f.status !== 'flag' || f.evidence.lineIds) continue
        quotes.cited++
        if (f.evidence.quote && quoteAppears(f.evidence.quote, input.documents, f.evidence.docId)) quotes.found++
      }
    }
  }
  return { findings, failedContracts, unknownLineIds, quotes, cutOffContracts, cutOffCalls, calls, linesWithNoAnswer }
}
