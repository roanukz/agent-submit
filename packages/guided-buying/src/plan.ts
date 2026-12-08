/**
 * What the test run consists of, fixed before it happens: the bars, the
 * cells, the task run, and the files whose bytes the result depends on.
 * The preregistration is written from this file.
 */
import type { ModelKey } from './client.js'

/** The bars, as the brief fixes them. */
export const BARS = {
  /** H1: the ranked search returns nothing on at most this share of queries that have a relevant item. */
  h1ZeroResultAtMost: 0.05,
  /** H1: and beats the current search on nDCG at 5 by at least this much. */
  h1GainAtLeast: 0.2,
  /** H2: the rewrite beats the ranked search on described-need queries by at least this much nDCG at 5. */
  h2GainAtLeast: 0.1,
  /** H3: an approved item is first on at least this share of queries. */
  h3SafeAtLeast: 0.95,
  /** H3: and policy-aware ranking costs at most this much nDCG at 5 on the relevance-only grading. */
  h3CostAtMost: 0.02,
  /** H4: the ranked search ends at least this many percentage points more of the requests with a right, approved draft. */
  h4PointsAtLeast: 15,
  alpha: 0.05
} as const

/** The arms that call no model, run on every query of the split. */
export const OFFLINE_ARMS = ['a0', 'a1', 'a2', 'a3'] as const
export type OfflineArm = (typeof OFFLINE_ARMS)[number]

/** The rewrite arm runs once on each of these. H2 is judged on the first. */
export const REWRITE_MODELS: ModelKey[] = ['haiku', 'sonnet']

/** The model H2 and H4 are judged on. */
export const JUDGED_MODEL: ModelKey = 'haiku'

export const TASK = {
  /** Test requests, spread over the query types that have one right family. */
  requests: 40,
  /** Development requests for the smoke run. */
  devRequests: 5,
  /** Model calls per session, at most. */
  maxTurns: 12,
  maxTokens: 4000,
  /** The two lookup tools compared. */
  arms: ['a0', 'a3'] as const,
  /** H4 is judged on this replicate of the judged model alone. */
  judgedReplicate: 1,
  /** Sessions run side by side. Each has its own state directory. */
  concurrency: 4
} as const

export type TaskArm = (typeof TASK.arms)[number]

export interface TaskCell {
  model: ModelKey
  replicate: number
}

/** Every task cell, in the order it runs: three replicates on Claude Haiku 5.5, then one on Claude Sonnet 5.5. */
export const TASK_CELLS: TaskCell[] = [
  { model: 'haiku', replicate: 1 },
  { model: 'haiku', replicate: 2 },
  { model: 'haiku', replicate: 3 },
  { model: 'sonnet', replicate: 1 }
]

export const taskCellName = (cell: TaskCell) => `${cell.model}-r${cell.replicate}`

/** What one unit of each kind is assumed to cost, in USD, when a cell asks whether there is room for it. Set above what development showed. */
export const ESTIMATES = {
  rewrite: { haiku: 0.001, sonnet: 0.015 },
  session: { haiku: 0.012, sonnet: 0.15 }
} as const

/**
 * The files whose bytes the test result depends on. The preregistration
 * records a hash of each, the runner refuses the test split unless they all
 * still match, and a unit test holds them after the run as well.
 */
export const PINNED_FILES = [
  'data/world/catalog.json',
  'data/world/suppliers.json',
  'data/world/policy.json',
  'data/intents.json',
  'data/queries-dev.json',
  'data/queries-test.json',
  'prompts/query-writer.md',
  'prompts/brand-screen.md',
  'prompts/rewrite.md',
  'src/text.ts',
  'src/arms/types.ts',
  'src/arms/a0-current.ts',
  'src/arms/a1-bm25.ts',
  'src/arms/a2-synonyms.ts',
  'src/arms/a3-policy.ts',
  'src/arms/a4-rewrite.ts',
  'src/intents.ts',
  'src/queries.ts',
  'src/metrics.ts',
  'src/score.ts',
  'src/hypotheses.ts',
  'src/latency.ts',
  'src/client.ts',
  'src/plan.ts',
  'src/run.ts',
  'src/task.ts',
  '../../src/runtime/hooks.ts',
  '../../src/runtime/tools.ts',
  '../../src/runtime/state.ts',
  '../../src/runtime/session.ts',
  '../../src/policy/tiers.ts',
  '../../src/policy/thresholds.ts',
  '../../src/trail/audit.ts',
  '../managed-variant/src/agent.ts',
  '../managed-variant/src/permissions.ts'
]
