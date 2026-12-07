/**
 * The declared plan for experiment 2, the scale test. It was chosen after
 * seeing experiment 1's results: at 15 to 30 invoice lines per contract every
 * model arm sat at the ceiling, so the question is asked again at 200 and at
 * 1,000 lines. The preregistration writes this plan down, the runner executes
 * it in this order, and the report reads it back.
 */
import type { ModelKey } from '../client.js'
import type { SetName } from '../world.js'

/** S is experiment 1's test set, reused as recorded. M and L are the two new sets. */
export type ScaleSize = 'M' | 'L'
export const SIZE_SET: Record<ScaleSize, SetName> = { M: 'scale-m', L: 'scale-l' }

/** The pipeline, the reader handed the whole contract and every line, and the reader handed 50 lines at a time. */
export type ScaleArm = 'pipeline' | 'whole' | 'chunked'
export const SCALE_ARMS: ScaleArm[] = ['pipeline', 'whole', 'chunked']

/** Invoice lines per call for the chunked reader. Whole invoices are kept together, so a chunk can be a few lines short. */
export const CHUNK_LINES = 50

/** The most output any of the three models allows, confirmed against the Models API before a run. */
export const SCALE_MAX_TOKENS = 128000

export const SCALE_JUDGED_MODEL: ModelKey = 'haiku'

export interface ScaleCell {
  arm: ScaleArm
  model: ModelKey
  size: ScaleSize
}

/** The cells the three hypotheses are judged on: every arm at M and at L on Claude Haiku 5.5, one replicate. */
export function judgedCells(): ScaleCell[] {
  return (['M', 'L'] as ScaleSize[]).flatMap((size) => SCALE_ARMS.map((arm) => ({ arm, model: SCALE_JUDGED_MODEL, size })))
}

/** The ladder at L, no bar: the pipeline and the whole-contract reader on the two larger models, the most expensive last. */
export const SCALE_LADDER: ScaleCell[] = [
  { arm: 'pipeline', model: 'sonnet', size: 'L' },
  { arm: 'whole', model: 'sonnet', size: 'L' },
  { arm: 'pipeline', model: 'opus', size: 'L' },
  { arm: 'whole', model: 'opus', size: 'L' }
]

/** If the two Opus cells together are estimated above this, the Opus whole-contract reader is dropped. */
export const OPUS_PAIR_LIMIT_USD = 15

export const SCALE_PROMPT_FILES: Record<ScaleArm, string> = { pipeline: 'prompts/extract.md', whole: 'prompts/singleshot.md', chunked: 'prompts/singleshot.md' }

/** Contracts in flight at once, by model. Fewer for the models whose single call can cost dollars. */
export const SCALE_CONCURRENCY: Record<ModelKey, number> = { haiku: 4, sonnet: 3, opus: 2 }

/** The files whose bytes the scale preregistration pins. The prompts are experiment 1's, unchanged. */
export const PINNED_SCALE_FILES = [
  'prompts/extract.md',
  'prompts/singleshot.md',
  'src/arms/schemas.ts',
  'src/arms/pipeline.ts',
  'src/arms/floor.ts',
  'src/arms/ceiling.ts',
  'src/evidence.ts',
  'src/graph.ts',
  'src/reconcile.ts',
  'src/score.ts',
  'src/terms.ts',
  'src/scale/plan.ts',
  'src/scale/client.ts',
  'src/scale/arms.ts',
  'src/scale/results.ts',
  'src/scale/hypotheses.ts',
  'src/scale/run.ts',
  'data/scale-m/world.json',
  'data/scale-m/invoices.json',
  'data/scale-m/truth.json',
  'data/scale-l/world.json',
  'data/scale-l/invoices.json',
  'data/scale-l/truth.json'
]
