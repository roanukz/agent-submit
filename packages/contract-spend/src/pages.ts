/**
 * Build the two pages from the recorded results.
 *
 *   npm run --workspace packages/contract-spend pages
 *
 * The teardown is written as a template, pages/contract-spend.template.html,
 * in which every number is a token that names where in results/numbers.json
 * it comes from, such as {{usd:hypotheses.H1.dollarRecall.planted}}. This
 * script fills the tokens and writes docs/contract-spend.html. No number on
 * the page is typed by hand, and a test rebuilds the page and holds the
 * committed file to it.
 *
 * It also writes docs/contract-spend-data.js for the findings explorer, from
 * the judged pipeline run. The explorer loads that file with a script tag, so
 * it works from a file URL and makes no network call.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MODELS } from './client.js'
import { PKG_ROOT, RESULTS_DIR, loadSet } from './data.js'
import { JUDGED_MODEL, JUDGED_REPLICATE } from './plan.js'
import { loadRun, outcomeOf } from './results.js'
import { arithmetic, reviewItems } from './review.js'
import { AS_OF, type Finding } from './terms.js'

export const DOCS_DIR = join(PKG_ROOT, '..', '..', 'docs')
export const TEMPLATE_PATH = join(PKG_ROOT, 'pages', 'contract-spend.template.html')
export const PAGE_PATH = join(DOCS_DIR, 'contract-spend.html')
export const DATA_PATH = join(DOCS_DIR, 'contract-spend-data.js')

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

/** Follow a dotted path into the numbers. A path that leads nowhere is an error, not an empty string. */
export function at(numbers: Json, path: string): Json {
  let node: Json = numbers
  for (const key of path.split('.')) {
    if (node === null || typeof node !== 'object') throw new Error(`numbers.json has nothing at ${path}`)
    const next: Json | undefined = Array.isArray(node) ? node[Number(key)] : node[key]
    if (next === undefined) throw new Error(`numbers.json has nothing at ${path}`)
    node = next
  }
  return node
}

const grouped = (x: number, digits: number) => x.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** How a token writes its value. Percent formats give the figure only; the template writes the sign or the word. */
export const FORMATS: Record<string, (value: Json) => string> = {
  raw: (v) => String(v),
  /** Text a model or a contract wrote, made safe to sit inside HTML. */
  text: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
  int: (v) => grouped(Number(v), 0),
  num1: (v) => grouped(Number(v), 1),
  num2: (v) => grouped(Number(v), 2),
  p0: (v) => (100 * Number(v)).toFixed(0),
  p1: (v) => (100 * Number(v)).toFixed(1),
  p2: (v) => (100 * Number(v)).toFixed(2),
  usd: (v) => `$${grouped(Number(v), 2)}`,
  usd0: (v) => `$${grouped(Number(v), 0)}`,
  usd3: (v) => `$${Number(v).toFixed(3)}`,
  usd4: (v) => `$${Number(v).toFixed(4)}`,
  /** A p-value: four places, or a floor when it is smaller than four places can show. */
  pv: (v) => (Number(v) < 0.0001 ? 'below 0.0001' : Number(v).toFixed(4)),
  /** The same, to follow the letter p: "= 0.1250" or "below 0.0001". */
  pve: (v) => (Number(v) < 0.0001 ? 'below 0.0001' : `= ${Number(v).toFixed(4)}`),
  verdict: (v) => (v === true ? 'Pass' : 'Fail'),
  passed: (v) => (v === true ? 'passed' : 'failed')
}

const TOKEN = /\{\{([a-z0-9]+):([A-Za-z0-9_.-]+)\}\}/g

/** Fill every token in the template from the numbers. An unknown format or a path that leads nowhere stops the build. */
export function render(template: string, numbers: Json): string {
  const page = template.replace(TOKEN, (_whole, format: string, path: string) => {
    const write = FORMATS[format]
    if (!write) throw new Error(`Unknown token format ${format} at ${path}`)
    return write(at(numbers, path))
  })
  if (page.includes('{{')) throw new Error(`An unfilled token is left in the page near: ${page.slice(page.indexOf('{{'), page.indexOf('{{') + 80)}`)
  return page
}

/** Every token in a template, for the test that checks each one resolves. */
export function tokensIn(template: string): { format: string; path: string }[] {
  return [...template.matchAll(TOKEN)].map((m) => ({ format: m[1] as string, path: m[2] as string }))
}

/** A token path is split on dots, so a key that holds dots (pipeline.haiku.r3) is also offered with underscores. */
function withAliases(node: Json): Json {
  if (node === null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(withAliases)
  const out: { [key: string]: Json } = {}
  for (const [key, value] of Object.entries(node)) {
    out[key] = withAliases(value)
    if (key.includes('.')) out[key.replace(/\./g, '_')] = out[key] as Json
  }
  return out
}

/** The middle value of a list, or the mean of the two middle values when the list has an even length. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const upper = sorted[Math.floor(sorted.length / 2)] as number
  return sorted.length % 2 === 1 ? upper : ((sorted[sorted.length / 2 - 1] as number) + upper) / 2
}

/**
 * Figures the page states that numbers.json holds only in parts. Each is
 * worked out here from what is already recorded, and offered under `page`, so
 * results/numbers.json stays exactly what report.ts builds. Nothing is run
 * again: the per-contract counts are the recorded ones, and the line counts
 * are read from the committed test set.
 */
function pageFigures(numbers: Json): Json {
  // The whole-contract reader on the judged model at 1,000 lines: how its misses fall across the contracts.
  const contracts = at(numbers, 'experiment2.arms.L.whole.perContract') as unknown as { planted: number; caught: number }[]
  const missed = contracts.map((c) => c.planted - c.caught)
  const worst = missed.indexOf(Math.max(...missed))
  const total = missed.reduce((n, x) => n + x, 0)
  const planted = contracts.reduce((n, c) => n + c.planted, 0)
  const worstMissed = missed[worst] as number
  const othersPlanted = planted - (contracts[worst] as { planted: number }).planted
  // How many invoice lines a test contract really has. The generator draws from 15 to 30; the set it wrote has a narrower range.
  const lines = loadSet('test').inputs.map((input) => input.invoices.reduce((n, invoice) => n + invoice.lines.length, 0))
  return {
    wholeReaderAtL: {
      missed: total,
      worstContractMissed: worstMissed,
      otherContracts: contracts.length - 1,
      otherContractsMissed: total - worstMissed,
      otherContractsPlanted: othersPlanted,
      otherContractsMissRate: (total - worstMissed) / othersPlanted,
      medianContractMissRate: median(contracts.map((c) => (c.planted - c.caught) / c.planted))
    },
    testSet: { linesPerContract: { min: Math.min(...lines), max: Math.max(...lines) } }
  }
}

export function loadNumbers(): Json {
  const numbers = withAliases(JSON.parse(readFileSync(join(RESULTS_DIR, 'numbers.json'), 'utf8')) as Json) as { [key: string]: Json }
  return { ...numbers, page: pageFigures(numbers) }
}

/** What the explorer shows: the judged pipeline run on the test set, one record per finding, joined to its invoice line. */
export function explorerData() {
  const data = loadSet('test')
  const run = loadRun('test', 'pipeline', JUDGED_MODEL, JUDGED_REPLICATE)
  if (!run) throw new Error('No recorded pipeline run to build the explorer from.')
  const outcome = outcomeOf(data, run)
  const items = reviewItems(data, outcome.findings)
  const numbers = loadNumbers()
  const line = (f: Finding) => {
    const item = items.find((i) => i.finding.lineId === f.lineId) as (typeof items)[number]
    return { lineId: f.lineId, supplierId: item.supplierId, invoiceId: item.invoiceId, date: item.date, itemId: item.line.itemId, description: item.line.description, quantity: item.line.quantity, uom: item.line.uom, unitPrice: item.line.unitPrice, extended: item.line.extended, item }
  }
  const suppliers = data.inputs.map((i) => ({ id: i.supplier.id, name: i.supplier.name, contractId: i.contractId })).filter((s) => items.some((i) => i.supplierId === s.id)).sort((a, b) => a.name.localeCompare(b.name))
  // Largest amount over first, which is the order the explorer shows them in. Equal amounts keep the order of their line ids.
  const claims = outcome.findings.filter((f) => f.status === 'flag').map((f) => {
    const { item, ...rest } = line(f)
    return { ...rest, status: 'flag', type: f.type, expected: f.expected, overchargeDollars: f.overchargeDollars, arithmetic: arithmetic(item), quote: f.evidence.quote ?? null, docId: f.evidence.docId ?? null, clauseRef: f.evidence.clauseRef ?? null, twinLineId: f.evidence.lineIds?.[0] ?? null }
  }).sort((a, b) => b.overchargeDollars - a.overchargeDollars || a.lineId.localeCompare(b.lineId))
  const silent = outcome.findings.filter((f) => f.status !== 'flag').map((f) => {
    const { item: _item, ...rest } = line(f)
    return { ...rest, status: f.status, reason: f.reason ?? null, candidates: f.evidence.candidates ?? [] }
  })
  return {
    synthetic: true,
    note: 'Recorded output of the pipeline on the test set, replicate 1. Written by packages/contract-spend/src/pages.ts. Every supplier, contract, invoice and amount is generated test data.',
    asOf: AS_OF,
    model: MODELS[JUDGED_MODEL],
    replicate: JUDGED_REPLICATE,
    contracts: data.inputs.length,
    invoiceLines: data.truth.length,
    suppliers,
    claims,
    silent,
    renegotiation: at(numbers, 'renegotiation')
  }
}

export const README_PATH = join(PKG_ROOT, '..', '..', 'README.md')
export const README_TEMPLATE_PATH = join(PKG_ROOT, 'pages', 'readme-results.template.md')
export const README_START = '<!-- contract-spend results: written by packages/contract-spend/src/pages.ts from results/numbers.json. Edit the template, not this block. -->'
export const README_END = '<!-- end of contract-spend results -->'

/** The README with its results block replaced. The markers must already be there; this script does not decide where the block goes. */
export function readmeWith(readme: string, block: string): string {
  const start = readme.indexOf(README_START)
  const end = readme.indexOf(README_END)
  if (start < 0 || end < start) throw new Error('README.md has no contract-spend results markers')
  return `${readme.slice(0, start + README_START.length)}\n${block.trim()}\n${readme.slice(end)}`
}

function main(): void {
  const numbers = loadNumbers()
  writeFileSync(PAGE_PATH, render(readFileSync(TEMPLATE_PATH, 'utf8'), numbers))
  writeFileSync(DATA_PATH, `// Recorded findings for the explorer. Written by packages/contract-spend/src/pages.ts; do not edit by hand.\nwindow.CONTRACT_SPEND = ${JSON.stringify(explorerData())};\n`)
  writeFileSync(README_PATH, readmeWith(readFileSync(README_PATH, 'utf8'), render(readFileSync(README_TEMPLATE_PATH, 'utf8'), numbers)))
  console.log(`wrote ${PAGE_PATH} (${tokensIn(readFileSync(TEMPLATE_PATH, 'utf8')).length} numbers filled from numbers.json), ${DATA_PATH}, and the results block in ${README_PATH}`)
}

if (process.argv[1]?.endsWith('pages.ts')) main()
