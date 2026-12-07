/**
 * The declared run plan, in one place. The preregistration writes it down,
 * the runner executes it in this order, and the report reads it back. The
 * four hypotheses are judged on the first replicate on Claude Haiku 5.5 and
 * on nothing else.
 */
import type { ModelKey } from './client.js'

export type ModelArm = 'singleshot' | 'agent' | 'pipeline'

export interface Cell {
  arm: ModelArm
  model: ModelKey
  replicate: number
}

export const MODEL_ARMS: ModelArm[] = ['singleshot', 'agent', 'pipeline']
export const JUDGED_MODEL: ModelKey = 'haiku'
export const JUDGED_REPLICATE = 1
export const REPLICATES = [1, 2, 3]

/** The model ladder: one replicate each, no bar. */
export const LADDER: Cell[] = [
  { arm: 'pipeline', model: 'sonnet', replicate: 1 },
  { arm: 'singleshot', model: 'sonnet', replicate: 1 },
  { arm: 'pipeline', model: 'opus', replicate: 1 },
  { arm: 'singleshot', model: 'opus', replicate: 1 }
]

/** Every cell of the test run, in the order it runs: the judged replicate first, the most expensive model last. */
export function declaredCells(): Cell[] {
  const haiku = REPLICATES.flatMap((replicate) => MODEL_ARMS.map((arm) => ({ arm, model: JUDGED_MODEL, replicate })))
  return [...haiku, ...LADDER]
}

export const PROMPT_FILES: Record<ModelArm, string> = { singleshot: 'prompts/singleshot.md', agent: 'prompts/agent.md', pipeline: 'prompts/extract.md' }

/** The files whose bytes the preregistration pins. A change to any of them after the declaration is a change to the experiment. */
export const PINNED_FILES = [
  'prompts/extract.md',
  'prompts/singleshot.md',
  'prompts/agent.md',
  'src/arms/schemas.ts',
  'src/arms/extract.ts',
  'src/arms/singleshot.ts',
  'src/arms/agent.ts',
  'src/arms/pipeline.ts',
  'src/arms/floor.ts',
  'src/arms/ceiling.ts',
  'src/evidence.ts',
  'src/graph.ts',
  'src/reconcile.ts',
  'src/score.ts',
  'src/hypotheses.ts',
  'src/terms.ts',
  'src/client.ts',
  'src/plan.ts',
  'src/results.ts',
  'src/run.ts',
  'data/test/world.json',
  'data/test/invoices.json',
  'data/test/truth.json'
]
