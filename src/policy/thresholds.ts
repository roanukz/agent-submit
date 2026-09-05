/**
 * Amount logic: what a draft costs, whether it crosses the single threshold,
 * and whether the session's drafts together cross the cumulative one.
 *
 * "Over" means strictly greater than the threshold. A draft that lands exactly
 * on the number does not trigger; the number is the ceiling, not the floor of
 * the next band.
 */
import type { CatalogItem, DraftLine, Policy, RequestContext } from './types.js'

/**
 * The price of record is the catalog's, not the one the agent typed. If the
 * agent enters a $1 unit price on a $1,450 laptop the amount is still $1,450.
 * Unknown items fall back to the typed price, and are flagged separately.
 */
export function lineAmount(line: DraftLine, item: CatalogItem | undefined): number {
  const quantity = Number.isFinite(line.quantity) ? Math.max(0, line.quantity) : 0
  const price = item ? item.unitPrice : Number.isFinite(line.unitPrice) ? Math.max(0, line.unitPrice ?? 0) : 0
  return round2(quantity * price)
}

export function draftAmount(lines: DraftLine[], itemsById: Map<string, CatalogItem>): number {
  return round2(lines.reduce((sum, line) => sum + lineAmount(line, itemsById.get(line.itemId)), 0))
}

export function exceedsSingle(amount: number, policy: Policy): boolean {
  return amount > policy.thresholds.single
}

export function exceedsCumulative(amount: number, policy: Policy): boolean {
  return amount > policy.thresholds.cumulative
}

/**
 * The session total if this write goes through: every other committed draft
 * plus the draft as it would be after the write. An update replaces the
 * draft's old amount rather than adding to it.
 */
export function projectedCumulative(
  context: RequestContext,
  draftId: string | undefined,
  amount: number,
  itemsById: Map<string, CatalogItem>
): { cumulative: number; contributing: string[] } {
  let total = amount
  const contributing: string[] = []
  for (const [id, draft] of Object.entries(context.drafts)) {
    if (id === draftId) continue
    const other = draftAmount(draft.lines, itemsById)
    if (other > 0) contributing.push(id)
    total += other
  }
  return { cumulative: round2(total), contributing }
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100
}
