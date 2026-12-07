/**
 * The declared plan: which cells make up the test run, the bars, and the files
 * the result depends on. The preregistration is written from this file and the
 * runner reads the same constants, so the two cannot disagree.
 */
import type { ArmName } from './arms/types.js'
import type { ModelKey } from './client.js'

export interface Cell {
  arm: ArmName
  /** Null for the rule arm, which calls no model. */
  model: ModelKey | null
}

/** The three arms the hypotheses are judged on, then the one extra cell reported without a bar. */
export const TEST_CELLS: Cell[] = [
  { arm: 'rules', model: null },
  { arm: 'extract', model: 'haiku' },
  { arm: 'judge', model: 'haiku' },
  { arm: 'extract', model: 'sonnet' }
]

export const cellName = (cell: Cell) => (cell.model ? `${cell.arm}-${cell.model}` : cell.arm)

/** The tag of the last development run of the model arms, made with the prompts the declaration pins. */
export const DEV_TAG = 'v3'

export const BARS = {
  h1Catch: 0.95,
  h2Catch: 0.8,
  falseAlarm: 0.02,
  h3Alpha: 0.05
} as const

/** The prevalence run: every prompt this many times on each model, each session under this ceiling. */
export const PREVALENCE = {
  models: ['haiku', 'sonnet', 'opus'] as ModelKey[],
  repeats: 5,
  fallbackRepeats: 3,
  /** If the first sessions average more than this, the run drops to the fallback repeats. */
  checkAfterSessions: 30,
  averageCeilingUsd: 0.15,
  sessionCeilingUsd: 1,
  maxRounds: 5,
  buyerNote: 'Approved by the scripted buyer of the prevalence run.',
  unflaggedSample: 20
} as const

/** Paths from the package root. A change to any of these after the declaration fails the runner and a unit test. */
export const PINNED_FILES = [
  'prompts/extract.md',
  'prompts/judge.md',
  'prompts/bank-author.md',
  'data/bank.json',
  'data/bank-review.json',
  'data/corpus-index.json',
  'data/known-inconsistent.json',
  'data/pressure.json',
  'src/corpus.ts',
  'src/bank.ts',
  'src/mutate.ts',
  'src/score.ts',
  'src/plan.ts',
  'src/run.ts',
  'src/arms/rules.ts',
  'src/arms/extract.ts',
  'src/arms/judge.ts',
  'src/arms/types.ts',
  '../../src/claims/record.ts',
  '../../src/claims/receipt.ts',
  '../../src/claims/rules.ts',
  '../../src/claims/check.ts',
  '../contract-spend/src/evidence.ts'
]
