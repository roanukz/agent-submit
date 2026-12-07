import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FORMATS, PAGE_PATH, README_END, README_PATH, README_START, README_TEMPLATE_PATH, TEMPLATE_PATH, at, loadNumbers, readmeWith, render, tokensIn } from '../src/pages.js'

/**
 * Every number on the teardown page and in the README's results block comes
 * from results/numbers.json. The page is a template whose numbers are tokens,
 * and these tests fill the template again and hold the committed files to the
 * result. A figure typed by hand, or a results file that moved on without the
 * page, fails here.
 */
const built = existsSync(PAGE_PATH) && existsSync(TEMPLATE_PATH)

describe('the token filler', () => {
  const numbers = { a: { b: [0.1234, 5] }, money: 36822.51, ok: true, note: 'a "quote" & <tag>', 'x.y': { z: 7 } }

  it('follows a dotted path and formats what it finds', () => {
    expect(render('{{p1:a.b.0}}% of {{usd:money}}, {{int:a.b.1}} lines, {{verdict:ok}}', numbers)).toBe('12.3% of $36,822.51, 5 lines, Pass')
    expect(render('{{text:note}}', numbers)).toBe('a &quot;quote&quot; &amp; &lt;tag&gt;')
    expect(FORMATS.pv!(0.00001)).toBe('below 0.0001')
    expect(FORMATS.pv!(0.125)).toBe('0.1250')
    expect(FORMATS.pve!(0.125)).toBe('= 0.1250')
    expect(FORMATS.usd4!(0.00202)).toBe('$0.0020')
  })

  it('stops the build on a path that leads nowhere, an unknown format or a token left unfilled', () => {
    expect(() => render('{{int:a.missing}}', numbers)).toThrow(/nothing at a.missing/)
    expect(() => render('{{nope:money}}', numbers)).toThrow(/Unknown token format/)
    expect(() => render('{{ int:money }}', numbers)).toThrow(/unfilled token/)
    expect(() => at(numbers, 'money.cents')).toThrow()
  })
})

describe.skipIf(!built)('the teardown page and the README block', () => {
  // A skipped block still runs this far, so nothing is read unless the page has been built.
  const numbers = built ? loadNumbers() : {}
  const template = built ? readFileSync(TEMPLATE_PATH, 'utf8') : ''
  const page = built ? readFileSync(PAGE_PATH, 'utf8') : ''
  const readme = built ? readFileSync(README_PATH, 'utf8') : ''
  const block = built ? render(readFileSync(README_TEMPLATE_PATH, 'utf8'), numbers) : ''

  it('is the template with every token filled from numbers.json, and nothing else', () => {
    expect(page).toBe(render(template, numbers))
  })

  it('carries its numbers as tokens: well over a hundred of them, each resolving', () => {
    const tokens = tokensIn(template)
    expect(tokens.length).toBeGreaterThan(150)
    for (const token of tokens) expect(() => at(numbers, token.path), token.path).not.toThrow()
  })

  it('types no result by hand: outside its tokens the template has no percent figure and no dollar figure but the two it explains', () => {
    // What is left is what a reader sees: no tokens, no diagram, no head block and no script.
    const prose = template.replace(/\{\{[^}]+\}\}/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<head>[\s\S]*?<\/head>/, '').replace(/<script[\s\S]*?<\/script>/g, '')
    const dollars = [...new Set([...prose.matchAll(/\$\d[\d,.]*\d/g)].map((m) => m[0]))].sort()
    expect(dollars).toEqual(['$4.20', '$4.29'])
    const percents = [...prose.matchAll(/\d+(?:\.\d+)?%/g)].map((m) => m[0])
    expect(percents).toEqual([])
  })

  it('keeps the README results block equal to its template filled from the same file', () => {
    expect(readme).toContain(`${README_START}\n${block.trim()}\n${README_END}`)
    expect(readmeWith(readme, block)).toBe(readme)
  })

  it('agrees with numbers.json on the headline figures, on the page and in the README', () => {
    const h = (path: string) => at(numbers, path)
    const headline = [
      `${h('hypotheses.H1.countRecall.k')} of ${h('hypotheses.H1.countRecall.n')}`,
      FORMATS.usd!(h('hypotheses.H1.dollarRecall.planted')),
      `${h('hypotheses.H3.zeroClaimed.k')} of ${h('hypotheses.H3.zeroClaimed.n')}`,
      `${h('hypotheses.H4.countRecall.k')} of ${h('hypotheses.H4.countRecall.n')}`,
      `${FORMATS.int!(h('experiment2.hypotheses.S2.pipelineCaught'))}`,
      `${FORMATS.int!(h('experiment2.hypotheses.S2.otherCaught'))}`,
      `${FORMATS.int!(h('experiment2.hypotheses.S3.otherCaught'))}`,
      FORMATS.usd4!(h('experiment2.arms.L.pipeline.cost.perContractUsd')),
      FORMATS.usd4!(h('experiment2.arms.L.whole.cost.perContractUsd'))
    ]
    for (const figure of headline) {
      expect(page, figure).toContain(figure)
      expect(readme, figure).toContain(figure)
    }
    for (const id of ['H1', 'H2', 'H3', 'H4']) expect(readme).toContain(`| ${id} |`)
    for (const id of ['S1', 'S2', 'S3']) expect(readme).toContain(`| ${id} |`)
    expect(readme).toMatch(new RegExp(`\\| H2 \\|[^\\n]*\\| ${FORMATS.verdict!(h('hypotheses.H2.pass'))} \\|`))
  })

  it('says in those words that experiment 2 was chosen after seeing the results of experiment 1', () => {
    expect(page).toMatch(/chosen after\s+seeing\s+experiment 1's\s+results/)
    expect(readme).toContain("chosen after seeing experiment 1's results")
  })

  it('opens the part on experiment 1 with the failure of H2', () => {
    const part = page.slice(page.indexOf('<section id="first-experiment">'))
    const first = (part.match(/<p>\s*([\s\S]*?)<\/p>/) as RegExpMatchArray)[1] as string
    expect(first.trim().startsWith('H2 failed.')).toBe(true)
    expect(at(numbers, 'hypotheses.H2.pass')).toBe(false)
  })

  it('words the thirty-second version only as far as the numbers go', () => {
    // The TL;DR spells its figures out, so no token holds them. These hold the words to the file.
    const tldr = page.slice(page.indexOf('id="tldr"'), page.indexOf('id="summary"')).replace(/\s+/g, ' ')
    const h = (path: string) => at(numbers, path) as number
    expect(tldr).toContain('caught every planted overcharge, as the checker did')
    expect(h('hypotheses.H2.singleShotCaught')).toBe(h('hypotheses.H1.countRecall.n'))
    expect(h('hypotheses.H1.countRecall.k')).toBe(h('hypotheses.H1.countRecall.n'))
    expect(tldr).toContain('At a thousand invoice lines the checker missed none')
    expect(h('experiment2.sizes.L.linesPerContract')).toBe(1000)
    expect(h('experiment2.hypotheses.S2.pipelineCaught')).toBe(h('experiment2.hypotheses.S2.planted'))
    expect(tldr).toContain('that model missed about one in six')
    expect(Math.round(1 / h('experiment2.derived.shareOfOverchargesMissedByWholeReaderAtL'))).toBe(6)
    expect(tldr).toContain('a larger model or smaller batches missed two or three in a hundred')
    const inAHundred = [h('experiment2.ladder.sonnet.derived.shareOfOverchargesMissedByWholeReader'), h('experiment2.derived.shareOfOverchargesMissedByChunkedReaderAtL')].map((share) => Math.round(100 * share))
    expect([...inAHundred].sort()).toEqual([2, 3])
  })

  it('says the one ladder cell that was dropped was not run, and why', () => {
    const ladder = page.slice(page.indexOf('<section id="ladder">'), page.indexOf('<section id="cost">')).replace(/\s+/g, ' ')
    const dropped = at(numbers, 'experiment2.opusDecision.dropOpusWholeContractReader')
    expect(at(numbers, 'experiment2.ladder.opus.whole') === null).toBe(dropped)
    if (dropped) expect(ladder).toContain('Not run')
  })

  it('words the ladder at the largest size only as far as the recorded cells go', () => {
    // These sentences carry no token, so each is held to the figure it rests on.
    const ladder = page.slice(page.indexOf('<section id="ladder">'), page.indexOf('<section id="cost">')).replace(/\s+/g, ' ')
    const h = (path: string) => at(numbers, path) as number
    expect(ladder).toContain('spent thinking tokens on every contract this time, and none of its answers was cut off')
    expect(h('experiment2.ladder.sonnet.whole.contractsWithNoThinking')).toBe(0)
    expect(h('experiment2.ladder.sonnet.whole.cutOff.calls')).toBe(0)
    expect(ladder).toContain('every one of them a line its answer never mentioned')
    expect(h('experiment2.ladder.sonnet.whole.missedWithoutMention')).toBe(h('experiment2.ladder.sonnet.whole.score.overall.count.n') - h('experiment2.ladder.sonnet.whole.score.overall.count.k'))
    expect(ladder).toContain('The pipeline on the same model missed none and claimed nothing in error')
    expect(h('experiment2.ladder.sonnet.pipeline.score.overall.count.k')).toBe(h('experiment2.ladder.sonnet.pipeline.score.overall.count.n'))
    expect(h('experiment2.ladder.sonnet.pipeline.score.phantomDollars.total')).toBe(0)
    expect(ladder).toContain('All three models reproduced every term at this size')
    for (const model of ['haiku', 'sonnet', 'opus']) {
      expect(h(`experiment2.ladder.${model}.pipeline.extraction.termsDropped`), model).toBe(0)
      expect(h(`experiment2.ladder.${model}.pipeline.extraction.keptTermsThatMatchNoTrueTerm`), model).toBe(0)
      expect(h(`experiment2.ladder.${model}.pipeline.extraction.trueTermRecall.all.rate`), model).toBe(1)
      expect(h(`experiment2.ladder.${model}.pipeline.score.overall.count.k`), model).toBe(h(`experiment2.ladder.${model}.pipeline.score.overall.count.n`))
    }
    // The summary's claim about the pipeline at the two larger sizes, on every model it ran on.
    const summary = page.slice(page.indexOf('id="summary"'), page.indexOf('<section id="problem">')).replace(/\s+/g, ' ')
    expect(summary).toContain('The pipeline missed nothing at 200 or at 1,000 lines on any model it was run on')
    expect(h('experiment2.arms.M.pipeline.score.overall.count.k')).toBe(h('experiment2.arms.M.pipeline.score.overall.count.n'))
  })

  it('names every limit the brief requires', () => {
    const limits = page.slice(page.indexOf('<section id="limits">')).replace(/\s+/g, ' ')
    for (const phrase of ['synthetic', 'same person', 'ids match exactly', 'above both', 'one run']) expect(limits, phrase).toContain(phrase)
  })

  it('cites no outside statistic: the only outside link in the body is to the author\'s own earlier teardown', () => {
    const body = page.slice(page.indexOf('<main'), page.indexOf('</main>'))
    const outside = [...new Set([...body.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]))]
    expect(outside).toEqual(['https://roanukz.github.io/tax-agent-ask/'])
  })
})
