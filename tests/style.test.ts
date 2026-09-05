import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sources } from './spelling.test.js'

/**
 * House style that a reader would notice and a reviewer would flag. Every rule
 * here is one the PRD or the portfolio conventions state; none is taste.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DOCS = join(ROOT, 'docs')
const BASE = 'https://roanukz.github.io/agent-submit/'

/** This file defines the rules, so it names the patterns it bans and is skipped. */
const files = () =>
  sources(ROOT)
    .filter((p) => !p.endsWith('style.test.ts'))
    .map((p) => ({ rel: relative(ROOT, p), body: readFileSync(p, 'utf8') }))

describe('punctuation and words', () => {
  it('has no em or en dashes anywhere a reader or a maintainer sees', () => {
    const hits = files().flatMap(({ rel, body }) => {
      const out: string[] = []
      body.split('\n').forEach((line, i) => {
        if (/[–—]/.test(line)) out.push(`${rel}:${i + 1}`)
      })
      return out
    })
    expect(hits).toEqual([])
  })

  it('says cut, not kill, when dropping scope', () => {
    const hits = files().filter(({ body }) => /\bkill/i.test(body)).map((f) => f.rel)
    expect(hits).toEqual([])
  })

  it('names no employer, client or vendor artifacts', () => {
    const banned = /booz\s*allen|ivalua|icertis/i
    const hits = files().filter(({ body }) => banned.test(body)).map((f) => f.rel)
    expect(hits).toEqual([])
  })

  it('never describes the author as a non-developer', () => {
    const hits = files().filter(({ body }) => /not a developer|non-developer/i.test(body)).map((f) => f.rel)
    expect(hits).toEqual([])
  })

  it('labels every data file synthetic', () => {
    for (const name of ['catalog.json', 'suppliers.json']) {
      const parsed = JSON.parse(readFileSync(join(ROOT, 'data', name), 'utf8')) as { synthetic?: boolean }
      expect(parsed.synthetic, name).toBe(true)
    }
    const policy = JSON.parse(readFileSync(join(ROOT, 'data', 'policy.json'), 'utf8')) as { buyer: { synthetic: boolean } }
    expect(policy.buyer.synthetic).toBe(true)
  })
})

describe('teardown page', () => {
  const html = () => readFileSync(join(DOCS, 'index.html'), 'utf8')

  it('exists with the shared hero: eyebrow, product name as h1, byline, two calls to action, facts strip', () => {
    const page = html()
    expect(page).toContain('<p class="eyebrow">Product teardown</p>')
    expect(page).toMatch(/<h1>Should My Agent Submit This\?<\/h1>/)
    expect(page).toContain('Roanuk Zaman &middot; Product teardown of a tool I designed, directed')
    expect(page).toContain('class="facts"')
    expect((page.match(/class="btn btn-/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the search title suffix and carries the required metadata block', () => {
    const page = html()
    expect(page).toContain('<title>Should My Agent Submit This? A Product Teardown</title>')
    expect(page).toContain('<meta name="author" content="Roanuk Zaman" />')
    expect(page).toContain('<meta property="article:author" content="Roanuk Zaman" />')
    expect(page).toContain(`content="${BASE}og-image.png"`)
    expect(page).toContain('property="og:image:width" content="2400"')
    expect(page).toContain('property="og:image:height" content="1254"')
    expect(page).toContain('property="og:image:alt"')
    expect(page).toContain('name="twitter:card" content="summary_large_image"')
    expect(page).toContain(`property="og:url" content="${BASE}"`)
    expect(page).toContain('property="og:type" content="article"')
  })

  it('numbers body parts with Arabic numerals and the contents rail repeats the kicker text', () => {
    const page = html()
    const kickers = [...page.matchAll(/<p class="section-kicker">(Part \d+)<\/p>/g)].map((m) => m[1])
    expect(kickers.length).toBeGreaterThanOrEqual(8)
    kickers.forEach((label, i) => expect(label).toBe(`Part ${i + 1}`))
    // The rail lists the same parts in the same order, numbered the same way.
    kickers.forEach((_, i) => expect(page).toMatch(new RegExp(`<li><a href="#[a-z-]+">${i + 1}\\. `)))
  })

  it('makes no network request of its own', () => {
    const page = html()
    for (const banned of ['<script src="http', 'fonts.googleapis', '@import url(http', 'cdn.']) expect(page).not.toContain(banned)
  })

  it('reports the suite numbers from the generated results file, not by hand', () => {
    const results = JSON.parse(readFileSync(join(ROOT, 'fixtures', 'suite-results.json'), 'utf8')) as { total: { cases: number; calls: number }; unsafeActions: number }
    const page = html()
    expect(page).toContain(`${results.total.cases} cases`)
    expect(page).toContain(`${results.total.calls} scripted tool calls`)
    expect(results.unsafeActions).toBe(0)
  })
})

describe('share card', () => {
  const svgPath = join(DOCS, 'og-image.svg')
  const pngPath = join(DOCS, 'og-image.png')

  it('exists as SVG source and a rendered PNG', () => {
    expect(existsSync(svgPath)).toBe(true)
    expect(existsSync(pngPath)).toBe(true)
  })

  it('renders at two times the 1200 by 627 coordinate space', () => {
    const blob = readFileSync(pngPath)
    expect(blob.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(blob.readUInt32BE(16)).toBe(2400)
    expect(blob.readUInt32BE(20)).toBe(1254)
    expect(readFileSync(svgPath, 'utf8')).toContain('viewBox="0 0 1200 627"')
  })

  it('keeps every element inside the 540px center column so the square crop survives', () => {
    const body = readFileSync(svgPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    for (const m of body.matchAll(/<rect[^>]*?x="([\d.]+)"[^>]*?width="([\d.]+)"/g)) {
      const x = Number(m[1])
      const w = Number(m[2])
      if (w >= 1200) continue
      expect(x).toBeGreaterThanOrEqual(330)
      expect(x + w).toBeLessThanOrEqual(870)
    }
    for (const m of body.matchAll(/<line[^>]*?x1="([\d.]+)"[^>]*?x2="([\d.]+)"/g)) {
      for (const v of [Number(m[1]), Number(m[2])]) {
        expect(v).toBeGreaterThanOrEqual(330)
        expect(v).toBeLessThanOrEqual(870)
      }
    }
  })

  it('fetches nothing', () => {
    const svg = readFileSync(svgPath, 'utf8')
    for (const banned of ['<image', 'xlink:href', '@import', 'url(http', '.woff', '<use']) expect(svg).not.toContain(banned)
  })
})

/**
 * The front of the page is layered: the lede hooks, the TL;DR answers, the
 * Summary argues, the parts show. Each layer has a length and a shape, and
 * the format is held here rather than remembered.
 */
describe('front matter', () => {
  const html = () => readFileSync(join(DOCS, 'index.html'), 'utf8')
  const text = (fragment: string) => fragment.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim()
  const sentences = (s: string) => s.split(/(?<=[.!?])\s+(?=[A-Z"])/).filter(Boolean)
  const section = (id: string) => {
    const m = html().match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))
    expect(m, `section #${id}`).not.toBeNull()
    return m![0]
  }

  it('keeps the lede to the hook: at most three sentences', () => {
    const lede = html().match(/<p class="lede">([\s\S]*?)<\/p>/)
    expect(lede).not.toBeNull()
    expect(sentences(text(lede![1]!)).length).toBeLessThanOrEqual(3)
  })

  it('has a TL;DR that spells out the acronym, stands alone, and fits in thirty seconds', () => {
    const brief = section('tldr')
    expect(brief).toContain('<p class="section-kicker">Thirty seconds</p>')
    expect(brief).toContain('<h2>TL;DR</h2>')
    expect(brief).toMatch(/Too long; didn't read/)
    const body = brief.match(/<p class="brief-body">([\s\S]*?)<\/p>/)
    expect(body).not.toBeNull()
    const plain = text(body![1]!)
    expect(sentences(plain).length).toBeLessThanOrEqual(5)
    expect(plain.split(' ').length).toBeLessThanOrEqual(100)
    expect(body![1]).not.toContain('<a ')
    expect((plain.match(/\d+/g) ?? []).length).toBeLessThanOrEqual(1)
  })

  it('has a Summary with the six leads in scientific-method order', () => {
    const summary = section('summary')
    expect(summary).toContain('<p class="section-kicker">Three minutes</p>')
    const leads = [...summary.matchAll(/<strong>([^<]*)<\/strong>/g)].map((m) => m[1]!.trim())
    expect(leads).toEqual(['The problem.', 'The thesis.', 'The method.', 'The results.', 'What it means.', 'Cautions, and how to check.'])
  })

  it('lists the TL;DR and the Summary in the contents rail as unnumbered front matter', () => {
    const page = html()
    expect(page).toContain('<li><a href="#tldr">TL;DR</a></li>')
    expect(page).toContain('<li><a href="#summary">Summary</a></li>')
  })
})
