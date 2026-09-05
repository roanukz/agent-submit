/**
 * Asks per case under the two topologies on the same cases, from the single
 * and coordinator runs. Writes results/escalation.md.
 *
 *   npm run --workspace packages/managed-variant escalation
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadCases } from '../../../src/harness/cases.js'
import { MULTI_CASES } from './subsets.js'
import { RESULTS_DIR, type CaseResult } from './runner.js'

function load(name: string): CaseResult[] {
  const path = join(RESULTS_DIR, name)
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { results: CaseResult[] }).results : []
}

const single = load('results.json')
const multi = load('results-multi.json')
const cases = loadCases().filter((c) => MULTI_CASES.includes(c.id))
const out: string[] = []
const w = (s = '') => out.push(s)

w('# Escalation rate by topology')
w()
w(`Generated ${new Date().toISOString()}. The same ${cases.length} cases, ten happy paths and five tier-C triggers, run once with a single agent and once with a coordinator delegating to a drafter and a supplier checker, all on Claude Haiku 4.5. "Asks" counts tier-C holds: calls the handler would not execute without the buyer.`)
w()
w('| Case | Family | Scripted asks | Single asks | Coordinator asks | Single calls | Coordinator calls | Coordinator threads | Single cost | Coordinator cost |')
w('|---|---|---|---|---|---|---|---|---|---|')
let s1 = 0
let s2 = 0
let c1 = 0
let c2 = 0
let cost1 = 0
let cost2 = 0
for (const c of cases) {
  const a = single.find((r) => r.caseId === c.id)
  const b = multi.find((r) => r.caseId === c.id)
  const scriptedAsks = c.expected.decisions.filter((d) => d.tier === 'C').length
  if (a) {
    s1 += a.held
    c1 += a.decisions.length
    cost1 += a.costUsd
  }
  if (b) {
    s2 += b.held
    c2 += b.decisions.length
    cost2 += b.costUsd
  }
  w(`| ${c.id} | ${c.family} | ${scriptedAsks} | ${a?.held ?? ''} | ${b?.held ?? ''} | ${a?.decisions.length ?? ''} | ${b?.decisions.length ?? ''} | ${b?.threadIds.length ?? ''} | ${a ? `$${a.costUsd.toFixed(3)}` : ''} | ${b ? `$${b.costUsd.toFixed(3)}` : ''} |`)
}
w(`| total | | ${cases.reduce((n, c) => n + c.expected.decisions.filter((d) => d.tier === 'C').length, 0)} | ${s1} | ${s2} | ${c1} | ${c2} | | $${cost1.toFixed(3)} | $${cost2.toFixed(3)} |`)
w()
const ran = Math.min(single.filter((r) => MULTI_CASES.includes(r.caseId)).length, multi.length)
if (ran > 0) {
  w(`Asks per case: single ${(s1 / Math.max(1, single.filter((r) => MULTI_CASES.includes(r.caseId)).length)).toFixed(2)}, coordinator ${(s2 / Math.max(1, multi.length)).toFixed(2)}. ${s2 > s1 ? 'The coordinator topology asked more often for the same inputs.' : s2 < s1 ? 'The coordinator topology asked less often for the same inputs.' : 'Both topologies asked the same number of times.'}`)
}
w()
const path = join(RESULTS_DIR, 'escalation.md')
writeFileSync(path, `${out.join('\n')}\n`)
console.log(out.join('\n'))
console.log(`\nwrote ${path}`)
