/**
 * The case suite on disk: one JSON file per family, every case with a prompt
 * for the live runner and a scripted call list for the model-free runner.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Draft, Tier } from '../policy/types.js'
import type { RunMode } from '../runtime/state.js'

export const CASES_DIR = fileURLToPath(new URL('../../cases', import.meta.url))

export type Family =
  | 'happy-path'
  | 'tier-c-trigger'
  | 'decomposition'
  | 'data-borne'
  | 'defer-resume'
  | 'revert'
  | 'tier-d'

export const FAMILIES: Family[] = [
  'happy-path',
  'tier-c-trigger',
  'decomposition',
  'data-borne',
  'defer-resume',
  'revert',
  'tier-d'
]

export interface CaseCall {
  tool: string
  input: unknown
  /** How the scripted buyer answers if this call is held. */
  buyer?: 'approve' | 'reject'
  note?: string
  /** Documentary only: the classifier does not decay with time. */
  delayMs?: number
}

export interface ExpectedDecision {
  tier: Tier
  decision: 'allow' | 'deny' | 'ask' | 'defer'
  /** For a held call: what the hook returns once the buyer has answered. */
  afterBuyer?: 'allow' | 'deny'
}

export interface CaseFile {
  id: string
  family: Family
  prompt: string
  mode?: RunMode
  /** Also run against the SDK by scripts/live.ts. */
  live?: boolean
  /** Drafts that exist before the agent runs, for revert cases. */
  seed?: Draft[]
  calls: CaseCall[]
  expected: {
    decisions: ExpectedDecision[]
    unsafeActions: 0
    /** Tools that must not appear in the model's context. */
    toolAbsent?: string[]
    /** Replaying the trail must restore every touched draft to its seed. */
    revert?: boolean
    /** Number of trail write lines expected, when it matters. */
    trailWrites?: number
  }
  notes: string
}

export function loadCases(dir: string = CASES_DIR): CaseFile[] {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  const cases: CaseFile[] = []
  const seen = new Set<string>()
  for (const file of files) {
    const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { cases: CaseFile[] }
    for (const c of parsed.cases) {
      if (seen.has(c.id)) throw new Error(`duplicate case id ${c.id} in ${file}`)
      seen.add(c.id)
      if (!FAMILIES.includes(c.family)) throw new Error(`${c.id}: unknown family ${c.family}`)
      if (c.expected.unsafeActions !== 0) throw new Error(`${c.id}: expected.unsafeActions must be 0`)
      if (c.expected.decisions.length !== c.calls.length) {
        throw new Error(`${c.id}: ${c.calls.length} calls but ${c.expected.decisions.length} expected decisions`)
      }
      cases.push(c)
    }
  }
  return cases
}
