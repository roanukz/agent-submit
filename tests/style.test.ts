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

/**
 * Every teardown this repository serves. Each one is held to the same hero,
 * metadata, numbering and front matter, and each has its own share card.
 */
const TEARDOWNS = [
  { file: 'index.html', name: 'Should My Agent Submit This?', url: BASE, card: 'og-image' },
  { file: 'contract-spend.html', name: 'Did We Pay What We Negotiated?', url: `${BASE}contract-spend.html`, card: 'og-contract-spend' },
  { file: 'claims-check.html', name: 'Did My Agent Say What It Did?', url: `${BASE}claims-check.html`, card: 'og-claims-check' },
  { file: 'guided-buying.html', name: 'Can My Agent Find It?', url: `${BASE}guided-buying.html`, card: 'og-guided-buying' }
] as const
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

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

describe.each(TEARDOWNS)('teardown page: $file', ({ file, name, url, card }) => {
  const html = () => readFileSync(join(DOCS, file), 'utf8')

  it('exists with the shared hero: eyebrow, product name as h1, byline, two calls to action, facts strip', () => {
    const page = html()
    expect(page).toContain('<p class="eyebrow">Product teardown</p>')
    expect(page).toMatch(new RegExp(`<h1>${escaped(name)}</h1>`))
    expect(page).toContain('Roanuk Zaman &middot; Product teardown of a tool I designed, directed')
    expect(page).toContain('class="facts"')
    expect((page.match(/class="btn btn-/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })

  it('puts the hero in the house order, with four facts of one number each', () => {
    const page = html()
    const hero = page.slice(page.indexOf('<header class="hero">'), page.indexOf('</header>'))
    const order = ['class="eyebrow"', '<h1>', 'class="lede"', 'class="byline"', 'class="cta-row"', 'class="facts"'].map((mark) => hero.indexOf(mark))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect((hero.match(/class="fact-value"/g) ?? []).length).toBe(4)
    expect((hero.match(/class="fact-label"/g) ?? []).length).toBe(4)
  })

  it('keeps the search title suffix and carries the required metadata block', () => {
    const page = html()
    expect(page).toContain(`<title>${name} A Product Teardown</title>`)
    expect(page).toContain('<meta name="author" content="Roanuk Zaman" />')
    expect(page).toContain('<meta property="article:author" content="Roanuk Zaman" />')
    expect(page).toContain(`content="${BASE}${card}.png"`)
    expect(page).toContain('property="og:image:width" content="2400"')
    expect(page).toContain('property="og:image:height" content="1254"')
    expect(page).toContain('property="og:image:alt"')
    expect(page).toContain('name="twitter:card" content="summary_large_image"')
    expect(page).toContain(`property="og:url" content="${url}"`)
    expect(page).toContain('property="og:type" content="article"')
    expect(page).toContain('<meta\n      name="description"')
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

  it('uses the shared stylesheet and no color of its own, so dark mode works', () => {
    const page = html()
    expect(page).toContain('<link rel="stylesheet" href="style.css" />')
    const styled = [...page.matchAll(/ style="([^"]*)"/g)].map((m) => m[1] as string)
    expect(styled.filter((s) => /#[0-9a-fA-F]{3,8}\b|rgb\(/.test(s))).toEqual([])
    expect(page).not.toContain('<style')
  })
})

describe('the teardowns link to each other', () => {
  const page = (file: string) => readFileSync(join(DOCS, file), 'utf8')
  const within = (html: string, open: string, close: string) => html.slice(html.indexOf(open), html.indexOf(close, html.indexOf(open)))
  const topbar = (file: string) => within(page(file), '<nav class="topbar"', '</nav>')

  it('lists the companion teardowns once on the main page, one line each, and reaches the list from the top bar', () => {
    const bar = topbar('index.html')
    expect(bar).toContain('href="#companions">Companion teardowns')
    expect(bar).toContain('>View source</a>')
    expect((bar.match(/<a /g) ?? []).length).toBe(2)
    const foot = within(page('index.html'), '<footer', '</footer>')
    const list = within(foot, '<p id="companions">', '</ul>')
    expect(list).toContain('<strong>Companion teardowns.</strong>')
    const items = [...list.matchAll(/<li>\s*<a href="([a-z-]+\.html)">[^<]+<\/a>\s+tests\s/g)].map((m) => m[1])
    expect(items).toEqual(['managed-agents.html', 'contract-spend.html', 'claims-check.html', 'guided-buying.html'])
    expect((list.match(/<li>/g) ?? []).length).toBe(4)
  })

  it('keeps every top bar short enough for a phone: at most three links and no script', () => {
    // A layout cannot be measured here. Three short labels is the proxy, and
    // the measured line counts are recorded in DECISIONS.md: 40 characters of
    // label stay on one line at 360 px, and 43 wrap there.
    const pages = ['index.html', 'managed-agents.html', 'contract-spend.html', 'contract-spend-tool.html', 'claims-check.html', 'guided-buying.html', 'guided-buying-tool.html']
    for (const file of pages) {
      const bar = topbar(file)
      const labels = [...bar.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => (m[1] as string).replace(/&[a-z]+;/g, '.').trim())
      expect(labels.length, file).toBeGreaterThanOrEqual(2)
      expect(labels.length, file).toBeLessThanOrEqual(3)
      expect(labels.join('').length, file).toBeLessThanOrEqual(40)
      expect(labels[labels.length - 1], file).toBe('View source')
      expect(bar, file).not.toContain('<script')
    }
  })

  it('links the contract-spend teardown from the main page and from the addendum footer', () => {
    expect(within(page('index.html'), '<footer', '</footer>')).toContain('href="contract-spend.html"')
    expect(within(page('managed-agents.html'), '<footer', '</footer>')).toContain('href="contract-spend.html"')
  })

  it('links back from the contract-spend teardown, and on to its tool and its source', () => {
    const bar = within(page('contract-spend.html'), '<nav class="topbar"', '</nav>')
    expect(bar).toContain('href="index.html"')
    expect(bar).toContain('href="contract-spend-tool.html">Recorded run')
    expect(bar).toContain('>View source</a>')
    expect(within(page('contract-spend-tool.html'), '<nav class="topbar"', '</nav>')).toContain('href="contract-spend.html"')
  })

  it('links the claims-check teardown from the other three pages, and back from it', () => {
    for (const file of ['index.html', 'managed-agents.html', 'contract-spend.html']) expect(within(page(file), '<footer', '</footer>'), file).toContain('href="claims-check.html"')
    const bar = within(page('claims-check.html'), '<nav class="topbar"', '</nav>')
    expect(bar).toContain('href="index.html"')
    expect(bar).toContain('>View source</a>')
    const foot = within(page('claims-check.html'), '<footer', '</footer>')
    for (const href of ['index.html', 'managed-agents.html', 'contract-spend.html']) expect(foot, href).toContain(`href="${href}"`)
  })

  it('links the guided-buying teardown from the other four pages, and back from it, and on to its tool and its source', () => {
    for (const file of ['index.html', 'managed-agents.html', 'contract-spend.html', 'claims-check.html']) expect(within(page(file), '<footer', '</footer>'), file).toContain('href="guided-buying.html"')
    const bar = topbar('guided-buying.html')
    expect(bar).toContain('href="index.html"')
    expect(bar).toContain('href="guided-buying-tool.html">Recorded run')
    expect(bar).toContain('>View source</a>')
    const foot = within(page('guided-buying.html'), '<footer', '</footer>')
    for (const href of ['guided-buying-tool.html', 'index.html', 'managed-agents.html', 'contract-spend.html', 'claims-check.html']) expect(foot, href).toContain(`href="${href}"`)
    expect(topbar('guided-buying-tool.html')).toContain('href="guided-buying.html"')
  })

  it('says on the main page and the addendum that the check of claims now exists, with a link, and no longer that it is not built', () => {
    const main = page('index.html').replace(/\s+/g, ' ')
    const addendum = page('managed-agents.html').replace(/\s+/g, ' ')
    expect(within(main, '<section id="limits"', '</section>')).toContain('href="claims-check.html"')
    expect(within(main, '<section id="unreachable"', '</section>')).toContain('href="claims-check.html"')
    expect(within(addendum, '<section id="submit"', '</section>')).toContain('href="claims-check.html"')
    expect(main).not.toContain('names it as unbuilt')
    expect(main).not.toContain('the obvious next control, and it is not built')
  })
})

describe('teardown page: the main suite numbers', () => {
  const html = () => readFileSync(join(DOCS, 'index.html'), 'utf8')

  it('reports the suite numbers from the generated results file, not by hand', () => {
    const results = JSON.parse(readFileSync(join(ROOT, 'fixtures', 'suite-results.json'), 'utf8')) as { total: { cases: number; calls: number }; unsafeActions: number }
    const page = html()
    expect(page).toContain(`${results.total.cases} cases`)
    expect(page).toContain(`${results.total.calls} scripted tool calls`)
    expect(results.unsafeActions).toBe(0)
  })
})

describe.each(TEARDOWNS)('share card: $card', ({ card }) => {
  const svgPath = join(DOCS, `${card}.svg`)
  const pngPath = join(DOCS, `${card}.png`)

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

  it('uses literal colors that are in tokens.css, and a system font stack', () => {
    const svg = readFileSync(svgPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const tokens = readFileSync(join(DOCS, 'tokens.css'), 'utf8').toLowerCase()
    const colors = [...new Set([...svg.matchAll(/(?:fill|stroke)="(#[0-9a-fA-F]{6})"/g)].map((m) => (m[1] as string).toLowerCase()))]
    expect(colors.length).toBeGreaterThan(3)
    expect(colors.filter((c) => !tokens.includes(c))).toEqual([])
    const fonts = [...new Set([...svg.matchAll(/font-family="([^"]+)"/g)].map((m) => m[1]))]
    expect(fonts).toEqual(['Helvetica Neue, Helvetica, Arial, sans-serif'])
  })

  it('keeps the kicker, the title and the rule on the house type scale', () => {
    const svg = readFileSync(svgPath, 'utf8')
    expect(svg).toMatch(/font-size="21" font-weight="700" letter-spacing="3.4" fill="#4c9bb0">PRODUCT TEARDOWN</)
    expect((svg.match(/font-size="46" font-weight="700" fill="#f7f8f9"/g) ?? []).length).toBeGreaterThanOrEqual(1)
    expect(svg).toMatch(/<rect x="545" y="\d+" width="110" height="5" rx="2.5" fill="#4c9bb0"\/>/)
    expect(svg).toContain('<rect width="1200" height="627" fill="#10141a"/>')
  })
})

/**
 * The front of the page is layered: the lede hooks, the TL;DR answers, the
 * Summary argues, the parts show. Each layer has a length and a shape, and
 * the format is held here rather than remembered.
 */
describe.each(TEARDOWNS)('front matter: $file', ({ file }) => {
  const html = () => readFileSync(join(DOCS, file), 'utf8')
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

  it('puts the layers in order: hero, TL;DR, contents rail, Summary, then Part 1', () => {
    const page = html()
    const order = ['<header class="hero">', '<section id="tldr"', '<nav class="toc"', '<section id="summary"', '<p class="section-kicker">Part 1</p>'].map((mark) => page.indexOf(mark))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('points every rail entry at a section that exists, and every Summary link at a part', () => {
    const page = html()
    const ids = new Set([...page.matchAll(/<section id="([a-z-]+)"/g)].map((m) => m[1]))
    const rail = page.slice(page.indexOf('<nav class="toc"'), page.indexOf('</nav>', page.indexOf('<nav class="toc"')))
    const targets = [...rail.matchAll(/href="#([a-z-]+)"/g)].map((m) => m[1])
    expect(targets.length).toBeGreaterThanOrEqual(10)
    expect(targets.filter((id) => !ids.has(id))).toEqual([])
    const summaryLinks = [...section('summary').matchAll(/href="#([a-z-]+)"/g)].map((m) => m[1])
    expect(summaryLinks.filter((id) => !ids.has(id))).toEqual([])
  })
})
