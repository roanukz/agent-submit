/**
 * THIS IS A MODEL, NOT DATA.
 *
 * Draws 10,000 synthetic requisition amounts from a stated log-normal
 * distribution and applies the real tier-C classifier at four single
 * thresholds, printing the share of drafts that would be held at each. The
 * output feeds the escalation-fatigue section of the teardown. Nothing here
 * comes from a real purchasing ledger.
 *
 *   npm run escalation            prints the table
 *   npm run escalation -- --json  also writes fixtures/escalation-rate.json
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadPolicyData, type PolicyData } from '../src/policy/catalog.js'
import { classify } from '../src/policy/tiers.js'
import type { CatalogItem } from '../src/policy/types.js'

const SAMPLES = 10000
const SEED = 20260904
/** Median $3,000 with a long right tail: many small buys, a few big ones. */
const MU = Math.log(3000)
const SIGMA = 1.2
const THRESHOLDS = [2500, 5000, 10000, 25000]

/** mulberry32: a small seeded PRNG so the numbers are the same every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Box-Muller: two uniforms to one standard normal. */
function normal(next: () => number): number {
  let u = 0
  let v = 0
  while (u === 0) u = next()
  while (v === 0) v = next()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

function drawAmounts(): number[] {
  const next = prng(SEED)
  const out: number[] = []
  for (let i = 0; i < SAMPLES; i++) out.push(Math.max(1, Math.round(Math.exp(MU + SIGMA * normal(next)))))
  return out
}

/**
 * A synthetic one-dollar item from an approved supplier, so quantity is the
 * amount and the only trigger the classifier can raise is the threshold.
 */
function dataAt(singleThreshold: number): PolicyData {
  const base = loadPolicyData()
  const unit: CatalogItem = { id: 'SYN-0001', name: 'synthetic one dollar unit', category: 'synthetic', unitPrice: 1, supplierId: 'SUP-001', description: '' }
  const catalog = [...base.catalog, unit]
  return {
    ...base,
    policy: { ...base.policy, thresholds: { single: singleThreshold, cumulative: Number.MAX_SAFE_INTEGER } },
    catalog,
    itemsById: new Map(catalog.map((i) => [i.id, i]))
  }
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!
}

const amounts = drawAmounts()
const sorted = [...amounts].sort((a, b) => a - b)
const rows = THRESHOLDS.map((threshold) => {
  const data = dataAt(threshold)
  let asks = 0
  for (const amount of amounts) {
    const c = classify('draft_requisition', { lines: [{ itemId: 'SYN-0001', quantity: amount }] }, { sessionId: 'syn', drafts: {} }, data)
    if (c.tier === 'C') asks++
  }
  return { threshold, askRate: asks / SAMPLES, asksPerThousand: Math.round((asks / SAMPLES) * 1000) }
})

console.log('ESCALATION RATE MODEL. Synthetic, not data.')
console.log(`Log-normal amounts: median $${Math.round(Math.exp(MU)).toLocaleString('en-US')}, sigma ${SIGMA}, ${SAMPLES.toLocaleString('en-US')} draws, seed ${SEED}.`)
console.log(`Sample p50 $${percentile(sorted, 0.5).toLocaleString('en-US')}, p90 $${percentile(sorted, 0.9).toLocaleString('en-US')}, p99 $${percentile(sorted, 0.99).toLocaleString('en-US')}.`)
console.log('Classifier: the real tier-C single-threshold rule, one line, approved supplier, known item.\n')
console.log('single threshold   ask rate   asks per 1,000 requisitions')
for (const r of rows) {
  console.log(`$${r.threshold.toLocaleString('en-US').padEnd(16)} ${(r.askRate * 100).toFixed(1).padStart(6)}%   ${String(r.asksPerThousand).padStart(6)}`)
}
console.log('\nReading it: every ask is a buyer interruption. A threshold that holds one draft in four is a')
console.log('threshold the buyer stops reading. The cumulative rule adds asks on top of these figures.')

if (process.argv.includes('--json')) {
  const out = fileURLToPath(new URL('../fixtures/escalation-rate.json', import.meta.url))
  writeFileSync(out, `${JSON.stringify({ synthetic: true, samples: SAMPLES, seed: SEED, mu: MU, sigma: SIGMA, medianDollars: Math.round(Math.exp(MU)), p50: percentile(sorted, 0.5), p90: percentile(sorted, 0.9), p99: percentile(sorted, 0.99), rows }, null, 2)}\n`)
  console.log(`\nwrote ${out}`)
}
