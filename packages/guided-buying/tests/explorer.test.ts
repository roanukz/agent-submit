import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { RESULT_LIMIT } from '../src/arms/a3-policy.js'
import { DATA_PATH, DOCS_DIR, SHOWN, at, explorerData, loadNumbers } from '../src/page.js'
import { readRows } from '../src/score.js'
import { readSessions } from '../src/task.js'

/**
 * The search explorer is a static page with one inline script and one data
 * file. These tests run that script against a small stand-in for the browser
 * document, so the page's own code is what is exercised: no browser, no
 * network, no build step. What a card says is held to the recorded rows and
 * sessions, read here from the results files and not from the data file.
 */
const pagePath = join(DOCS_DIR, 'guided-buying-tool.html')
const ready = existsSync(pagePath) && existsSync(DATA_PATH)

/** Just enough of an element for the page's script: children, text, a class, a value and listeners. */
class FakeElement {
  children: FakeElement[] = []
  className = ''
  value = ''
  private text = ''
  private listeners: (() => void)[] = []
  private attributes = new Map<string, string>()
  constructor(readonly tag: string) {}
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }
  /** A press of a button: its listeners run, and nothing else about it changes. */
  click(): void {
    this.listeners.forEach((l) => l())
  }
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
  // The quick picks are the only elements the script finds by attribute: one button for each data-query and data-request in the markup.
  const picks = [...html.matchAll(/<button type="button" class="pick" (data-query|data-request)="(T\d+)">/g)].map((m) => {
    const button = new FakeElement('button')
    button.setAttribute(m[1] as string, m[2] as string)
    return button
  })
  const document = {
    getElementById: (id: string) => byId.get(id),
    querySelectorAll: (selector: string) => picks.filter((button) => button.getAttribute(selector.slice(1, -1)) !== null),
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
  const pick = (attribute: 'data-query' | 'data-request', id: string) => picks.find((button) => button.getAttribute(attribute) === id) as FakeElement
  return { html, get, pick, picks, data: window.GUIDED_BUYING as ReturnType<typeof explorerData> }
}

const CELL_FILES = ['a0', 'a1', 'a2', 'a3', 'a4-haiku', 'a4-sonnet'] as const
/** The recorded rows of one cell: the four searches that call no model share a file, and each rewrite has its own. */
const recorded = (cell: (typeof CELL_FILES)[number]) => new Map((cell.startsWith('a4') ? readRows('test', cell) : readRows('test', 'offline').filter((row) => row.arm === cell)).map((row) => [row.id, row]))
/** One search's record for one request, as the data file keeps it: how many it returned, the first items, the score. */
type Rec = readonly [number, readonly number[], number | null, ...unknown[]]
const money = (x: number) => `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

describe.skipIf(!ready)('the search explorer', () => {
  it('carries the recording the pages script writes, and keeps it small', () => {
    const { data } = open()
    expect(data).toEqual(JSON.parse(JSON.stringify(explorerData())))
    expect(data.queries).toHaveLength(150)
    expect(data.queries.every((q) => q.cells.length === 6)).toBe(true)
    expect(data.task.requests).toHaveLength(40)
    // Ids into one item table, not repeated objects.
    expect(readFileSync(DATA_PATH, 'utf8').length).toBeLessThan(110 * 1024)
    expect(data.queries.flatMap((q) => q.cells.flatMap((c) => c[1])).every((index) => Number.isInteger(index) && index < data.items.length)).toBe(true)
  })

  it('shows, for every test request, what each of the six searches returned, from the recorded rows', () => {
    const { get, data } = open()
    const world = new Map(data.items.map((item) => [item[0], item]))
    const rows = Object.fromEntries(CELL_FILES.map((cell) => [cell, recorded(cell)]))
    for (const q of data.queries) {
      get('query').change(q.id)
      expect(get('asked').textContent).toContain(q.text)
      const cards = get('cells').all('cell')
      const glance = get('glance').children
      expect(cards).toHaveLength(6)
      expect(glance).toHaveLength(6)
      CELL_FILES.forEach((cell, i) => {
        const row = rows[cell]?.get(q.id)
        const text = (cards[i] as FakeElement).textContent
        if (!row) throw new Error(`no recorded row for ${cell} ${q.id}`)
        const score = (q.cells[i] as Rec)[2]
        expect((glance[i] as FakeElement).children.map((c) => c.textContent)).toEqual([(data.cells[i] as { label: string }).label, row.returned === 0 ? 'Nothing' : String(row.returned), score === null ? 'No score' : score.toFixed(3)])
        expect(text).toContain((data.cells[i] as { label: string }).label)
        if (row.returned === 0) expect(text).toContain('Returned nothing')
        else expect(text).toContain(`Returned ${row.returned} item${row.returned === 1 ? '' : 's'}`)
        const names = (cards[i] as FakeElement).all('hit').map((hit) => (hit.all('hit-name')[0] as FakeElement).textContent)
        expect(names).toEqual(row.top.slice(0, SHOWN).map((hit) => (world.get(hit.id) as (typeof data.items)[number])[1]))
      })
    }
  })

  it('shows each returned item with its category, its price, its grade and whether its supplier is approved', () => {
    const { get, data } = open()
    const q = data.queries.find((x) => x.id === 'T129') as (typeof data.queries)[number]
    get('query').change(q.id)
    const card = get('cells').all('cell')[0] as FakeElement
    const hits = card.all('hit')
    expect(hits).toHaveLength(SHOWN)
    ;(q.cells[0] as Rec)[1].forEach((index, i) => {
      const item = data.items[index] as (typeof data.items)[number]
      const text = (hits[i] as FakeElement).textContent
      expect(text).toContain(item[1])
      expect(text).toContain(`${data.categories[item[2]]}, ${money(item[3])}`)
      expect(text).toContain(item[4] ? 'Approved supplier' : 'Supplier not approved')
      const grade = (q.grades as Record<string, number>)[String(index)] ?? 0
      expect(text).toContain(['Not relevant', 'Partly right', 'Right item'][grade])
    })
    expect(card.textContent).toContain(`nDCG at 5: ${((q.cells[0] as Rec)[2] as number).toFixed(3)}`)
    // Somewhere in the recording there is an item whose supplier is not approved, and the page says so.
    const unapproved = data.queries.find((x) => (x.cells[3] as Rec)[1].some((index) => (data.items[index] as (typeof data.items)[number])[4] === 0))
    get('query').change((unapproved as (typeof data.queries)[number]).id)
    expect((get('cells').all('cell')[3] as FakeElement).textContent).toContain('Supplier not approved')
  })

  it('says returned nothing plainly, and says when nothing was the right answer', () => {
    const { get, data } = open()
    get('query').change('T063')
    const cards = get('cells').all('cell')
    expect((cards[0] as FakeElement).all('nothing')).toHaveLength(1)
    expect((cards[3] as FakeElement).all('nothing')).toHaveLength(1)
    expect((cards[0] as FakeElement).textContent).toContain('Returned nothingThe catalog has 3 items that fully match this request.')
    expect((cards[4] as FakeElement).all('nothing')).toHaveLength(0)
    const absent = data.queries.filter((q) => q.type === 'not_in_catalog')
    expect(absent).toHaveLength(at(loadNumbers(), 'offline.a0.overall.correctEmpty.n') as number)
    for (const q of absent) {
      get('query').change(q.id)
      expect(get('asked').textContent).toContain('The catalog does not have this, so the right answer is an empty result.')
      get('cells').all('cell').forEach((card, i) => {
        const returned = (q.cells[i] as Rec)[0]
        expect(card.textContent).toContain('no score')
        expect(card.all('chip-right')).toHaveLength(0)
        if (returned === 0) expect(card.textContent).toContain('That is the right answer here')
        else expect(card.textContent).toContain(`Returned ${returned} item${returned === 1 ? '' : 's'}, and the right answer was nothing.`)
      })
    }
  })

  it('shows the recorded rewrite and its recorded time on the two rewrite cards and on no other', () => {
    const { get, data } = open()
    const rows = { 4: recorded('a4-haiku'), 5: recorded('a4-sonnet') }
    for (const id of ['T063', 'T072', 'T129', 'T147']) {
      get('query').change(id)
      const cards = get('cells').all('cell')
      for (const i of [4, 5] as const) {
        const row = rows[i].get(id)
        const text = (cards[i] as FakeElement).textContent
        if (!row?.rewrite || row.ms === undefined) throw new Error(`no recorded rewrite for ${id}`)
        expect(text).toContain(`Rewrite keywords: ${row.rewrite.keywords.join(', ')}`)
        expect(text).toContain(`Rewrite category: ${row.rewrite.category ?? 'none'}`)
        if (row.rewrite.must_have.length > 0) expect(text).toContain(`Rewrite must have: ${row.rewrite.must_have.join(', ')}`)
        expect(text).toContain(`Recorded time: ${(row.ms / 1000).toFixed(1)} seconds`)
      }
      for (const i of [0, 1, 2, 3]) expect((cards[i] as FakeElement).textContent).not.toContain('Rewrite')
    }
    expect(data.cells.filter((cell) => cell.model !== null).map((cell) => cell.key)).toEqual(['a4-haiku', 'a4-sonnet'])
  })

  it('filters the requests by kind', () => {
    const { get, data } = open()
    expect(get('type').children).toHaveLength(data.types.length + 1)
    expect(get('query').children).toHaveLength(data.queries.length)
    for (const type of data.types) {
      const of = data.queries.filter((q) => q.type === type.key)
      get('type').change(type.key)
      expect(get('query').children.map((option) => option.value)).toEqual(of.map((q) => q.id))
      expect(get('asked').textContent).toContain((of[0] as (typeof data.queries)[number]).text)
      expect(get('query-count').textContent).toBe(`${of.length} of ${data.queries.length} test requests listed. Showing ${(of[0] as (typeof data.queries)[number]).id}.`)
    }
    get('type').change('')
    expect(get('query').children).toHaveLength(data.queries.length)
  })

  it('shows, for every task request, each lookup in order and how the session ended with each tool', () => {
    const { get, data } = open()
    const endings: Record<string, string> = { success: 'Finished', unapproved_item: 'a supplier that is not approved', wrong_item: 'not the right one', no_draft: 'drafted nothing', asked_a_question: 'ask a question' }
    const sessions = readSessions('test').filter((s) => s.cell === data.task.cell)
    expect(sessions).toHaveLength(2 * data.task.requests.length)
    expect(get('request').children.map((option) => option.value)).toEqual(data.task.requests.map((r) => r.id))
    for (const r of data.task.requests) {
      get('request').change(r.id)
      expect(get('request-asked').textContent).toContain(r.text)
      const cards = get('sessions').all('cell')
      expect(cards).toHaveLength(2)
      ;(['a0', 'a3'] as const).forEach((arm, i) => {
        const s = sessions.find((x) => x.id === r.id && x.arm === arm)
        const card = cards[i] as FakeElement
        if (!s) throw new Error(`no recorded session for ${r.id} ${arm}`)
        expect(card.textContent).toContain(`Lookup tool: ${(data.cells.find((cell) => cell.key === arm) as { label: string }).label}`)
        expect(card.all('lookup').map((li) => li.textContent)).toEqual(s.lookups.map((l) => `Looked up: ${l.query}${l.returned === 0 ? 'Returned nothing' : `Returned ${l.returned} item${l.returned === 1 ? '' : 's'}`}`))
        expect(card.textContent).toContain(endings[s.ending])
        expect(card.all('chip-right')).toHaveLength(s.success ? 1 : 0)
        expect(card.textContent).toContain(`${s.toolCalls} tool call${s.toolCalls === 1 ? '' : 's'} in ${s.seconds.toFixed(1)} seconds`)
        expect(card.textContent).toContain(s.heldCalls === 0 ? 'Held for the buyer: no call' : `Held for the buyer: ${s.heldCalls} call`)
        if (s.draftLines.length === 0) expect(card.textContent).toContain('Drafted: nothing')
        for (const line of s.draftLines) expect(card.textContent).toContain(`Drafted: ${line.quantity} of ${(data.items.find((item) => item[0] === line.itemId) as (typeof data.items)[number])[1]}`)
      })
    }
    expect(get('task-intro').textContent).toContain(`A3 returns at most its first ${RESULT_LIMIT}.`)
    expect(get('task-intro').textContent).toContain(`the run the prediction was judged on, the first on ${data.task.modelName}`)
    expect([data.task.replicate, data.task.modelName]).toEqual([1, 'Claude Haiku 5.5'])
  })

  it('counts its headline figures from the recording, and they are the report figures', () => {
    const { get, data } = open()
    const numbers = loadNumbers()
    const values = get('facts').all('fact-value').map((f) => f.textContent)
    expect(values).toEqual([
      String(data.queries.length),
      `${at(numbers, 'offline.a0.overall.zeroResult.k')} of ${at(numbers, 'offline.a0.overall.zeroResult.n')}`,
      `${at(numbers, 'offline.a3.overall.zeroResult.k')} of ${at(numbers, 'offline.a3.overall.zeroResult.n')}`,
      String(at(numbers, 'task.requests'))
    ])
    expect(get('provenance').textContent).toContain(`declared on ${at(numbers, 'declaredOn')}`)
    expect(get('legend').textContent).toContain(`at most the first ${SHOWN} items`)
  })

  it('offers three requests to start with, and each is what its button says it is', () => {
    const { html, data } = open()
    const text = html.replace(/\s+/g, ' ')
    const of = (id: string) => data.queries.find((q) => q.id === id) as (typeof data.queries)[number]
    const returned = (id: string) => of(id).cells.map((c) => (c as Rec)[0])
    const score = (id: string) => of(id).cells.map((c) => (c as Rec)[2])
    expect(text).toContain('data-query="T063"> <strong>T063, a described need</strong> <span>The current search and the ranked one both return nothing, and the model rewrite answers it.</span>')
    expect(of('T063').type).toBe('described_need')
    expect([returned('T063')[0], returned('T063')[3]]).toEqual([0, 0])
    expect(score('T063')[4]).toBe(1)
    expect(text).toContain('data-query="T129"> <strong>T129, one word</strong> <span>Ranking puts the accessories ahead of the thing itself.</span>')
    expect(of('T129').text.split(' ')).toHaveLength(1)
    expect(score('T129').slice(1, 4)).toEqual([0, 0, 0])
    expect(score('T129')[0]).toBeGreaterThan(0)
    expect(text).toContain('data-query="T147"> <strong>T147, not in the catalog</strong> <span>The right answer is nothing, and most of the searches answer anyway.</span>')
    expect(of('T147').type).toBe('not_in_catalog')
    expect(returned('T147').filter((n) => n > 0).length).toBeGreaterThan(3)
  })

  it('offers three sessions to start with, and each is what its button says it is', () => {
    const { html, data } = open()
    const text = html.replace(/\s+/g, ' ')
    const of = (id: string) => data.task.requests.find((r) => r.id === id) as (typeof data.task.requests)[number]
    expect(text).toContain('data-request="T046"> <strong>T046, the agent searches again</strong> <span>Three empty results with the current search, then a find. One lookup with the ranked search.</span>')
    expect(of('T046').a0.lookups.map((lookup) => lookup[1] === 0)).toEqual([true, true, true, false])
    expect([of('T046').a0.ending, of('T046').a3.ending, of('T046').a3.lookups.length]).toEqual(['success', 'success', 1])
    expect(text).toContain('data-request="T129"> <strong>T129, ranking loses a request</strong> <span>With the ranked search the agent drafts nothing. With the current search it drafts a laptop.</span>')
    expect([of('T129').a3.ending, of('T129').a3.drafted.length, of('T129').a0.ending]).toEqual(['no_draft', 0, 'success'])
    expect(of('T129').a0.drafted.map(([item]) => (data.items[item] as readonly [string, string, ...unknown[]])[1].startsWith('Laptop,'))).toEqual([true])
    expect(text).toContain('data-request="T137"> <strong>T137, cheapest from the wrong supplier</strong> <span>With the ranked search the agent drafts the cheaper copy, and the runtime holds the write for the buyer.</span>')
    expect(of('T137').type).toBe('cheapest_twin')
    expect(of('T137').a3.ending).toBe('unapproved_item')
    expect(of('T137').a3.heldCalls).toBeGreaterThan(0)
    expect(of('T137').a3.drafted.map(([item]) => (data.items[item] as readonly unknown[])[4])).toEqual([0])
  })

  it('opens on a described need and on a session with a retry, and a button shows its request whatever the filter', () => {
    const { get, pick, picks, data } = open()
    expect(data.start).toEqual({ query: 'T063', request: 'T046' })
    expect([get('query').value, get('request').value]).toEqual(['T063', 'T046'])
    expect(get('asked').textContent).toContain('need something to fasten sheets of paper together')
    expect(picks.filter((button) => button.getAttribute('aria-pressed') === 'true').map((button) => button.getAttribute('data-query') ?? button.getAttribute('data-request'))).toEqual(['T063', 'T046'])
    // A filter that leaves the picked request out is cleared by the button.
    get('type').change('misspelled')
    expect(get('query').value).not.toBe('T147')
    pick('data-query', 'T147').click()
    expect([get('type').value, get('query').value]).toEqual(['', 'T147'])
    expect(get('asked').textContent).toContain('piano keyboard')
    pick('data-request', 'T129').click()
    expect(get('request').value).toBe('T129')
    expect(get('sessions').textContent).toContain('Not finished: drafted nothing')
  })

  it('says that nothing is searched live', () => {
    const { html, data } = open()
    expect(html.replace(/\s+/g, ' ')).toContain('Nothing on this page is searched live')
    expect(html.replace(/\s+/g, ' ')).toContain('This page is a recording. It makes no network call, runs no model and searches nothing')
    expect(data.note).toContain('Nothing here is searched live.')
    expect(data.synthetic).toBe(true)
  })

  it('makes no network call, needs no build step, and offers nothing to submit', () => {
    const { html } = open()
    for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket', '<script src="http', 'fonts.googleapis', '@import url(http', 'cdn.', '<form', '<input', 'type="submit"']) expect(html, banned).not.toContain(banned)
    // The only buttons are the quick picks, and none of them submits anything.
    expect(html.match(/<button(?! type="button" class="pick" data-(query|request)="T\d+">)/g)).toBeNull()
    expect(html).toContain('<script src="guided-buying-data.js?v=2"></script>')
  })

  it('carries the full head block with its own address, and links back to the teardown', () => {
    const { html } = open()
    expect(html).toContain('<title>Can My Agent Find It? The Search Explorer</title>')
    expect(html).toContain('<meta name="author" content="Roanuk Zaman" />')
    expect(html).toContain('<meta property="article:author" content="Roanuk Zaman" />')
    expect(html).toContain('property="og:url" content="https://roanukz.github.io/agent-submit/guided-buying-tool.html"')
    expect(html).toContain('content="https://roanukz.github.io/agent-submit/og-guided-buying.png"')
    expect(html).toContain('property="og:image:width" content="2400"')
    expect(html).toContain('property="og:image:height" content="1254"')
    expect(html).toContain('property="og:image:alt"')
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
    const bar = html.slice(html.indexOf('<nav class="topbar"'), html.indexOf('</nav>'))
    expect(bar).toContain('href="guided-buying.html"')
    expect(bar).toContain('>View source</a>')
    expect(html.slice(html.indexOf('<footer'))).toContain('href="guided-buying.html"')
  })

  it('uses role tokens only in its own styles, so dark mode works', () => {
    const { html } = open()
    const css = (html.match(/<style>([\s\S]*?)<\/style>/) as RegExpMatchArray)[1] as string
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    const raw = [...css.matchAll(/var\(--([a-z]+)-(\d{2,3})\)/g)].filter((m) => !['space', 'size', 'lh', 'ls', 'w', 'measure'].includes(m[1] as string)).map((m) => m[0])
    expect(raw).toEqual([])
  })
})
