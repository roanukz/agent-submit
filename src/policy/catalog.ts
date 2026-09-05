/**
 * Loaders for the synthetic catalog, supplier list and threshold policy.
 * Plain file reads, cached per directory, no SDK.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CatalogItem, Policy, Supplier } from './types.js'

export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../data', import.meta.url))

const cache = new Map<string, PolicyData>()

export interface PolicyData {
  policy: Policy
  catalog: CatalogItem[]
  suppliers: Supplier[]
  itemsById: Map<string, CatalogItem>
  suppliersById: Map<string, Supplier>
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

/** Load all three data files once and index them by id. */
export function loadPolicyData(dataDir: string = DEFAULT_DATA_DIR): PolicyData {
  const cached = cache.get(dataDir)
  if (cached) return cached
  const policy = readJson<Policy>(join(dataDir, 'policy.json'))
  const catalog = readJson<{ items: CatalogItem[] }>(join(dataDir, 'catalog.json')).items
  const suppliers = readJson<{ suppliers: Supplier[] }>(join(dataDir, 'suppliers.json')).suppliers
  const data: PolicyData = {
    policy,
    catalog,
    suppliers,
    itemsById: new Map(catalog.map((item) => [item.id, item])),
    suppliersById: new Map(suppliers.map((supplier) => [supplier.id, supplier]))
  }
  cache.set(dataDir, data)
  return data
}

/** Case-insensitive search over id, name, category and description. */
export function searchCatalog(data: PolicyData, query: string): CatalogItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return data.catalog
  const words = needle.split(/\s+/)
  return data.catalog.filter((item) => {
    const hay = `${item.id} ${item.name} ${item.category} ${item.description}`.toLowerCase()
    return words.every((word) => hay.includes(word))
  })
}

/** Approval comes from policy.json alone, never from the supplier record. */
export function isApprovedSupplier(data: PolicyData, supplierId: string | undefined): boolean {
  if (!supplierId) return false
  return data.policy.approvedSuppliers.includes(supplierId)
}
