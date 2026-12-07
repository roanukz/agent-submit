/**
 * The floor arm: a rule that knows list prices and no contracts. It flags a
 * line whose unit price is above the item's list price, and claims the
 * difference. No model, no contract text, no unit of measure.
 */
import type { ArmInput, Finding, Item } from '../terms.js'
import { round2 } from '../terms.js'

export function floor(inputs: ArmInput[], items: Item[]): Finding[] {
  const list = new Map(items.map((i) => [i.id, i.listPrice]))
  const findings: Finding[] = []
  for (const input of inputs) {
    for (const invoice of input.invoices) {
      for (const line of invoice.lines) {
        const price = list.get(line.itemId)
        if (price === undefined || line.unitPrice <= price) continue
        findings.push({ lineId: line.id, type: 'price_above_contract', expected: price, charged: line.unitPrice, overchargeDollars: round2(line.quantity * (line.unitPrice - price)), status: 'flag', note: 'unit price above list price', evidence: {} })
      }
    }
  }
  return findings
}
