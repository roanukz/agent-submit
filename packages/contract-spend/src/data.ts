/**
 * Reading and writing a data set. A set on disk is the contracts as text
 * files, the invoices, the structured world with the true reading of every
 * contract, and the truth about every invoice line. The arms are handed
 * documents and invoices only; nothing they receive carries a label.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderContract } from './prose.js'
import type { ArmInput, ContractDocument, Extraction, Invoice, Supplier, TruthLine } from './terms.js'
import { generateWorld, type SetName, type World } from './world.js'

export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
export const DATA_DIR = join(PKG_ROOT, 'data')
export const RESULTS_DIR = join(PKG_ROOT, 'results')

export interface WorldFile extends World {
  /** The true terms and dates of every contract, each with the sentence that states it. */
  trueReadings: Extraction[]
}

export interface DataSet {
  world: WorldFile
  invoices: Invoice[]
  truth: TruthLine[]
  documents: ContractDocument[]
  inputs: ArmInput[]
}

function assemble(world: WorldFile, invoices: Invoice[], truth: TruthLine[], documents: ContractDocument[]): DataSet {
  const inputs: ArmInput[] = world.contracts.map((c) => ({
    contractId: c.id,
    supplier: world.suppliers.find((s) => s.id === c.supplierId) as Supplier,
    documents: documents.filter((d) => d.id === c.id || d.id.startsWith(`${c.id}-A`)),
    invoices: invoices.filter((i) => i.supplierId === c.supplierId)
  }))
  return { world, invoices, truth, documents, inputs }
}

/** Generate a set in memory from its seed. */
export function buildSet(set: SetName): DataSet {
  const generated = generateWorld(set)
  const documents: ContractDocument[] = []
  const trueReadings: Extraction[] = []
  for (const c of generated.world.contracts) {
    const rendered = renderContract(c, generated.world.suppliers.find((s) => s.id === c.supplierId) as Supplier)
    documents.push(...rendered.documents)
    trueReadings.push(rendered.extraction)
  }
  return assemble({ ...generated.world, trueReadings }, generated.invoices, generated.truth, documents)
}

/** Write a set to data/<set>/, replacing whatever was there. The scale sets are large, so they are written without indentation. */
export function writeSet(set: SetName, data: DataSet): string {
  const json = (value: unknown) => `${data.world.set.startsWith('scale') ? JSON.stringify(value) : JSON.stringify(value, null, 1)}\n`
  const dir = join(DATA_DIR, set)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'contracts'), { recursive: true })
  for (const doc of data.documents) writeFileSync(join(dir, 'contracts', `${doc.id}.txt`), doc.text)
  writeFileSync(join(dir, 'world.json'), json(data.world))
  writeFileSync(join(dir, 'invoices.json'), json({ synthetic: true, set, asOf: data.world.asOf, invoices: data.invoices }))
  writeFileSync(join(dir, 'truth.json'), json({ synthetic: true, set, note: 'Labels from the planting code in src/world.ts. No arm reads this file.', lines: data.truth }))
  return dir
}

/** Read a committed set back from disk. */
export function loadSet(set: SetName): DataSet {
  const dir = join(DATA_DIR, set)
  const world = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')) as WorldFile
  const invoices = (JSON.parse(readFileSync(join(dir, 'invoices.json'), 'utf8')) as { invoices: Invoice[] }).invoices
  const truth = (JSON.parse(readFileSync(join(dir, 'truth.json'), 'utf8')) as { lines: TruthLine[] }).lines
  const amendmentIds = new Set(world.contracts.flatMap((c) => c.amendments.map((a) => a.id)))
  const documents: ContractDocument[] = readdirSync(join(dir, 'contracts'))
    .filter((name) => name.endsWith('.txt'))
    .map((name) => name.slice(0, -4))
    .sort()
    .map((id) => ({ id, role: amendmentIds.has(id) ? 'amendment' : 'contract', text: readFileSync(join(dir, 'contracts', `${id}.txt`), 'utf8') }))
  return assemble(world, invoices, truth, documents)
}
