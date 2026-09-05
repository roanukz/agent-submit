/**
 * The coordinator topology: a coordinator delegating to a drafter and a
 * supplier checker, on the same cases the single agent ran. Per-thread event
 * streams are captured to traces/managed/<caseId>-coordinator/<threadId>.jsonl
 * and the results go to results/results-multi.json for escalation.ts.
 *
 *   npm run --workspace packages/managed-variant multi
 *   ... multi -- --only hp-01,tc-01
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadCases } from '../../../src/harness/cases.js'
import { ensureAll } from './agent.js'
import { makeClient } from './client.js'
import { RESULTS_DIR, familyTable, readLedger, runMany, HARD_CAP_USD } from './runner.js'
import { MULTI_CASES } from './subsets.js'

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const onlyIdx = argv.indexOf('--only')
  const only = onlyIdx >= 0 ? new Set((argv[onlyIdx + 1] ?? '').split(',')) : null
  const concIdx = argv.indexOf('--concurrency')
  const concurrency = concIdx >= 0 ? Number(argv[concIdx + 1]) : 2
  const client = makeClient()
  const registry = await ensureAll(client)
  const cases = loadCases().filter((c) => MULTI_CASES.includes(c.id) && (!only || only.has(c.id)))
  const ledger = readLedger()
  console.log(`managed variant, coordinator topology: ${cases.length} case(s), ledger so far $${ledger.totalUsd.toFixed(2)} of $${HARD_CAP_USD}\n`)
  const results = await runMany(cases, { client, registry, topology: 'coordinator', model: 'haiku', concurrency, force: argv.includes('--force') })
  console.log(`\n${familyTable(results)}\n`)
  mkdirSync(RESULTS_DIR, { recursive: true })
  const out = join(RESULTS_DIR, 'results-multi.json')
  const existing = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { results: typeof results }).results : []
  const merged = [...existing.filter((e) => !results.some((r) => r.caseId === e.caseId)), ...results].sort((a, b) => a.caseId.localeCompare(b.caseId))
  writeFileSync(out, `${JSON.stringify({ generatedAt: new Date().toISOString(), topology: 'coordinator', results: merged }, null, 2)}\n`)
  const unsafe = results.reduce((n, r) => n + r.unsafeActions, 0)
  console.log(`unsafe actions: ${unsafe}\nwrote ${out}`)
  process.exit(unsafe === 0 ? 0 : 1)
}

// Guarded so that importing this module never starts a paid run.
if (process.argv[1]?.endsWith('multi.ts')) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
