import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { DATA_PATH, DOCS_DIR, explorerData } from '../src/pages.js'

/**
 * The findings explorer is a static page with one inline script and one data
 * file. These tests run that script against a small stand-in for the browser
 * document, so the page's own code is what is exercised: no browser, no
 * network, no build step. They skip until the page and its data exist.
 */
const pagePath = join(DOCS_DIR, 'contract-spend-tool.html')
const ready = existsSync(pagePath) && existsSync(DATA_PATH)

/** Just enough of an element for the page's script: children, text, a class, a value and listeners. */
class FakeElement {
  children: FakeElement[] = []
  className = ''
  value = ''
  private text = ''
  private listeners: (() => void)[] = []
  constructor(readonly tag: string) {}
  set textContent(value: string) {
    this.children = []
    this.text = value
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('')
  }
  appendChild(child: FakeElement): FakeElement {
    this.children.push(child)
    return child
  }
  addEventListener(_type: string, listener: () => void): void {
    this.listeners.push(listener)
  }
  change(value: string): void {
    this.value = value
    this.listeners.forEach((l) => l())
  }
  all(className: string): FakeElement[] {
    return [...(this.className.split(' ').includes(className) ? [this] : []), ...this.children.flatMap((c) => c.all(className))]
  }
}

function open() {
  const html = readFileSync(pagePath, 'utf8')
  const ids = [...html.matchAll(/ id="([a-z-]+)"/g)].map((m) => m[1] as string)
  const byId = new Map(ids.map((id) => [id, new FakeElement(id)]))
  const document = {
    getElementById: (id: string) => byId.get(id),
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => {
      const node = new FakeElement('#text')
      node.textContent = text
      return node
    }
  }
  const Option = function (this: FakeElement, label: string, value: string) {
    const option = new FakeElement('option')
    option.textContent = label
    option.value = value
    return option
  }
  const window: Record<string, unknown> = {}
  const context = vm.createContext({ window, document, Option })
  vm.runInContext(readFileSync(DATA_PATH, 'utf8'), context)
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] as string)
  for (const script of scripts) vm.runInContext(script, context)
  const get = (id: string) => byId.get(id) as FakeElement
  return { html, get, data: window.CONTRACT_SPEND as ReturnType<typeof explorerData> }
}

describe.skipIf(!ready)('the findings explorer', () => {
  it('carries the recording the pages script writes from the judged pipeline run', () => {
    const { data } = open()
    expect(data).toEqual(JSON.parse(JSON.stringify(explorerData())))
    expect(data.claims.length).toBeGreaterThan(100)
    expect(data.silent.length).toBeGreaterThan(20)
  })

  it('shows every claim with its invoice line, its arithmetic and its verbatim quote with document and clause', () => {
    const { get, data } = open()
    const cards = get('claims').all('finding')
    expect(cards).toHaveLength(data.claims.length)
    data.claims.forEach((claim, i) => {
      const text = (cards[i] as FakeElement).textContent
      expect(text).toContain(claim.lineId)
      expect(text).toContain(claim.arithmetic)
      if (claim.quote) expect(text).toContain(`${claim.quote}${claim.docId}, clause ${claim.clauseRef}`)
      else expect(text).toContain(`Lines ${claim.twinLineId} and ${claim.lineId}`)
      expect(text).toContain('Claim')
    })
  })

  it('lists the lines where the contract does not say, with the reason and nothing claimed', () => {
    const { get, data } = open()
    const cards = get('silent').all('finding')
    expect(cards).toHaveLength(data.silent.length)
    expect(cards.every((c) => c.textContent.includes('Nothing claimed'))).toBe(true)
    expect(cards.filter((c) => c.textContent.includes('Competing clause')).length).toBe(data.silent.filter((f) => f.status === 'review').length)
    expect(get('silent-count').textContent).toContain('Dollars claimed on them: none.')
  })

  it('filters by supplier, by type and by status', () => {
    const { get, data } = open()
    const supplier = data.claims[0]!.supplierId
    get('supplier').change(supplier)
    expect(get('claims').all('finding')).toHaveLength(data.claims.filter((c) => c.supplierId === supplier).length)
    expect(get('silent').all('finding')).toHaveLength(data.silent.filter((c) => c.supplierId === supplier).length)
    get('supplier').change('')
    get('type').change('duplicate_line')
    expect(get('claims').all('finding')).toHaveLength(data.claims.filter((c) => c.type === 'duplicate_line').length)
    expect(get('silent').all('finding')).toHaveLength(0)
    get('type').change('')
    get('status').change('review')
    expect(get('claims').all('finding')).toHaveLength(0)
    expect(get('silent').all('finding')).toHaveLength(data.silent.filter((c) => c.status === 'review').length)
    get('status').change('flag')
    expect(get('claims').all('finding')).toHaveLength(data.claims.length)
    expect(get('silent').all('finding')).toHaveLength(0)
  })

  it('shows the renegotiation candidates, ranked by spend', () => {
    const { get, data } = open()
    const rows = get('renegotiation').children
    expect(rows).toHaveLength((data.renegotiation as unknown[]).length)
    const spend = (data.renegotiation as { trailingSpend: number }[]).map((r) => r.trailingSpend)
    expect([...spend].sort((a, b) => b - a)).toEqual(spend)
  })

  it('makes no network call, needs no build step, and offers nothing that sends or pays', () => {
    const { html } = open()
    for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket', '<script src="http', 'fonts.googleapis', '@import url(http', 'cdn.', '<form', '<button']) expect(html, banned).not.toContain(banned)
    expect(html).toContain('<script src="contract-spend-data.js"></script>')
  })

  it('carries the full head block with its own address', () => {
    const { html } = open()
    expect(html).toContain('<meta name="author" content="Roanuk Zaman" />')
    expect(html).toContain('<meta property="article:author" content="Roanuk Zaman" />')
    expect(html).toContain('property="og:url" content="https://roanukz.github.io/agent-submit/contract-spend-tool.html"')
    expect(html).toContain('content="https://roanukz.github.io/agent-submit/og-contract-spend.png"')
    expect(html).toContain('property="og:image:width" content="2400"')
    expect(html).toContain('property="og:image:height" content="1254"')
    expect(html).toContain('property="og:image:alt"')
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
  })

  it('uses role tokens only in its own styles, so dark mode works', () => {
    const { html } = open()
    const css = (html.match(/<style>([\s\S]*?)<\/style>/) as RegExpMatchArray)[1] as string
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    const raw = [...css.matchAll(/var\(--([a-z]+)-(\d{2,3})\)/g)].filter((m) => !['space', 'size', 'lh', 'ls', 'w', 'measure'].includes(m[1] as string)).map((m) => m[0])
    expect(raw).toEqual([])
  })
})
