import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DATA_DIR, buildSet, loadSet } from '../src/data.js'
import { AS_OF, DECOY_TYPES, GAP_KINDS, OVERCHARGE_TYPES } from '../src/terms.js'
import { SETS, isHeldOut } from '../src/world.js'

/** Figure dash through horizontal bar, built from code points so this file holds none of them. */
const LONG_DASH = new RegExp(`[${String.fromCharCode(0x2012)}-${String.fromCharCode(0x2015)}]`)

for (const set of ['dev', 'test', 'scale-m', 'scale-l'] as const) {
  describe(`the ${set} set`, () => {
    const cfg = SETS[set]
    const fresh = buildSet(set)
    const disk = loadSet(set)
    const terms = fresh.world.trueReadings.flatMap((r) => r.terms)
    const share = (label: string) => fresh.truth.filter((t) => t.label === label).length / fresh.truth.length

    it('is committed exactly as its seed generates it', () => {
      expect(disk.world).toEqual(JSON.parse(JSON.stringify(fresh.world)))
      expect(disk.invoices).toEqual(fresh.invoices)
      expect(disk.truth).toEqual(JSON.parse(JSON.stringify(fresh.truth)))
      expect(disk.documents.map((d) => [d.id, d.role, d.text])).toEqual([...fresh.documents].sort((a, b) => (a.id < b.id ? -1 : 1)).map((d) => [d.id, d.role, d.text]))
    })

    it('says it is synthetic in every file', () => {
      for (const name of ['world.json', 'invoices.json', 'truth.json']) expect((JSON.parse(readFileSync(join(DATA_DIR, set, name), 'utf8')) as { synthetic?: boolean }).synthetic, name).toBe(true)
      for (const doc of disk.documents) expect(doc.text.startsWith('SYNTHETIC DOCUMENT.'), doc.id).toBe(true)
    })

    it('has the contracts, seed and as-of date the brief fixes', () => {
      expect(fresh.world.contracts).toHaveLength(cfg.contracts)
      expect(fresh.world.seed).toBe(cfg.seed)
      expect(fresh.world.asOf).toBe(AS_OF)
      expect(readdirSync(join(DATA_DIR, set, 'contracts')).length).toBe(fresh.documents.length)
    })

    it(cfg.scale ? `gives every contract exactly ${cfg.scale.items} priced items and ${cfg.scale.lines} invoice lines` : 'gives every contract 3 to 8 items, 0 to 2 amendments and 15 to 30 invoice lines', () => {
      for (const c of fresh.world.contracts) {
        const lines = fresh.truth.filter((t) => t.contractId === c.id).length
        if (cfg.scale) {
          expect(c.items.length, c.id).toBe(cfg.scale.items)
          expect(lines, c.id).toBe(cfg.scale.lines)
          expect(c.amendments.length, c.id).toBeLessThanOrEqual(cfg.scale.items / 10 + 1)
          continue
        }
        expect(c.items.length, c.id).toBeGreaterThanOrEqual(3)
        expect(c.items.length, c.id).toBeLessThanOrEqual(8)
        expect(c.amendments.length, c.id).toBeLessThanOrEqual(2)
        expect(lines, c.id).toBeGreaterThanOrEqual(15)
        expect(lines, c.id).toBeLessThanOrEqual(30)
      }
    })

    it('plants about 15 percent overcharges and about 10 percent decoys, of every type', () => {
      expect(share('overcharge')).toBeGreaterThan(0.12)
      expect(share('overcharge')).toBeLessThan(0.18)
      expect(share('decoy')).toBeGreaterThan(0.08)
      expect(share('decoy')).toBeLessThan(0.13)
      for (const type of OVERCHARGE_TYPES) expect(fresh.truth.filter((t) => t.overchargeType === type).length, type).toBeGreaterThanOrEqual(4)
      for (const type of DECOY_TYPES) expect(fresh.truth.filter((t) => t.decoyType === type).length, type).toBeGreaterThanOrEqual(4)
    })

    it('plants the gaps in the stated number of contracts, each kind present', () => {
      expect(fresh.world.contracts.filter((c) => c.gap).length).toBe(cfg.gaps.length)
      for (const kind of GAP_KINDS) expect(fresh.truth.filter((t) => t.gapKind === kind).length, kind).toBeGreaterThanOrEqual(4)
      const gapContracts = new Set(fresh.world.contracts.filter((c) => c.gap).map((c) => c.id))
      expect(fresh.truth.filter((t) => t.label === 'gap').every((t) => gapContracts.has(t.contractId))).toBe(true)
    })

    it('labels every line once, and puts no label in the invoices the arms read', () => {
      const lineIds = fresh.invoices.flatMap((i) => i.lines.map((l) => l.id))
      expect(new Set(lineIds).size).toBe(lineIds.length)
      expect(fresh.truth.map((t) => t.lineId).sort()).toEqual([...lineIds].sort())
      expect(readFileSync(join(DATA_DIR, set, 'invoices.json'), 'utf8')).not.toMatch(/"(label|overchargeType|decoyType|gapKind|family|heldOutFamily|correctUnitPrice|dollars|undercharge)"/)
    })

    it('records a phrasing family for every true term, at least three per kind across the two sets', () => {
      expect(terms.every((t) => typeof t.family === 'string' && t.family.length > 0)).toBe(true)
    })

    it(set === 'dev' ? 'never shows a test-only family' : 'writes about a quarter of its terms in a test-only family, one per kind', () => {
      const held = terms.filter((t) => isHeldOut(t.family))
      if (set === 'dev') {
        expect(held).toEqual([])
        return
      }
      expect(held.length / terms.length).toBeGreaterThan(0.18)
      expect(held.length / terms.length).toBeLessThan(0.32)
      for (const kind of ['fixed', 'discount', 'tiered', 'capped']) {
        const families = new Set(terms.filter((t) => t.kind === kind && t.docId.indexOf('-A') < 0 && t.family !== 'second-price').map((t) => t.family))
        expect([...families].sort(), kind).toEqual([`${kind}-a`, `${kind}-table`, `${kind}-x`])
      }
    })

    it('shows every date and money format', () => {
      expect(new Set(fresh.world.contracts.map((c) => c.style.date)).size).toBe(4)
      expect(new Set(fresh.world.contracts.map((c) => c.style.money)).size).toBe(3)
      expect(new Set(fresh.world.contracts.map((c) => c.style.percent)).size).toBe(2)
    })

    it('writes contract text in plain characters: no long dashes, nothing NFKC would change', () => {
      for (const doc of disk.documents) {
        expect(LONG_DASH.test(doc.text), doc.id).toBe(false)
        expect(doc.text.normalize('NFKC'), doc.id).toBe(doc.text)
        expect(/[^\x0a\x20-\x7e]/.test(doc.text), doc.id).toBe(false)
      }
    })

    it('keeps every invoice inside the as-of date', () => {
      expect(fresh.invoices.every((i) => i.date < AS_OF)).toBe(true)
    })
  })
}
