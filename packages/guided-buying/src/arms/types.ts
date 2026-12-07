/**
 * What every search arm takes and returns. An arm sees the catalog items and
 * the policy, and never the family labels or the grades.
 */

/** A catalog item in the root data shape, plus the attribute values the generator gave it. */
export interface SearchItem {
  id: string
  name: string
  category: string
  unitPrice: number
  supplierId: string
  description: string
  attributes?: Record<string, string>
}

export interface SearchWorld {
  items: SearchItem[]
  policy: { approvedSuppliers: string[]; preferredItems?: string[] }
}

/** One ranked result. A higher score is a better match. */
export interface Hit {
  id: string
  score: number
}

/** A search arm that needs no model: a query and the catalog in, ranked items out. */
export type Arm = (query: string, world: SearchWorld) => Hit[]

export const ARM_NAMES = ['a0', 'a1', 'a2', 'a3', 'a4'] as const
export type ArmName = (typeof ARM_NAMES)[number]

export const ARM_LABELS: Record<ArmName, string> = {
  a0: 'A0 current search',
  a1: 'A1 ranked, stemmed',
  a2: 'A2 plus synonyms and typos',
  a3: 'A3 plus policy and floor',
  a4: 'A4 model rewrite'
}
