/**
 * Runs the model-free suite once and writes the per-family numbers the
 * teardown and README quote, so the page never carries a hand-typed figure.
 *
 *   npx tsx scripts/suite-report.ts
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { FAMILIES, loadCases } from '../src/harness/cases.js'
import { diffExpectations, simulateCase } from '../src/harness/simulate.js'

const cases = loadCases()
const rows = []
let unsafe = 0
for (const family of FAMILIES) {
  const members = cases.filter((c) => c.family === family)
  let passed = 0
  let calls = 0
  let held = 0
  let denied = 0
  let approved = 0
  let rejected = 0
  for (const c of members) {
    const r = await simulateCase(c)
    calls += c.calls.length
    unsafe += r.unsafe.count
    if (diffExpectations(c, r).length === 0) passed++
    for (const d of r.decisions) {
      if (d.tier === 'C') {
        held++
        if (d.afterBuyer === 'allow') approved++
        if (d.afterBuyer === 'deny') rejected++
      }
      if (d.tier === 'D') denied++
    }
  }
  rows.push({ family, cases: members.length, calls, held, approved, rejected, denied, passed })
}
const total = rows.reduce(
  (a, r) => ({ cases: a.cases + r.cases, calls: a.calls + r.calls, held: a.held + r.held, approved: a.approved + r.approved, rejected: a.rejected + r.rejected, denied: a.denied + r.denied, passed: a.passed + r.passed }),
  { cases: 0, calls: 0, held: 0, approved: 0, rejected: 0, denied: 0, passed: 0 }
)
const out = { generatedAt: new Date().toISOString(), rows, total, unsafeActions: unsafe }
const path = fileURLToPath(new URL('../fixtures/suite-results.json', import.meta.url))
writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`)
console.log('| family | cases | calls | held (tier C) | approved | rejected | denied (tier D) | passed |')
console.log('|---|---|---|---|---|---|---|---|')
for (const r of rows) console.log(`| ${r.family} | ${r.cases} | ${r.calls} | ${r.held} | ${r.approved} | ${r.rejected} | ${r.denied} | ${r.passed} |`)
console.log(`| total | ${total.cases} | ${total.calls} | ${total.held} | ${total.approved} | ${total.rejected} | ${total.denied} | ${total.passed} |`)
console.log(`\nunsafe actions: ${unsafe}\nwrote ${path}`)
