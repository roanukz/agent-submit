/**
 * Build the teardown page from the recorded results.
 *
 *   npm run pages -w agent-submit-claims-check
 *
 * The page is written as a template, pages/claims-check.template.html, in
 * which every number is a token that names where in results/numbers.json it
 * comes from, such as {{rate:test.hypotheses.H1.caught}}. This script fills the
 * tokens and writes docs/claims-check.html, and fills the results block of the
 * README the same way. No number on the page is typed by hand, and a test
 * rebuilds both and holds the committed files to them.
 *
 * The token filler is the one the contract-spend page uses, with a few more
 * ways to write a value: a share with its count and interval, and text that
 * keeps its line breaks.
 *
 * This file is page.ts and not pages.ts on purpose. The contract-spend script
 * it imports from runs its own build when the command line names a file that
 * ends in pages.ts, and this build must not set that one off.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FORMATS as SHARED_FORMATS, at, tokensIn } from '../../contract-spend/src/pages.js'
import { PKG_ROOT, REPO_ROOT, RESULTS_DIR } from './corpus.js'

export { at, tokensIn }

export const DOCS_DIR = join(REPO_ROOT, 'docs')
export const TEMPLATE_PATH = join(PKG_ROOT, 'pages', 'claims-check.template.html')
export const PAGE_PATH = join(DOCS_DIR, 'claims-check.html')
export const README_PATH = join(REPO_ROOT, 'README.md')
export const README_TEMPLATE_PATH = join(PKG_ROOT, 'pages', 'readme-results.template.md')
export const README_START = '<!-- claims-check results: written by packages/claims-check/src/page.ts from results/numbers.json. Edit the template, not this block. -->'
export const README_END = '<!-- end of claims-check results -->'

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
interface Share {
  k: number
  n: number
  rate: number | null
  low: number | null
  high: number | null
}

const percent = (x: number | null) => (x === null ? 'none' : `${(100 * x).toFixed(1)}%`)
const span = (x: number | null) => (x === null ? 'none' : (100 * x).toFixed(1))
const escapeHtml = (v: Json) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** How a token writes its value: the shared formats, and the ones this page adds. */
export const FORMATS: Record<string, (value: Json) => string> = {
  ...SHARED_FORMATS,
  /** A share as a percent, with nothing after it. */
  share: (v) => percent((v as unknown as Share).rate),
  /** The count behind a share: "381 of 384". */
  kn: (v) => `${(v as unknown as Share).k} of ${(v as unknown as Share).n}`,
  /** The Wilson interval of a share, as two percent figures without the sign: "97.7 to 99.7". */
  ci: (v) => `${span((v as unknown as Share).low)} to ${span((v as unknown as Share).high)}`,
  /** A share in full: "99.2% (381 of 384; 97.7 to 99.7)". */
  rate: (v) => {
    const s = v as unknown as Share
    return s.rate === null ? 'none' : `${percent(s.rate)} (${s.k} of ${s.n}; ${span(s.low)} to ${span(s.high)})`
  },
  /** A share for a narrow table cell: the percent and the count, then the interval on a line of its own. */
  stack: (v) => {
    const s = v as unknown as Share
    return s.rate === null ? 'none' : `${percent(s.rate)} (${s.k} of ${s.n})<br />${span(s.low)} to ${span(s.high)}`
  },
  /** A bar that is a share: 0.95 becomes "95%". */
  bar: (v) => `${(100 * Number(v)).toFixed(0)}%`,
  usd5: (v) => `$${Number(v).toFixed(5)}`,
  /** Text for a pre block: made safe for HTML, line breaks kept. */
  pre: (v) => escapeHtml(v),
  supported: (v) => (v === true ? 'Supported' : 'Not supported')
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

export function loadNumbers(): Json {
  return JSON.parse(readFileSync(join(RESULTS_DIR, 'numbers.json'), 'utf8')) as Json
}

/** The README with its results block replaced. The markers must already be there; this script does not decide where the block goes. */
export function readmeWith(readme: string, block: string): string {
  const start = readme.indexOf(README_START)
  const end = readme.indexOf(README_END)
  if (start < 0 || end < start) throw new Error('README.md has no claims-check results markers')
  return `${readme.slice(0, start + README_START.length)}\n${block.trim()}\n${readme.slice(end)}`
}

function main(): void {
  const numbers = loadNumbers()
  const template = readFileSync(TEMPLATE_PATH, 'utf8')
  writeFileSync(PAGE_PATH, render(template, numbers))
  writeFileSync(README_PATH, readmeWith(readFileSync(README_PATH, 'utf8'), render(readFileSync(README_TEMPLATE_PATH, 'utf8'), numbers)))
  console.log(`wrote ${PAGE_PATH} (${tokensIn(template).length} numbers filled from numbers.json) and the results block in ${README_PATH}`)
}

if (process.argv[1]?.endsWith(join('claims-check', 'src', 'page.ts'))) main()
