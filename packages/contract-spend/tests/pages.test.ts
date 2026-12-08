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

  it('says in the hero, before any result of experiment 2, that the data is synthetic and the larger test was chosen afterward', () => {
    const hero = page.slice(page.indexOf('<header class="hero">'), page.indexOf('</header>')).replace(/\s+/g, ' ')
    const lede = (hero.match(/<p class="lede">(.*?)<\/p>/) as RegExpMatchArray)[1] as string
    expect(lede).toContain('synthetic contracts')
    expect(lede).toContain('in a larger test chosen afterward')
    const tldr = page.slice(page.indexOf('id="tldr"'), page.indexOf('id="summary"')).replace(/\s+/g, ' ')
    expect(tldr).toContain('On small synthetic contracts')
    expect(tldr).toContain('so I ran a larger test afterward')
    for (const name of ['name="description"', 'property="og:description"']) {
      const content = (page.match(new RegExp(`${name}\\s+content="([^"]*)"`)) as RegExpMatchArray)[1] as string
      expect(content, name).toContain('synthetic')
      expect(content, name).toMatch(/chosen after/)
    }
  })

  it('works out from the recorded contracts how far one contract carries the headline, and says so in three places', () => {
    const h = (path: string) => at(numbers, path) as number
    const contracts = at(numbers, 'experiment2.arms.L.whole.perContract') as unknown as { planted: number; caught: number }[]
    const missed = contracts.map((c) => c.planted - c.caught).sort((a, b) => a - b)
    const worst = missed[missed.length - 1] as number
    const total = missed.reduce((n, x) => n + x, 0)
    const planted = contracts.reduce((n, c) => n + c.planted, 0)
    // Held to what report.ts already records about the same cell.
    expect(total).toBe(h('experiment2.arms.L.whole.examples.missCount'))
    expect(total).toBe(h('experiment2.hypotheses.S2.planted') - h('experiment2.hypotheses.S2.otherCaught'))
    expect(worst).toBe(h('experiment2.arms.L.whole.worstContract.planted') - h('experiment2.arms.L.whole.worstContract.caught'))
    expect(h('page.wholeReaderAtL.missed')).toBe(total)
    expect(h('page.wholeReaderAtL.worstContractMissed')).toBe(worst)
    expect(h('page.wholeReaderAtL.otherContracts')).toBe(contracts.length - 1)
    expect(h('page.wholeReaderAtL.otherContractsMissed')).toBe(total - worst)
    expect(h('page.wholeReaderAtL.otherContractsPlanted')).toBe(planted - h('experiment2.arms.L.whole.worstContract.planted'))
    expect(h('page.wholeReaderAtL.otherContractsMissRate')).toBeCloseTo((total - worst) / (planted - h('experiment2.arms.L.whole.worstContract.planted')), 12)
    // Every contract has the same number planted, so the median rate is the median count over that number.
    expect(new Set(contracts.map((c) => c.planted)).size).toBe(1)
    const middle = ((missed[missed.length / 2 - 1] as number) + (missed[missed.length / 2] as number)) / 2
    expect(contracts.length % 2).toBe(0)
    expect(h('page.wholeReaderAtL.medianContractMissRate')).toBeCloseTo(middle / (contracts[0] as { planted: number }).planted, 12)
    const words = `One contract accounts for ${worst} of the ${total} misses`
    const hero = page.slice(page.indexOf('<header class="hero">'), page.indexOf('</header>')).replace(/\s+/g, ' ')
    expect(hero).toContain(words)
    const summary = page.slice(page.indexOf('id="summary"'), page.indexOf('<section id="problem">')).replace(/\s+/g, ' ')
    expect(summary).toContain(`${worst} of the whole-contract reader's ${total} misses are on it`)
    expect(summary).toContain(`the median contract missed ${FORMATS.p1!(h('page.wholeReaderAtL.medianContractMissRate'))}%`)
    const scale = page.slice(page.indexOf('<section id="scale-test">'), page.indexOf('<section id="ladder">')).replace(/\s+/g, ' ')
    expect(scale).toContain(`one contract accounts for ${worst} of the ${total} misses`)
    expect(scale).toContain(`the median contract missed ${FORMATS.p1!(h('page.wholeReaderAtL.medianContractMissRate'))}%`)
  })

  it('gives the test contracts the range of invoice lines they really have, and never the range the generator draws from', () => {
    const h = (path: string) => at(numbers, path) as number
    expect(h('page.testSet.linesPerContract.min')).toBeGreaterThanOrEqual(15)
    expect(h('page.testSet.linesPerContract.max')).toBeLessThanOrEqual(30)
    const body = page.slice(page.indexOf('<body>'))
    expect(body).toContain(`${h('page.testSet.linesPerContract.min')} to ${h('page.testSet.linesPerContract.max')}`)
    if (h('page.testSet.linesPerContract.max') !== 30) expect(body).not.toMatch(/15\s+to\s+30/)
  })

  it('words the part on experiment 2 only as far as the recorded cells go', () => {
    const scale = page.slice(page.indexOf('<section id="scale-test">'), page.indexOf('<section id="ladder">')).replace(/\s+/g, ' ')
    const h = (path: string) => at(numbers, path) as number
    const caught = (size: string, arm: string) => h(`experiment2.arms.${size}.${arm}.score.overall.count.k`)
    // The part opens on its finding, and its second sentence says when the experiment was chosen.
    const first = (scale.match(/<p>\s*(.*?)<\/p>/) as RegExpMatchArray)[1] as string
    expect(first.trim().startsWith('At 1,000 invoice lines a contract the pipeline caught all')).toBe(true)
    expect(first.split(/(?<=\.)\s+(?=[A-Z])/)[1]).toBe("This experiment was chosen after seeing experiment 1's results.")
    // At 200 lines the two readers stand the other way round from 1,000 lines.
    expect(scale).toContain('the two readers stood in the opposite order to the one at 1,000 lines')
    expect(caught('M', 'pipeline')).toBeGreaterThan(caught('M', 'whole'))
    expect(caught('M', 'whole')).toBeGreaterThan(caught('M', 'chunked'))
    expect(caught('L', 'chunked')).toBeGreaterThan(caught('L', 'whole'))
    // One extraction call per contract, and the ceiling rows the table leaves out are all full.
    expect(scale).toContain('Its one model call per contract read')
    expect(h('experiment2.arms.L.pipeline.cutOff.ofCalls')).toBe(h('experiment2.sizes.L.contracts'))
    expect(scale).toContain('The ceiling matched the answer key throughout and is left out')
    for (const size of ['S', 'M', 'L']) {
      expect(caught(size, 'ceiling'), size).toBe(h(`experiment2.arms.${size}.ceiling.score.overall.count.n`))
      expect(h(`experiment2.arms.${size}.ceiling.score.falseFlags.all.k`), size).toBe(0)
    }
    // The table reads largest size first.
    const rows = [...scale.slice(scale.indexOf('The floor, the readers and the pipeline at each size')).matchAll(/<tr><th>([^<]+)<\/th><td>(?:Floor|Whole-contract reader|Chunked reader|Pipeline)<\/td>/g)].map((m) => m[1])
    expect(rows.slice(0, 4)).toEqual(['1,000', '1,000', '1,000', '1,000'])
    expect(rows.slice(4, 8)).toEqual(['200', '200', '200', '200'])
    // A quote is promised only for a claim that rests on a clause.
    expect(scale).toContain('a checked quote beside every claim that rests on a clause, the twin line beside every line billed twice')
    expect(page).not.toContain('a quote that has been checked beside every claim')
  })

  it('makes no cost case for the pipeline at the small size, where the two cost the same to the cent', () => {
    const summary = page.slice(page.indexOf('id="summary"'), page.indexOf('<section id="problem">')).replace(/\s+/g, ' ')
    const h = (path: string) => at(numbers, path) as number
    expect(summary).toContain('through checked quotes, not through accuracy or cost')
    expect(summary).not.toContain('its cost and its checked quotes')
    expect(Math.abs(h('experiment2.arms.S.pipeline.cost.perContractUsd') - h('experiment2.arms.S.whole.cost.perContractUsd'))).toBeLessThan(0.001)
  })

  it('claims silence for wrong readings only in the runs that were recorded, and says what the evidence check does not prove', () => {
    const evidence = page.slice(page.indexOf('<section id="evidence">'), page.indexOf('<section id="graph">')).replace(/\s+/g, ' ')
    const h = (path: string) => at(numbers, path) as number
    expect(evidence).toContain('In every recorded run, a wrong reading ended in silence. None ended in a claim.')
    expect(evidence).toContain('not that the term reads the whole sentence')
    for (const run of [0, 1, 2]) expect(h(`replicates.pipeline.runs.${run}.falseFlags`)).toBe(0)
    for (const size of ['M', 'L']) expect(h(`experiment2.arms.${size}.pipeline.score.falseFlags.all.k`), size).toBe(0)
    for (const model of ['haiku', 'sonnet', 'opus']) {
      expect(h(`ladder.${model}.pipeline.falseFlags`), model).toBe(0)
      expect(h(`experiment2.ladder.${model}.pipeline.score.falseFlags.all.k`), model).toBe(0)
    }
    // The case the sentence cites: in run 3 a term that matched no true term passed the check.
    expect(h('pipelineExtractionInOtherCells.pipeline_haiku_r3.keptTermsThatMatchNoTrueTerm')).toBe(1)
  })

  it('keeps one name for each arm from the Summary on', () => {
    const body = page.slice(page.indexOf('id="summary"'), page.indexOf('<footer'))
    for (const old of ['Single-shot reader', 'Reader, whole contract', 'Reader, 50 lines a call', 'look-alike', 'the action end', 'The action end']) expect(body, old).not.toContain(old)
    const summary = page.slice(page.indexOf('id="summary"'), page.indexOf('<section id="problem">')).replace(/\s+/g, ' ')
    for (const gloss of ['decoys, which are', 'called the pipeline', 'a whole-contract reader, which is', 'a chunked reader, which is']) expect(summary, gloss).toContain(gloss)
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
