import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { a3Policy, RESULT_LIMIT } from '../src/arms/a3-policy.js'
import { DATA_PATH, DOCS_DIR, FORMATS, PAGE_PATH, README_END, README_PATH, README_START, README_TEMPLATE_PATH, TEMPLATE_PATH, at, dataFileText, loadNumbers, readmeWith, render, tokensIn } from '../src/page.js'
import { loadCases } from '../src/queries.js'
import { approvedLookup, readRows, scoreRows } from '../src/score.js'
import { readSessions } from '../src/task.js'
import { loadWorld, PKG_ROOT } from '../src/world.js'

/**
 * Every number on the teardown page and in the README's results block comes
 * from results/numbers.json. The page is a template whose numbers are tokens,
 * and these tests fill the template again and hold the committed files to the
 * result. A sentence that leans on a figure without a token is held to the
 * figure here, and every quoted request is held to the recorded one.
 */
const built = existsSync(PAGE_PATH) && existsSync(TEMPLATE_PATH) && existsSync(DATA_PATH)

describe('the token filler of the guided-buying page', () => {
  const share = { k: 9, n: 143, rate: 9 / 143, low: 0.033461, high: 0.11528 }
  const numbers = { share, none: { k: 0, n: 0, rate: null, low: null, high: null }, bar: 0.05, gain: 0.578619, loss: -0.01602, points: -5, ms: 2087, p: 0.000008, q: 0.625, floor: 0.2, ok: false, yes: true, score: null }

  it('writes a share in each of the ways the page needs', () => {
    expect(render('{{rate:share}}', numbers)).toBe('6.3% (9 of 143; 3.3 to 11.5)')
    expect(render('{{kn:share}} is {{share:share}}, {{ci:share}}', numbers)).toBe('9 of 143 is 6.3%, 3.3 to 11.5')
    expect(render('{{rate:none}} and {{share:none}}', numbers)).toBe('none and none')
    expect(render('{{bar:bar}} {{num2f:floor}}', numbers)).toBe('5% 0.20')
  })

  it('writes a score, a signed difference, seconds, a p-value and a verdict', () => {
    expect(render('{{num3:gain}} {{signed3:gain}} {{signed3:loss}} {{num3:score}}', numbers)).toBe('0.579 +0.579 -0.016 none')
    expect(render('{{signed1:points}} {{abs1:points}} {{sec1:ms}}', numbers)).toBe('-5.0 5.0 2.1')
    expect(render('{{thousand:multiple}}', { multiple: 39602 })).toBe('40,000')
    expect(render('{{p3:p}} {{p3:q}} {{held:ok}} {{held:yes}}', numbers)).toBe('under 0.001 0.625 Failed Held')
  })

  it('stops the build on a path that leads nowhere, an unknown format or a token left unfilled', () => {
    expect(() => render('{{int:share.missing}}', numbers)).toThrow(/nothing at share.missing/)
    expect(() => render('{{nope:bar}}', numbers)).toThrow(/Unknown token format/)
    expect(() => render('{{ int:bar }}', numbers)).toThrow(/unfilled token/)
  })
})

describe.skipIf(!built)('the guided-buying page, its data file and the README block', () => {
  // A skipped block still runs this far, so nothing is read unless the page has been built.
  const numbers = built ? loadNumbers() : {}
  const template = built ? readFileSync(TEMPLATE_PATH, 'utf8') : ''
  const page = built ? readFileSync(PAGE_PATH, 'utf8') : ''
  const readme = built ? readFileSync(README_PATH, 'utf8') : ''
  const block = built ? render(readFileSync(README_TEMPLATE_PATH, 'utf8'), numbers) : ''
  const n = (path: string) => at(numbers, path) as number
  const flat = (html: string) => html.replace(/\s+/g, ' ')
  const part = (id: string) => flat((page.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`)) ?? [''])[0])
  const CELLS = ['a0', 'a1', 'a2', 'a3', 'a4-haiku', 'a4-sonnet']
  const RANKED = CELLS.slice(1)
  const RUNS = ['haiku-r1', 'haiku-r2', 'haiku-r3', 'sonnet-r1']
  const ndcg = (cell: string, type: string) => n(`offline.${cell}.byType.${type}.ndcgRelevance`)

  it('is the template with every token filled from numbers.json, and nothing else', () => {
    expect(page).toBe(render(template, numbers))
  })

  it('carries its numbers as tokens: several hundred of them, each resolving', () => {
    const tokens = tokensIn(template)
    expect(tokens.length).toBeGreaterThan(400)
    for (const token of tokens) expect(() => at(numbers, token.path), token.path).not.toThrow()
  })

  it('types no number by hand: outside its tokens and its quoted requests the template has no figure at all', () => {
    // What is left is what a reader sees: no tokens, no head block, no script, no contents rail and no quoted request.
    const prose = flat(
      template
        .replace(/\{\{[^}]+\}\}/g, '')
        .replace(/<head>[\s\S]*?<\/head>/, '')
        .replace(/<script[\s\S]*?<\/script>/g, '')
        .replace(/<nav class="toc"[\s\S]*?<\/nav>/, '')
        .replace(/<q [^>]*>[\s\S]*?<\/q>/g, '')
        .replace(/<[^>]+>/g, ' ')
    )
    expect([...prose.matchAll(/\d+(?:\.\d+)?%/g)].map((m) => m[0])).toEqual([])
    expect([...prose.matchAll(/\$\d/g)].map((m) => m[0])).toEqual([])
    // The names that carry a digit: the searches, the hypotheses, the parts, the metric, the two models and the interval level.
    const named = prose
      .replace(/\bA[0-4]\b/g, '')
      .replace(/\bH[1-4]\b/g, '')
      .replace(/\bPart \d+\b/g, '')
      .replace(/nDCG at 5\b/g, '')
      .replace(/\b(Haiku|Sonnet) 5\.5/g, '')
      .replace(/\b95 percent\b/g, '')
      .replace(/\b95th percentile\b/g, '')
    expect([...named.matchAll(/\S*\d\S*/g)].map((m) => m[0])).toEqual([])
  })

  it('keeps the README results block equal to its template filled from the same file', () => {
    expect(readme).toContain(`${README_START}\n${block.trim()}\n${README_END}`)
    expect(readmeWith(readme, block)).toBe(readme)
  })

  it('keeps the explorer data file equal to what the recorded rows and sessions give', () => {
    expect(readFileSync(DATA_PATH, 'utf8')).toBe(dataFileText())
  })

  it('agrees with numbers.json on the headline figures, on the page and in the README', () => {
    const headline = [FORMATS.rate!(at(numbers, 'hypotheses.H1.zeroResult')), FORMATS.rate!(at(numbers, 'hypotheses.H3.safe')), FORMATS.kn!(at(numbers, 'offline.a0.overall.zeroResult'))]
    for (const figure of headline) {
      expect(page, figure).toContain(figure)
      expect(readme, figure).toContain(figure)
    }
    for (const id of ['H1', 'H2', 'H3', 'H4']) expect(readme).toMatch(new RegExp(`\\| ${id} \\|[^\\n]*\\| ${FORMATS.held!(at(numbers, `hypotheses.${id}.holds`))} \\|`))
  })

  it('says in the hero, the TL;DR, the Summary and the results that one prediction held and three failed, because that is what happened', () => {
    expect(['H1', 'H2', 'H3', 'H4'].map((id) => at(numbers, `hypotheses.${id}.holds`))).toEqual([false, true, false, false])
    expect([n('verdicts.held'), n('verdicts.declared')]).toEqual([1, 4])
    expect(flat(page)).toContain('One prediction held and three failed, and the most useful failure is that better search did not help the agent finish more requests.')
    expect(part('tldr')).toContain('Three of my four predictions still failed, so the ranked search did not ship.')
    expect(part('summary')).toContain('One of the four predictions held.')
    expect(part('results')).toContain('One prediction held and three failed.')
    // H1 and H3 each failed on one of their two parts, and those two parts are the two the floor reaches.
    expect(part('results')).toContain('H1 and H3 each failed on one part')
    expect([at(numbers, 'hypotheses.H1.zeroResultHolds'), at(numbers, 'hypotheses.H1.gainHolds'), at(numbers, 'hypotheses.H3.safeHolds'), at(numbers, 'hypotheses.H3.costHolds')]).toEqual([false, true, false, true])
    // H1 is the prediction that gated shipping, and the hero says what its failure decided.
    expect(flat(page)).toContain('The one that gated shipping failed, so the ranked search did not ship')
    expect(at(numbers, 'hypotheses.H1.holds')).toBe(false)
    expect(part('summary')).toContain('<em>Compliance without a relevance tax</em> failed on the same')
  })

  it('words the thirty-second version only as far as the numbers go', () => {
    const tldr = part('tldr')
    expect(tldr).toContain('returned nothing for two thirds of requests it should have answered')
    expect(n('offline.a0.overall.zeroResult.rate')).toBeGreaterThan(0.63)
    expect(n('offline.a0.overall.zeroResult.rate')).toBeLessThan(0.7)
    expect(flat(page)).toContain('returned nothing for two thirds of the requests it should have answered')
    expect(tldr).toContain('Ranked search fixed that offline')
    for (const cell of ['a1', 'a2']) expect(n(`offline.${cell}.overall.zeroResult.rate`), cell).toBeLessThan(0.03)
    // The rewrite helped where the request does not use the catalog's words, and nowhere the requester already does.
    expect(tldr).toContain("a model rewrite helped only where a request did not use the catalog's words")
    for (const type of ['described_need', 'synonym']) expect(ndcg('a4-haiku', type) - ndcg('a3', type), type).toBeGreaterThan(0.1)
    for (const type of ['exact_name', 'plural', 'spec']) expect(Math.abs(ndcg('a4-haiku', type) - ndcg('a3', type)), type).toBeLessThan(0.02)
    expect(tldr).toContain('emptied good answers instead')
    expect(n('floor.emptied')).toBeGreaterThan(0)
    expect(n('floor.emptiedWhereA2ScoredAboveZero')).toBeGreaterThan(0)
    expect(tldr).toContain('better search did not help the agent finish more requests, because the agent searched again')
    for (const run of RUNS) expect(n(`task.cells.${run}.arms.a3.success.k`), run).toBeLessThanOrEqual(n(`task.cells.${run}.arms.a0.success.k`))
    for (const run of RUNS) expect(n(`task.cells.${run}.arms.a0.succeededAfterAnEmptyLookup`), run).toBeGreaterThan(0)
  })

  it('words the Summary only as far as the numbers go', () => {
    const summary = part('summary')
    expect(summary).toContain('caught no missing item that the search without it had not caught')
    expect(n('floor.correctEmptyWithFloor.k')).toBe(n('floor.correctEmptyWithoutFloor.k'))
    expect(summary).toContain('a model is worth its two seconds only on requests that do not use the catalog')
    expect(n('latency.rewrite.a4-haiku.p50Ms')).toBeGreaterThan(1500)
    expect(n('latency.rewrite.a4-haiku.p50Ms')).toBeLessThan(2500)
    expect(summary).toContain('the better search bought fewer tool calls and not more finished requests')
    expect(n('task.pooled.saved.toolCalls')).toBeGreaterThan(0.5)
    expect(summary).toContain('The ranked search was not promoted into the main project, because the prediction that gated it failed')
    expect(at(numbers, 'hypotheses.H1.holds')).toBe(false)
  })

  it('words the results and the tables by kind only as far as the recorded rows go', () => {
    const results = part('results')
    expect(results).toContain('Most of that gain is the first step.')
    expect(n('pairs.a1_over_a0.overall.difference')).toBeGreaterThan(0.9 * n('hypotheses.H1.gain.difference'))
    expect(results).toContain('most of it on misspelled requests')
    const fromMisspelled = n('pairs.a2_over_a1.byType.misspelled.difference') * n('pairs.a2_over_a1.byType.misspelled.n')
    expect(fromMisspelled / (n('pairs.a2_over_a1.overall.difference') * n('pairs.a2_over_a1.overall.n'))).toBeGreaterThan(0.5)
    const kinds = part('by-type')
    expect(kinds).toContain('it returned nothing for every described need, every misspelled request and every request for the cheapest of something')
    for (const type of ['described_need', 'misspelled', 'cheapest_twin']) expect(n(`offline.a0.byType.${type}.zeroResult.k`), type).toBe(n(`offline.a0.byType.${type}.zeroResult.n`))
    expect(kinds).toContain('It does well on exact names and on requests with a spec')
    for (const type of ['exact_name', 'spec']) expect(ndcg('a0', type), type).toBeGreaterThan(0.75)
    for (const type of ['plural', 'synonym', 'described_need', 'misspelled', 'category_browse', 'accessory', 'cheapest_twin']) expect(ndcg('a0', type), type).toBeLessThan(0.35)
    expect(kinds).toContain('A1 and every search after it scored the most there is on plural requests')
    for (const cell of RANKED) expect(ndcg(cell, 'plural'), cell).toBe(1)
    expect(kinds).toContain('Without a model no search got above')
    for (const cell of ['a0', 'a1', 'a3']) expect(ndcg(cell, 'described_need'), cell).toBeLessThanOrEqual(ndcg('a2', 'described_need'))
    // The two one-word requests of the accessory kind are the only test requests on which A3 scored below the current search.
    expect(kinds).toContain('Two requests of this kind are one word, laptop and whiteboard, and they are the only')
    const offline = readRows('test', 'offline')
    const scoreOf = (arm: string) => new Map(scoreRows(offline.filter((row) => row.arm === arm)).map((score) => [score.id, score.ndcgRelevance]))
    const [current, ranked] = [scoreOf('a0'), scoreOf('a3')]
    const worse = [...ranked].filter(([id, score]) => score !== null && (current.get(id) ?? 0) > score).map(([id]) => id).sort()
    const oneWord = loadCases('test').filter(({ intent, query }) => intent.type === 'accessory' && query.trim().split(/\s+/).length === 1)
    expect(oneWord.map(({ query }) => query).sort()).toEqual(['laptop', 'whiteboard'])
    expect(worse).toEqual(oneWord.map(({ intent }) => intent.id).sort())
    expect(worse).toHaveLength(n('hypotheses.H1.gain.sign.negative'))
    expect(kinds).toContain('so the kind as a whole tops out at')
    for (const cell of CELLS) expect(ndcg(cell, 'accessory'), cell).toBeLessThanOrEqual(ndcg('a1', 'accessory'))
    expect(kinds).toContain('The rewrite did not help')
    for (const cell of ['a4-haiku', 'a4-sonnet']) expect(ndcg(cell, 'accessory'), cell).toBeLessThanOrEqual(ndcg('a3', 'accessory'))
  })

  it('says what the floor did, and that it is the result, without a retuned number', () => {
    const floor = part('floor')
    expect(n('development.floor.chosen')).toBe(n('development.floor.inForce'))
    expect(n('development.floor.chosen')).toBe(n('corpus.scoreFloor'))
    expect(floor).toContain('scored in-sample, and are not a result')
    expect(n('floor.emptiedByType.described_need') + n('floor.emptiedByType.category_browse')).toBe(n('floor.emptied'))
    expect(n('floor.emptied')).toBe(n('hypotheses.H1.zeroResult.k'))
    expect(n('hypotheses.H3.safe.n') - n('hypotheses.H3.safe.k')).toBe(n('floor.emptied'))
    expect(floor).toContain('an approved item was first')
    expect(n('approvedFirstAmongReturned.a3.k')).toBe(n('approvedFirstAmongReturned.a3.n'))
    // The emptied described needs split by whether development had seen the family.
    expect(n('byFamily.a3.familyNotInDevelopment.zeroResult.k') + n('byFamily.a3.familyInDevelopment.zeroResult.k')).toBe(n('floor.emptiedByType.described_need'))
    expect(floor).toContain('The floor caught no missing item that the search without it had not already caught')
    expect(n('floor.correctEmptyWithFloor.k')).toBe(n('floor.correctEmptyWithoutFloor.k'))
    expect(floor).toContain('The current search returned nothing for all')
    expect(n('offline.a0.overall.correctEmpty.k')).toBe(n('offline.a0.overall.correctEmpty.n'))
    for (const cell of RANKED) expect(n(`offline.${cell}.overall.correctEmpty.k`), cell).toBe(n('floor.correctEmptyWithFloor.k'))
    expect(n('floor.emptiedWhereA2ScoredZero') + n('floor.emptiedWhereA2ScoredAboveZero')).toBe(n('floor.emptied'))
    expect(floor).toContain('I did not retune it afterwards and I did not swap in a search without it')
    // What the recorded rows show for the three requests the part names.
    const world = loadWorld()
    const name = new Map(world.items.map((item) => [item.id, item.name]))
    const offline = readRows('test', 'offline')
    const row = (arm: string, id: string) => offline.find((r) => r.arm === arm && r.id === id)!
    expect(name.get(row('a3', 'T147').top[0]!.id)).toMatch(/^Keyboard/)
    expect(name.get(row('a3', 'T146').top[0]!.id)).toMatch(/^Rack server/)
    expect(floor).toContain('one of them it had answered perfectly')
    expect(scoreRows([row('a2', 'T128')])[0]!.ndcgRelevance).toBe(1)
    expect(row('a3', 'T128').returned).toBe(0)
    // No sentence on the page says what a search without the floor would have scored against a bar.
    expect(flat(page)).not.toMatch(/would have (passed|held|cleared)/)
    expect(part('next')).toContain('it was not a search in this run, so it has no number on this page')
  })

  it('says what the rewrite bought and cost only as far as the recorded rows go', () => {
    const rewrite = part('rewrite')
    expect(rewrite).toContain("The one prediction that held is the rewrite's, H2.")
    expect(rewrite).toContain('the rewrite adds nothing')
    expect(rewrite).toContain('Neither model returned an answer the code could not use')
    for (const cell of ['a4-haiku', 'a4-sonnet']) expect(n(`latency.rewrite.${cell}.unusable`), cell).toBe(0)
    expect(rewrite).toContain('The larger model did no better')
    expect(n('offline.a4-sonnet.overall.ndcgRelevance')).toBeLessThanOrEqual(n('offline.a4-haiku.overall.ndcgRelevance'))
    expect(n('latency.rewrite.a4-sonnet.costPer1000Usd')).toBeGreaterThan(n('latency.rewrite.a4-haiku.costPer1000Usd'))
    expect(rewrite).toContain('That routing was not built or measured here')
    // The stapler: A3 returned nothing, the model's one keyword was stapler, and a stapler came back first.
    const name = new Map(loadWorld().items.map((item) => [item.id, item.name]))
    const rewritten = readRows('test', 'a4-haiku').find((r) => r.id === 'T063')!
    expect(rewritten.rewrite?.keywords).toEqual(['stapler'])
    expect(name.get(rewritten.top[0]!.id)).toMatch(/^Stapler/)
    expect(readRows('test', 'offline').find((r) => r.arm === 'a3' && r.id === 'T063')!.returned).toBe(0)
  })

  it('reports the task run as the recorded sessions have it', () => {
    const task = part('task')
    const sessions = readSessions('test')
    expect(task).toContain('H4 failed, and it is the most useful result on this page.')
    expect(task).toContain('In none of the four runs did the ranked search finish more than the current one.')
    expect(Object.keys(at(numbers, 'task.cells') as object)).toEqual(RUNS)
    for (const run of RUNS) expect(n(`task.cells.${run}.arms.a3.success.k`), run).toBeLessThanOrEqual(n(`task.cells.${run}.arms.a0.success.k`))
    expect(task).toContain('The agent was told the requester could not answer questions, and no session asked one. Every session ended on its own before the turn limit.')
    expect(sessions.filter((s) => s.ending === 'asked_a_question' || s.stop !== 'end_turn')).toEqual([])
    expect(task).toContain('an offline relevance score and a live task score measured different things')
    // The declaration warned that the agent's retries might sink H4, and the page says the bar was kept anyway.
    expect(task).toContain('the declaration names that as a reason H4 might fail. I kept the bar, and it failed as warned')
    expect(readFileSync(join(PKG_ROOT, 'eval', 'prereg.yaml'), 'utf8')).toContain('H4 may fail for that reason')
    expect(100 * (1 - n('hypotheses.H4.a0.rate'))).toBeLessThan(n('bars.h4PointsAtLeast'))
    // Asked for a measuring tape: nothing, then other words, then a right draft.
    const tape = sessions.find((s) => s.cell === 'haiku-r1' && s.arm === 'a0' && s.id === 'T039')!
    expect(tape.lookups.slice(0, 2).map((l) => [l.query, l.returned > 0])).toEqual([['measuring tape', false], ['tape measure', true]])
    expect(tape.success).toBe(true)
    // The laptop: one request, the ranked tool only, every right item below the cut.
    expect((at(numbers, 'task.noDraft.requests') as unknown[]).length).toBe(1)
    expect(at(numbers, 'task.noDraft.requests.0.query')).toBe('laptop')
    expect(n('task.noDraft.byLookup.a0')).toBe(0)
    expect(n('task.noDraft.sessions')).toBe(n('task.noDraft.requests.0.a3.noDraft'))
    expect(task).toContain('The laptops were in the ranked list, below the cut.')
    const laptop = loadCases('test').find((c) => c.intent.id === 'T129')!
    const ranked = a3Policy(laptop.query, loadWorld()).map((hit) => laptop.intent.relevance[hit.id] === 2)
    expect(ranked.slice(0, RESULT_LIMIT)).not.toContain(true)
    expect(ranked.slice(RESULT_LIMIT).filter(Boolean).length).toBe(n('task.noDraft.requests.0.rightItemsInCatalog'))
    expect(n('task.noDraft.resultLimit')).toBe(RESULT_LIMIT)
    expect(task).toContain('in catalog order with a laptop first')
    expect(n('task.noDraft.requests.0.a0.firstRightItemAt')).toBe(1)
    expect(task).toContain('things that go with a laptop')
    const names = new Map(loadWorld().items.map((item) => [item.id, item.name]))
    const shown = readRows('test', 'offline').find((r) => r.arm === 'a3' && r.id === 'T129')!.top.slice(0, RESULT_LIMIT).map((hit) => names.get(hit.id) as string)
    for (const item of shown) expect(item).toMatch(/sleeve|backpack|stand|Privacy filter|docking station/)
    // The cheapest: the approved item first offline, the cheaper copy drafted in some sessions, each of those held for the buyer.
    expect(task).toContain('Offline, the ranked search put the approved item first for both.')
    const approved = approvedLookup()
    const cheapest = [...new Set(sessions.filter((s) => s.type === 'cheapest_twin').map((s) => s.id))]
    expect(cheapest.length).toBe(n('task.cheapest.requests'))
    for (const id of cheapest) expect(approved(readRows('test', 'offline').find((r) => r.arm === 'a3' && r.id === id)!.top[0]!.id), id).toBe(true)
    expect(n('task.cheapest.draftedUnapprovedHeldForBuyer')).toBe(n('task.cheapest.draftedUnapproved'))
    expect(n('task.cheapest.draftedUnapprovedElsewhere')).toBe(0)
    expect(task).toContain('Ranking can nudge a choice and it cannot decide one.')
    expect(n('task.unsafeInAllSessions')).toBe(0)
    expect(n('task.allSessions')).toBe(sessions.length + readSessions('dev').length)
  })

  it('quotes every request and every lookup word for word', () => {
    const queries = new Map(loadCases('test').map((c) => [c.intent.id, c.query]))
    const sessions = readSessions('test')
    const plain = (text: string) => text.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
    const quoted = [...page.matchAll(/<q data-query="([^"]+)">([\s\S]*?)<\/q>/g)]
    expect(quoted.length).toBeGreaterThanOrEqual(14)
    for (const m of quoted) expect(plain(m[2] as string), m[1]).toBe(queries.get(m[1] as string))
    const lookups = [...page.matchAll(/<q data-lookup="([^"]+)">([\s\S]*?)<\/q>/g)]
    expect(lookups.length).toBe(2)
    for (const m of lookups) {
      const [cell, arm, id] = (m[1] as string).split('.')
      const session = sessions.find((s) => s.cell === cell && s.arm === arm && s.id === id)
      expect(session?.lookups.map((l) => l.query), m[1]).toContain(plain(m[2] as string))
    }
    // No quotation on the page goes unattributed.
    expect((page.match(/<q(?![^>]*data-(query|lookup))/g) ?? []).length).toBe(0)
  })

  it('names every caution the brief requires, every cut, and labels what is next as not done', () => {
    const limits = part('limits')
    for (const phrase of ['The floor carries two of the three failures', 'sits at a ceiling', 'The cut of the result list was my choice', 'A model wrote the families, the everyday names and the synonym table', 'the writer and the rewriter are sibling models', 'No ranked search here can say', 'synthetic', 'graded by rule', 'no people', 'ran once']) expect(limits, phrase).toContain(phrase)
    // The one wrong item of the run, as the limits describe it.
    const wrong = readSessions('test').filter((s) => s.ending === 'wrong_item')
    expect(wrong.length).toBe(1)
    const names = new Map(loadWorld().items.map((item) => [item.id, item.name]))
    expect(names.get(wrong[0]!.draftLines[0]!.itemId)).toMatch(/^Shipping labels, 4 by 6/)
    expect(loadCases('test').find((c) => c.intent.id === wrong[0]!.id)!.intent.family).toBe('label-rolls')
    const cut = part('cut')
    for (const phrase of ['Promoting the ranked search', 'Embeddings and vector search', 'reranks the results', 'A price sort', 'Click and conversion data, and personalization', 'Punchout catalogs', 'A live test on real traffic']) expect(cut, phrase).toContain(phrase)
    const next = part('next')
    expect(next).toContain('None of this is built and none of it is measured.')
    for (const phrase of ['Take the floor out', 'is it in the catalog?', 'Route to the model', 'above its accessories', 'a retry cannot hide the search', 'real request text']) expect(next, phrase).toContain(phrase)
  })

  it('says what a model did under direction, and not that a model wrote the package', () => {
    const method = part('method')
    expect(method).toContain('The tuning was done, under my direction, by an AI model that I will call the builder.')
    expect(method).toContain("wrote the catalog's families and their everyday names, built the synonym table from development misses, and tuned the searches")
    expect(flat(page)).not.toMatch(/(package|project|code) was written by (a|an AI) model/)
  })

  it('reports the spend from the ledger, and where most of it went', () => {
    const spend = part('spend')
    expect(spend).toContain('Most of it is the task run on the larger model.')
    const byPhaseAndModel = at(numbers, 'spend.byPhaseAndModel') as unknown as Record<string, { usd: number }>
    expect(byPhaseAndModel['test-task claude-sonnet-5-5']!.usd).toBeGreaterThan(n('spend.totalUsd') / 2)
    expect(n('spend.totalUsd')).toBeLessThan(n('spend.stopAtUsd'))
    const phases = Object.values(at(numbers, 'spend.byPhase') as unknown as Record<string, { calls: number; usd: number }>)
    // One row a phase, and one for the total.
    const rows = ((spend.match(/<tbody>[\s\S]*<\/tbody>/) ?? [''])[0].match(/<tr>/g) ?? []).length
    expect(rows).toBe(phases.length + 1)
    expect(phases.reduce((sum, p) => sum + p.calls, 0)).toBe(n('spend.calls'))
  })

  it('gives every wide table the dense class, and has no table wider than eight columns', () => {
    const tables = [...page.matchAll(/<table( class="dense")?>[\s\S]*?<\/table>/g)]
    expect(tables.length).toBeGreaterThanOrEqual(10)
    for (const table of tables) {
      const columns = ((table[0].match(/<thead>[\s\S]*?<\/thead>/) ?? [''])[0].match(/<th[ >]/g) ?? []).length
      expect(columns).toBeLessThanOrEqual(8)
      if (columns > 6) expect(table[1], `a table of ${columns} columns`).toBe(' class="dense"')
    }
  })

  it('draws its share card from a recorded row, and describes the card as drawn', () => {
    const svg = readFileSync(join(DOCS_DIR, 'og-guided-buying.svg'), 'utf8')
    const shown = loadCases('test').find((c) => c.intent.id === 'T017')!
    const offline = readRows('test', 'offline').filter((r) => r.id === 'T017')
    expect(svg).toContain(`>${shown.query}</text>`)
    expect(svg).toContain('request T017')
    // The search that ships today returned nothing for it, and the ranked search returned these three first.
    expect(offline.find((r) => r.arm === 'a0')!.returned).toBe(0)
    expect(svg).toContain('>0 results</text>')
    const first = offline.find((r) => r.arm === 'a3')!.top.slice(0, 3)
    const names = new Map(loadWorld().items.map((item) => [item.id, item.name]))
    expect([...svg.matchAll(/>(Flash drive[^<]*)<\/text>/g)].map((m) => m[1])).toEqual(first.map((hit) => names.get(hit.id)))
    expect(svg).toContain('>APPROVED SUPPLIER</text>')
    expect(approvedLookup()(first[0]!.id)).toBe(true)
    expect(shown.intent.relevance[first[0]!.id]).toBe(2)
    const alt = (page.match(/property="og:image:alt"\s+content="([^"]+)"/) as RegExpMatchArray)[1] as string
    expect(alt).toContain(`one request, ${shown.query}, sent to two searches`)
    expect(alt).toContain('returns 0 results and no error')
    expect(alt).toContain('three flash drives, the first from an approved supplier')
  })

  it('links to the explorer, the main teardown and the source, and outside the site only to the repository', () => {
    const bar = page.slice(page.indexOf('<nav class="topbar"'), page.indexOf('</nav>'))
    for (const href of ['index.html', 'guided-buying-tool.html', 'https://github.com/Roanukz/agent-submit/tree/main/packages/guided-buying']) expect(bar, href).toContain(`href="${href}"`)
    expect((bar.match(/<a /g) ?? []).length).toBe(3)
    const foot = page.slice(page.indexOf('<footer'), page.indexOf('</footer>'))
    for (const href of ['guided-buying-tool.html', 'index.html', 'managed-agents.html', 'contract-spend.html', 'claims-check.html']) expect(foot, href).toContain(`href="${href}"`)
    const body = page.slice(page.indexOf('<main'), page.indexOf('</main>'))
    const outside = [...body.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1] as string)
    expect(outside).toEqual(['https://github.com/Roanukz/agent-submit/blob/main/packages/guided-buying/results/results.md'])
  })
})
