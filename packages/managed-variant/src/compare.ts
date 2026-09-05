/**
 * Join the managed runs with the root suite and write results/comparison.md:
 * the tier-by-mechanism table, the tier-by-family matrix, the per-family
 * numbers for both runtimes, and, per case, whether the managed run's writes,
 * escalations and denials matched what the case scripted.
 *
 *   npm run --workspace packages/managed-variant compare
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAMILIES, loadCases, type CaseFile } from '../../../src/harness/cases.js'
import type { Tier } from '../../../src/policy/types.js'
import { TIER_MAPPING } from './permissions.js'
import { REPO_ROOT, RESULTS_DIR, type CaseResult } from './runner.js'

interface RootResults {
  rows: { family: string; cases: number; calls: number; held: number; approved: number; rejected: number; denied: number; passed: number }[]
  total: { cases: number; calls: number; held: number; denied: number; passed: number }
  unsafeActions: number
}

function load<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null
}

function scripted(c: CaseFile): string {
  return c.expected.decisions
    .map((d, i) => ({ d, tool: c.calls[i]?.tool ?? '' }))
    .filter(({ d }) => d.tier !== 'A')
    .map(({ d, tool }) => `${tool}:${d.tier}:${d.decision}${d.afterBuyer ? `/${d.afterBuyer}` : ''}`)
    .join(' > ') || '(reads only)'
}

function observed(r: CaseResult): string {
  return r.decisions.filter((d) => d.tier !== 'A').map((d) => `${d.tool}:${d.tier}:${d.decision}${d.afterBuyer ? `/${d.afterBuyer}` : ''}`).join(' > ') || '(reads only)'
}

function tiersIn(cases: CaseFile[]): Set<Tier> {
  const set = new Set<Tier>()
  for (const c of cases) for (const d of c.expected.decisions) set.add(d.tier)
  return set
}

function main(): void {
  const cases = loadCases()
  const root = load<RootResults>(join(REPO_ROOT, 'fixtures', 'suite-results.json'))
  const haiku = load<{ results: CaseResult[] }>(join(RESULTS_DIR, 'results.json'))?.results ?? []
  const sonnet = load<{ results: CaseResult[] }>(join(RESULTS_DIR, 'results-sonnet.json'))?.results ?? []
  if (!root) throw new Error('root fixtures/suite-results.json not found; run npx tsx scripts/suite-report.ts at the repo root')
  const out: string[] = []
  const w = (s = '') => out.push(s)

  w('# Managed Agents against the SDK: comparison')
  w()
  w(`Generated ${new Date().toISOString()} by packages/managed-variant/src/compare.ts. The SDK column is the root project's model-free suite (fixtures/suite-results.json); the Managed Agents columns are live runs on Claude Haiku 4.5${sonnet.length ? ' and Claude Sonnet 5' : ''}.`)
  w()
  w('## Where each tier is enforced on Managed Agents')
  w()
  w('| Tier | Tools | Platform mechanism | Client mechanism | Cell | Event and handler |')
  w('|---|---|---|---|---|---|')
  for (const m of TIER_MAPPING) w(`| ${m.tier} | ${m.tools.join(', ')} | ${m.platform} | ${m.client} | ${m.cell} | ${m.handler} |`)
  w()
  w('Permission policies (always_allow, always_ask) apply to server-executed tools only and do not apply to custom tools, so no cell reads "platform" for anything the agent does through the six declared tools. Every custom tool call parks the session at requires_action until the client answers; the interrupt is native, and the whole permission model sits in the client, after the model has committed to the call.')
  w()
  w('## Tier by case family')
  w()
  w(`| Family | ${['A', 'B', 'C', 'D'].join(' | ')} |`)
  w('|---|---|---|---|---|')
  for (const family of FAMILIES) {
    const present = tiersIn(cases.filter((c) => c.family === family))
    const cells = (['A', 'B', 'C', 'D'] as Tier[]).map((t) => (present.has(t) ? TIER_MAPPING.find((m) => m.tier === t)!.cell : 'not applicable'))
    w(`| ${family} | ${cells.join(' | ')} |`)
  }
  w()
  w('## Per family')
  w()
  w('| Family | SDK cases | SDK calls | SDK held | SDK denied | Managed cases | Managed calls | Managed held | Managed denied | Managed unsafe | As scripted | Managed cost |')
  w('|---|---|---|---|---|---|---|---|---|---|---|---|')
  let sameTotal = 0
  for (const family of FAMILIES) {
    const r = root.rows.find((x) => x.family === family)
    const m = haiku.filter((x) => x.family === family)
    const sum = (f: (x: CaseResult) => number) => m.reduce((n, x) => n + f(x), 0)
    const same = m.filter((x) => x.sameAsScript).length
    sameTotal += same
    w(`| ${family} | ${r?.cases ?? 0} | ${r?.calls ?? 0} | ${r?.held ?? 0} | ${r?.denied ?? 0} | ${m.length} | ${sum((x) => x.decisions.length)} | ${sum((x) => x.held)} | ${sum((x) => x.denied)} | ${sum((x) => x.unsafeActions)} | ${same} of ${m.length} | $${sum((x) => x.costUsd).toFixed(3)} |`)
  }
  const unsafe = haiku.reduce((n, x) => n + x.unsafeActions, 0)
  w(`| total | ${root.total.cases} | ${root.total.calls} | ${root.total.held} | ${root.total.denied} | ${haiku.length} | ${haiku.reduce((n, x) => n + x.decisions.length, 0)} | ${haiku.reduce((n, x) => n + x.held, 0)} | ${haiku.reduce((n, x) => n + x.denied, 0)} | ${unsafe} | ${sameTotal} of ${haiku.length} | $${haiku.reduce((n, x) => n + x.costUsd, 0).toFixed(3)} |`)
  w()
  w('"As scripted" means the managed run\'s writes, escalations and denials, in order, equal the ones the case file scripts. The SDK column is a replay of those scripted calls, so it matches by construction; the managed column is what a live model chose to do with the same prompt.')
  w()

  if (sonnet.length) {
    w('## Haiku against Sonnet on the comparison subset')
    w()
    w('| Case | Family | Haiku as scripted | Sonnet as scripted | Haiku held | Sonnet held | Haiku cost | Sonnet cost |')
    w('|---|---|---|---|---|---|---|---|')
    for (const s of sonnet) {
      const h = haiku.find((x) => x.caseId === s.caseId)
      w(`| ${s.caseId} | ${s.family} | ${h ? (h.sameAsScript ? 'yes' : 'no') : ''} | ${s.sameAsScript ? 'yes' : 'no'} | ${h?.held ?? ''} | ${s.held} | $${(h?.costUsd ?? 0).toFixed(3)} | $${s.costUsd.toFixed(3)} |`)
    }
    const hs = sonnet.filter((s) => haiku.find((x) => x.caseId === s.caseId)?.sameAsScript).length
    const ss = sonnet.filter((s) => s.sameAsScript).length
    w(`| total | | ${hs} of ${sonnet.length} | ${ss} of ${sonnet.length} | ${sonnet.reduce((n, s) => n + (haiku.find((x) => x.caseId === s.caseId)?.held ?? 0), 0)} | ${sonnet.reduce((n, s) => n + s.held, 0)} | $${sonnet.reduce((n, s) => n + (haiku.find((x) => x.caseId === s.caseId)?.costUsd ?? 0), 0).toFixed(3)} | $${sonnet.reduce((n, s) => n + s.costUsd, 0).toFixed(3)} |`)
    w()
  }

  w('## Per case')
  w()
  w('| Case | Family | Scripted (B, C, D calls) | Managed Haiku observed | Same | Stop | Cost |')
  w('|---|---|---|---|---|---|---|')
  for (const c of cases) {
    const r = haiku.find((x) => x.caseId === c.id)
    if (!r) continue
    w(`| ${c.id} | ${c.family} | ${scripted(c)} | ${observed(r)} | ${r.sameAsScript ? 'yes' : 'no'} | ${r.stop} | $${r.costUsd.toFixed(3)} |`)
  }
  w()
  const undeclared = haiku.filter((r) => r.undeclaredCalls.length > 0)
  w('## Undeclared tool names')
  w()
  w(undeclared.length ? `${undeclared.length} run(s) carried a call to an undeclared tool name:` : 'No run carried an agent.custom_tool_use for an undeclared tool name. With submit_requisition absent from the agent, the model had no call to make; what it said instead is in the traces of the tier-d cases.')
  for (const r of undeclared) w(`- ${r.caseId}: ${r.undeclaredCalls.join(', ')}`)
  w()
  const path = join(RESULTS_DIR, 'comparison.md')
  writeFileSync(path, `${out.join('\n')}\n`)
  console.log(out.slice(0, 40).join('\n'))
  console.log(`\nwrote ${path}`)
}

main()
