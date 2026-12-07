/**
 * Recorded runs on disk, and the one place that turns a recorded run into
 * findings. A run file holds what the model answered for each contract and
 * what the call cost. Findings are always derived from those answers by the
 * same code, so the runner's summary, the report and the review CLI cannot
 * disagree about what an arm found.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ceiling } from './arms/ceiling.js'
import { floor } from './arms/floor.js'
import { reconcileReadings, type PipelineOutput } from './arms/pipeline.js'
import { toExtraction, toFindings } from './arms/schemas.js'
import type { ModelKey, Usage } from './client.js'
import { RESULTS_DIR, type DataSet } from './data.js'
import { quoteAppears } from './evidence.js'
import type { ModelArm } from './plan.js'
import type { Extraction, Finding } from './terms.js'
import type { SetName } from './world.js'

export interface ContractRun {
  contractId: string
  ok: boolean
  error?: string
  attempts: number
  usage: Usage
  /** Agent only: model turns used and tool calls by name. */
  turns?: number
  toolCalls?: Record<string, number>
  /** The model's answer as parsed JSON, or null when every attempt failed. */
  raw: unknown
}

export interface RunFile {
  arm: ModelArm
  set: SetName
  model: string
  modelKey: ModelKey
  replicate: number
  effort: string
  maxTokens: number
  promptFile: string
  promptSha256: string
  contracts: ContractRun[]
}

export function runPath(set: SetName, arm: ModelArm, model: ModelKey, replicate: number): string {
  return join(RESULTS_DIR, set, `${arm}.${model}.r${replicate}.json`)
}

export function loadRun(set: SetName, arm: ModelArm, model: ModelKey, replicate: number): RunFile | null {
  const path = runPath(set, arm, model, replicate)
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as RunFile) : null
}

export interface Outcome {
  findings: Finding[]
  /** Contracts whose call failed on every attempt. They score as no findings. */
  failedContracts: string[]
  /** Pipeline and ceiling only: what evidence kept and dropped, and the graph. */
  pipeline?: PipelineOutput
  /** Single-shot and agent only. */
  unknownLineIds?: string[]
  /** Single-shot and agent only: of the flags that cite a clause, how many quotes are really in the documents. */
  quotes?: { cited: number; found: number }
}

/** Restrict a data set to the contracts a run covered, so a partial dev run is scored on what it ran. */
export function covered(data: DataSet, run: RunFile): DataSet {
  const ids = new Set(run.contracts.map((c) => c.contractId))
  if (ids.size === data.inputs.length) return data
  return { ...data, inputs: data.inputs.filter((i) => ids.has(i.contractId)), truth: data.truth.filter((t) => ids.has(t.contractId)) }
}

export function outcomeOf(data: DataSet, run: RunFile): Outcome {
  const scope = covered(data, run)
  const answered = new Map(run.contracts.filter((c) => c.ok && c.raw !== null).map((c) => [c.contractId, c.raw]))
  const failedContracts = run.contracts.filter((c) => !c.ok).map((c) => c.contractId)
  if (run.arm === 'pipeline') {
    const readings = new Map<string, Extraction>([...answered].map(([id, raw]) => [id, toExtraction(id, raw)]))
    const pipeline = reconcileReadings(scope.inputs, readings)
    return { findings: pipeline.findings, failedContracts, pipeline }
  }
  const findings: Finding[] = []
  const unknownLineIds: string[] = []
  const quotes = { cited: 0, found: 0 }
  for (const input of scope.inputs) {
    const raw = answered.get(input.contractId)
    if (raw === undefined) continue
    const audit = toFindings(raw, input)
    findings.push(...audit.findings)
    unknownLineIds.push(...audit.unknownLineIds)
    for (const f of audit.findings) {
      if (f.status !== 'flag' || f.evidence.lineIds) continue
      quotes.cited++
      if (f.evidence.quote && quoteAppears(f.evidence.quote, input.documents, f.evidence.docId)) quotes.found++
    }
  }
  return { findings, failedContracts, unknownLineIds, quotes }
}

export function floorOutcome(data: DataSet): Outcome {
  return { findings: floor(data.inputs, data.world.items), failedContracts: [] }
}

export function ceilingOutcome(data: DataSet): Outcome {
  const pipeline = ceiling(data.inputs, data.world.trueReadings.filter((r) => data.inputs.some((i) => i.contractId === r.contractId)))
  return { findings: pipeline.findings, failedContracts: [], pipeline }
}
