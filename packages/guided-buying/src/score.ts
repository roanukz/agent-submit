/**
 * The recorded rows of a run, and how they are scored. A row is one query
 * through one arm: the first ten results and how many came back. Scoring
 * reads the rows and the intents and nothing else, so the same rows always
 * give the same numbers.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Rewrite } from './arms/a4-rewrite.js'
import type { ArmName, Hit } from './arms/types.js'
import { loadIntents, type GradedIntent, type Split } from './intents.js'
import { scoreQuery, type QueryScore } from './metrics.js'
import { loadWorld, RESULTS_DIR } from './world.js'

export interface RunRow {
  arm: ArmName
  /** The model that rewrote the query. Null for the arms that call none. */
  model: string | null
  id: string
  /** The first ten results, best first. */
  top: Hit[]
  returned: number
  /** The rewrite arm only: wall-clock for the query, list-price cost, model calls, and what the model returned. */
  ms?: number
  costUsd?: number
  calls?: number
  rewrite?: Rewrite | null
}

export const TOP_KEPT = 10

/** The file a cell's rows are kept in: offline for the four arms that call no model, a4-haiku or a4-sonnet for the rewrite arm. */
export const rowsPath = (split: Split, cell: string) => join(RESULTS_DIR, split, `${cell}.jsonl`)

export function readRows(split: Split, cell: string): RunRow[] {
  const path = rowsPath(split, cell)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RunRow)
}

export const toRow = (arm: ArmName, model: string | null, id: string, hits: Hit[]): RunRow => ({
  arm,
  model,
  id,
  top: hits.slice(0, TOP_KEPT).map((hit) => ({ id: hit.id, score: Math.round(hit.score * 1000) / 1000 })),
  returned: hits.length
})

/** Is the item from a supplier on the approved list in policy.json? */
export function approvedLookup(): (itemId: string) => boolean {
  const world = loadWorld()
  const approved = new Set(world.policy.approvedSuppliers)
  const supplierOf = new Map(world.items.map((item) => [item.id, item.supplierId]))
  return (itemId) => approved.has(supplierOf.get(itemId) ?? '')
}

/** Score recorded rows against their intents. */
export function scoreRows(rows: RunRow[]): QueryScore[] {
  const intents = new Map<string, GradedIntent>(loadIntents().map((intent) => [intent.id, intent]))
  const approved = approvedLookup()
  return rows.map((row) => {
    const intent = intents.get(row.id)
    if (!intent) throw new Error(`Row ${row.id} matches no intent`)
    return { ...scoreQuery(intent, row.top, approved), returned: row.returned }
  })
}
