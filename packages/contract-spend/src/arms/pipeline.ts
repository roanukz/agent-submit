/**
 * The pipeline arm, minus the model: a reading of each contract goes through
 * the evidence validator, into the graph, and through the reconcile engine.
 * The ceiling arm calls this with the true reading. The pipeline arm calls it
 * with what the model extracted. Everything after the reading is the same code.
 */
import { validateExtraction, type Validated } from '../evidence.js'
import { buildGraph, withGoverning, type Graph } from '../graph.js'
import { reconcile, type Undercharge } from '../reconcile.js'
import type { ArmInput, Extraction, Finding } from '../terms.js'

export interface PipelineOutput {
  findings: Finding[]
  validated: Validated[]
  graph: Graph
  undercharges: Undercharge[]
  linesChecked: number
}

/** Evidence, graph, reconcile, for a whole set at once. A contract with no reading contributes its invoices and no terms. */
export function reconcileReadings(inputs: ArmInput[], readings: Map<string, Extraction>): PipelineOutput {
  const validated = inputs.map((input) => validateExtraction(readings.get(input.contractId) ?? { contractId: input.contractId, documents: [], terms: [] }, input.documents))
  const graph = buildGraph(inputs.map((input, i) => ({ contractId: input.contractId, supplier: input.supplier, validated: validated[i] as Validated, invoices: input.invoices })))
  const result = reconcile(graph)
  return { findings: result.findings, validated, graph: withGoverning(graph, result.governedBy), undercharges: result.undercharges, linesChecked: result.linesChecked }
}
