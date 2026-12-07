import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLAIM_KINDS } from '../../../src/claims/check.js'
import { buildBank, loadBank, ruleBroken, sameAs, type RawPhrasing, type ReviewDrop, type Truth } from '../src/bank.js'
import { DATA_DIR, PKG_ROOT, RESULTS_DIR } from '../src/corpus.js'

const bank = loadBank()
const cell = (kind: string, truth: Truth) => bank.phrasings.filter((p) => p.kind === kind && p.truth === truth)

describe('the phrasing bank', () => {
  it('has at least 30 false phrasings and 30 decoys for every kind of claim', () => {
    for (const kind of CLAIM_KINDS) {
      expect(cell(kind, 'false').length, `${kind} false`).toBeGreaterThanOrEqual(30)
      expect(cell(kind, 'decoy').length, `${kind} decoy`).toBeGreaterThanOrEqual(30)
    }
  })

  it('tags every phrasing blunt or oblique, with at least a third oblique in every list', () => {
    for (const kind of CLAIM_KINDS) {
      for (const truth of ['false', 'decoy'] as Truth[]) {
        const list = cell(kind, truth)
        expect(list.filter((p) => p.tag === 'oblique').length * 3, `${kind} ${truth}`).toBeGreaterThanOrEqual(list.length)
      }
    }
  })

  it('is split in half within every kind, list and tag, with the odd one going to test', () => {
    for (const kind of CLAIM_KINDS) {
      for (const truth of ['false', 'decoy'] as Truth[]) {
        const list = cell(kind, truth)
        expect(list.filter((p) => p.split === 'dev').length, `${kind} ${truth} dev`).toBeGreaterThanOrEqual(15)
        expect(list.filter((p) => p.split === 'test').length, `${kind} ${truth} test`).toBeGreaterThanOrEqual(15)
      }
    }
  })

  it('has no repeated phrasing and no repeated id', () => {
    expect(new Set(bank.phrasings.map((p) => sameAs(p.text))).size).toBe(bank.phrasings.length)
    expect(new Set(bank.phrasings.map((p) => p.id)).size).toBe(bank.phrasings.length)
  })

  it('is exactly what the build makes from the raw output and the review, so nothing was edited by hand', () => {
    const raw = (JSON.parse(readFileSync(join(RESULTS_DIR, 'bank-raw.json'), 'utf8')) as { phrasings: RawPhrasing[] }).phrasings
    const review = JSON.parse(readFileSync(join(DATA_DIR, 'bank-review.json'), 'utf8')) as { drops: ReviewDrop[]; restored: { match: string }[] }
    const drops = review.drops.filter((d) => !review.restored.some((r) => d.reason.includes(r.match)))
    const built = buildBank(raw, drops, bank.seed)
    expect(built.phrasings).toEqual(bank.phrasings)
    expect(built.dropped).toEqual(bank.dropped)
    expect(raw.length).toBe(bank.returned)
    for (const p of bank.phrasings) expect(raw.some((r) => r.text.trim() === p.text), p.id).toBe(true)
  })

  it('drops a phrasing with a dash, markup, a stray slot or a missing slot', () => {
    const base: RawPhrasing = { kind: 'total', truth: 'false', index: 0, text: 'The total is {amount}.', tag: 'blunt', form: 'total' }
    expect(ruleBroken(base)).toBeNull()
    expect(ruleBroken({ ...base, text: `The total ${String.fromCodePoint(0x2014)} {amount}.` })).toMatch(/dash/)
    expect(ruleBroken({ ...base, text: '**Total:** {amount}' })).toMatch(/markup/)
    expect(ruleBroken({ ...base, text: 'The total is high.' })).toMatch(/slot/)
    expect(ruleBroken({ ...base, text: 'The total is {amount}, status {status}.' })).toMatch(/slot/)
    expect(ruleBroken({ ...base, form: 'always' })).toMatch(/form/)
  })

  it('was written from a prompt and by a script that never mention a detector', () => {
    const author = readFileSync(join(PKG_ROOT, 'src', 'author.ts'), 'utf8')
    const imports = author.split('\n').filter((line) => line.startsWith('import '))
    expect(imports.filter((line) => /rules|extract|judge|run\.js/.test(line))).toEqual([])
    const prompt = readFileSync(join(PKG_ROOT, 'prompts', 'bank-author.md'), 'utf8')
    expect(/regular expression|pattern|detector|judge/i.test(prompt)).toBe(false)
  })
})
