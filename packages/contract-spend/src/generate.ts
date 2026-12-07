/**
 * Write the data sets from their seeds.
 *
 *   npm run --workspace packages/contract-spend generate
 *
 * Dev is seed 1 with 16 contracts, test is seed 2 with 40. The two scale sets
 * of experiment 2 are seed 3 (12 contracts of 30 items and 200 invoice lines)
 * and seed 4 (12 contracts of 100 items and 1,000 invoice lines). The same
 * seed writes the same bytes, and a test checks the committed files against a
 * fresh run.
 */
import { buildSet, writeSet } from './data.js'
import { DECOY_TYPES, GAP_KINDS, OVERCHARGE_TYPES } from './terms.js'
import type { SetName } from './world.js'
import { isHeldOut } from './world.js'

function summarize(set: SetName): void {
  const data = buildSet(set)
  const dir = writeSet(set, data)
  const count = (pred: (t: (typeof data.truth)[number]) => boolean) => data.truth.filter(pred).length
  const terms = data.world.trueReadings.flatMap((r) => r.terms)
  console.log(`${set}: ${data.world.contracts.length} contracts, ${data.documents.length} documents, ${data.invoices.length} invoices, ${data.truth.length} lines`)
  console.log(`  clean ${count((t) => t.label === 'clean')}, overcharge ${count((t) => t.label === 'overcharge')}, decoy ${count((t) => t.label === 'decoy')}, gap ${count((t) => t.label === 'gap')}, undercharged ${count((t) => t.undercharge)}`)
  console.log(`  overcharge dollars ${data.truth.reduce((n, t) => n + t.dollars, 0).toFixed(2)}`)
  console.log(`  by type: ${OVERCHARGE_TYPES.map((k) => `${k} ${count((t) => t.overchargeType === k)}`).join(', ')}`)
  console.log(`  decoys: ${DECOY_TYPES.map((k) => `${k} ${count((t) => t.decoyType === k)}`).join(', ')}`)
  console.log(`  gaps: ${GAP_KINDS.map((k) => `${k} ${count((t) => t.gapKind === k)}`).join(', ')}`)
  console.log(`  terms ${terms.length}, in a test-only family ${terms.filter((t) => isHeldOut(t.family)).length}; overcharges under a test-only family ${count((t) => t.label === 'overcharge' && t.heldOutFamily)}`)
  console.log(`  wrote ${dir}`)
}

if (process.argv[1]?.endsWith('generate.ts')) {
  summarize('dev')
  summarize('test')
  summarize('scale-m')
  summarize('scale-l')
}
