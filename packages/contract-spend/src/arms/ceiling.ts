/**
 * The ceiling arm: the same evidence, graph and reconcile code, given the true
 * terms instead of a model's reading. No model. It shows what the code can
 * recover when the reading is perfect, and a test holds it equal to the truth.
 */
import type { ArmInput, Extraction } from '../terms.js'
import { reconcileReadings, type PipelineOutput } from './pipeline.js'

export function ceiling(inputs: ArmInput[], trueReadings: Extraction[]): PipelineOutput {
  return reconcileReadings(inputs, new Map(trueReadings.map((r) => [r.contractId, r])))
}
