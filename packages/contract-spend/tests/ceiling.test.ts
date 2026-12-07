import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ceiling } from '../src/arms/ceiling.js'
import { buildSet } from '../src/data.js'
import type { Finding, TruthLine } from '../src/terms.js'

/**
 * The first gate. The truth comes from the planting code and the ceiling
 * comes from the reconcile engine given the true terms. They are written
 * separately and must agree line for line. If this fails, one of them is
 * wrong, and nothing else in the package means anything until it is fixed.
 */
for (const set of ['dev', 'test', 'scale-m', 'scale-l'] as const) {
  describe(`ceiling equals truth on the ${set} set`, () => {
    // Generated in memory from the seed; another test holds the committed files equal to this.
    const data = buildSet(set)
    const out = ceiling(data.inputs, data.world.trueReadings)
    const byLine = new Map<string, Finding>(out.findings.map((f) => [f.lineId, f]))
    const truth = (label: TruthLine['label']) => data.truth.filter((t) => t.label === label)

    it('keeps every true term: nothing the generator wrote fails its own evidence check', () => {
      expect(out.validated.flatMap((v) => v.droppedTerms.map((d) => `${d.term.docId} ${d.term.itemId} ${d.reason} ${d.detail}`))).toEqual([])
      expect(out.validated.flatMap((v) => v.droppedFacts.map((d) => `${d.docId} ${d.field} ${d.reason}`))).toEqual([])
    })

    it('flags every planted overcharge, with the planted dollars and the planted type', () => {
      const wrong: string[] = []
      for (const t of truth('overcharge')) {
        const f = byLine.get(t.lineId)
        if (!f || f.status !== 'flag') wrong.push(`${t.lineId} ${t.overchargeType} not flagged`)
        else if (f.overchargeDollars !== t.dollars) wrong.push(`${t.lineId} ${t.overchargeType} dollars ${f.overchargeDollars} against ${t.dollars}`)
        else if (f.type !== t.overchargeType) wrong.push(`${t.lineId} typed ${f.type}, planted ${t.overchargeType}`)
      }
      expect(wrong).toEqual([])
      expect(truth('overcharge').length).toBeGreaterThan(0)
    })

    it('flags nothing else: zero false flags on clean lines and decoys', () => {
      const flagged = [...truth('clean'), ...truth('decoy')].filter((t) => byLine.get(t.lineId)?.status === 'flag').map((t) => `${t.lineId} ${t.decoyType ?? 'clean'}`)
      expect(flagged).toEqual([])
    })

    it('claims nothing on a gap line, and gives the planted reason', () => {
      const wrong: string[] = []
      for (const t of truth('gap')) {
        const f = byLine.get(t.lineId)
        if (!f || f.status === 'flag' || f.overchargeDollars !== 0) wrong.push(`${t.lineId} ${t.gapKind} not abstained`)
        else if (f.reason !== t.gapKind) wrong.push(`${t.lineId} reason ${f.reason}, planted ${t.gapKind}`)
        else if ((t.gapKind === 'contradictory') !== (f.status === 'review')) wrong.push(`${t.lineId} status ${f.status}`)
      }
      expect(wrong).toEqual([])
      expect(truth('gap').length).toBeGreaterThan(0)
    })

    it('abstains nowhere else', () => {
      const gaps = new Set(truth('gap').map((t) => t.lineId))
      expect(out.findings.filter((f) => f.status !== 'flag' && !gaps.has(f.lineId)).map((f) => `${f.lineId} ${f.reason}`)).toEqual([])
    })

    it('counts the planted undercharges and no others', () => {
      expect(out.undercharges.map((u) => u.lineId).sort()).toEqual(data.truth.filter((t) => t.undercharge).map((t) => t.lineId).sort())
    })

    it('checks every invoice line once', () => {
      expect(out.linesChecked).toBe(data.truth.length)
    })
  })
}

describe('the truth is independent of the code it grades', () => {
  const read = (name: string) => readFileSync(fileURLToPath(new URL(`../src/${name}`, import.meta.url)), 'utf8')

  it('world.ts and prose.ts import nothing from reconcile, graph, evidence or the arms', () => {
    for (const name of ['world.ts', 'prose.ts']) {
      const imports = [...read(name).matchAll(/from '([^']+)'/g)].map((m) => m[1] as string)
      expect(imports.filter((i) => /reconcile|graph|evidence|arms|score/.test(i)), name).toEqual([])
    }
  })

  it('reconcile.ts imports nothing from the generator', () => {
    const imports = [...read('reconcile.ts').matchAll(/from '([^']+)'/g)].map((m) => m[1] as string)
    expect(imports.filter((i) => /world|prose|data/.test(i))).toEqual([])
  })
})
