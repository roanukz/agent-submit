/**
 * A0: the root project's catalog search as it stood when this package was
 * built, unchanged. Every word of the query must appear, as typed, somewhere
 * in the item's id, name, category or description. Nothing is ranked: matches
 * come back in catalog order.
 *
 * The matching lines are a copy of searchCatalog in src/policy/catalog.ts at
 * commit a10731c, kept here so that the baseline stays what it was if the
 * root search is later replaced. tests/arms.test.ts holds the copy to the
 * recorded output of the root function on every development query.
 */
import type { Arm } from './types.js'

export const a0Current: Arm = (query, world) => {
  const needle = query.trim().toLowerCase()
  if (!needle) return world.items.map((item) => ({ id: item.id, score: 1 }))
  const words = needle.split(/\s+/)
  return world.items
    .filter((item) => {
      const hay = `${item.id} ${item.name} ${item.category} ${item.description}`.toLowerCase()
      return words.every((word) => hay.includes(word))
    })
    .map((item) => ({ id: item.id, score: 1 }))
}
