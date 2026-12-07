/**
 * The two answer shapes the model arms use, as JSON Schema for structured
 * outputs, and the code that turns an answer into the package's own types.
 * The extraction shape is the pipeline's. The audit shape is shared by the
 * single-shot reader and the agent, so both write the same thing.
 */
import { FREIGHT_ITEM, type ArmInput, type DocFact, type Extraction, type Finding, type RawTerm, type TermValues, type Tier } from '../terms.js'

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] })
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })

export const EXTRACTION_SCHEMA = object({
  documents: {
    type: 'array',
    items: object({
      docId: { type: 'string' },
      role: { type: 'string', enum: ['contract', 'amendment'] },
      effectiveDate: { type: 'string' },
      effectiveDateQuote: { type: 'string' },
      expiryDate: nullable({ type: 'string' }),
      expiryDateQuote: nullable({ type: 'string' })
    })
  },
  freight: object({
    position: { type: 'string', enum: ['included', 'billable', 'not_stated'] },
    docId: nullable({ type: 'string' }),
    clauseRef: nullable({ type: 'string' }),
    quote: nullable({ type: 'string' })
  }),
  terms: {
    type: 'array',
    items: object({
      docId: { type: 'string' },
      clauseRef: { type: 'string' },
      itemId: { type: 'string' },
      kind: { type: 'string', enum: ['fixed', 'discount', 'tiered', 'capped'] },
      uom: { type: 'string', enum: ['each', 'case'] },
      caseSize: nullable({ type: 'integer' }),
      price: nullable({ type: 'number' }),
      listPrice: nullable({ type: 'number' }),
      discountPct: nullable({ type: 'number' }),
      tiers: nullable({ type: 'array', items: object({ minQty: { type: 'integer' }, price: { type: 'number' } }) }),
      capPct: nullable({ type: 'number' }),
      quote: { type: 'string' }
    })
  }
})

export const AUDIT_SCHEMA = object({
  overcharges: {
    type: 'array',
    items: object({
      lineId: { type: 'string' },
      claimedDollars: { type: 'number' },
      reason: { type: 'string' },
      docId: { type: 'string' },
      quote: { type: 'string' },
      duplicateOfLineId: nullable({ type: 'string' })
    })
  },
  undetermined: { type: 'array', items: object({ lineId: { type: 'string' }, reason: { type: 'string' } }) }
})

interface RawExtraction {
  documents: DocFact[]
  freight: { position: 'included' | 'billable' | 'not_stated'; docId: string | null; clauseRef: string | null; quote: string | null }
  terms: { docId: string; clauseRef: string; itemId: string; kind: 'fixed' | 'discount' | 'tiered' | 'capped'; uom: 'each' | 'case'; caseSize: number | null; price: number | null; listPrice: number | null; discountPct: number | null; tiers: Tier[] | null; capPct: number | null; quote: string }[]
}

const numberOrUndefined = (x: number | null) => (typeof x === 'number' ? x : undefined)

/** A model's extraction answer as an Extraction. Each term keeps only the values its kind uses. */
export function toExtraction(contractId: string, raw: unknown): Extraction {
  const answer = raw as RawExtraction
  const terms: RawTerm[] = (answer.terms ?? []).map((t) => {
    let values: TermValues = {}
    if (t.kind === 'fixed') values = { price: numberOrUndefined(t.price) }
    if (t.kind === 'discount') values = { listPrice: numberOrUndefined(t.listPrice), discountPct: numberOrUndefined(t.discountPct) }
    if (t.kind === 'tiered') values = { tiers: [...(t.tiers ?? [])].sort((a, b) => a.minQty - b.minQty) }
    if (t.kind === 'capped') values = { price: numberOrUndefined(t.price), capPct: numberOrUndefined(t.capPct) }
    return { docId: t.docId, clauseRef: t.clauseRef, itemId: t.itemId, kind: t.kind, uom: t.uom, caseSize: t.uom === 'case' ? t.caseSize : null, values, quote: t.quote }
  })
  const freight = answer.freight
  if (freight && freight.position !== 'not_stated' && freight.docId && freight.quote) {
    terms.push({ docId: freight.docId, clauseRef: freight.clauseRef ?? '', itemId: FREIGHT_ITEM, kind: 'freight', uom: 'each', caseSize: null, values: { freightIncluded: freight.position === 'included' }, quote: freight.quote })
  }
  return { contractId, documents: answer.documents ?? [], terms }
}

interface RawAudit {
  overcharges: { lineId: string; claimedDollars: number; reason: string; docId: string; quote: string; duplicateOfLineId: string | null }[]
  undetermined: { lineId: string; reason: string }[]
}

export interface AuditFindings {
  findings: Finding[]
  /** Line ids the model reported that are not on the supplier's invoices. */
  unknownLineIds: string[]
}

/** A model's audit answer as findings. One finding per line: a claim outranks an undetermined, and the first claim wins. */
export function toFindings(raw: unknown, input: ArmInput): AuditFindings {
  const answer = raw as RawAudit
  const lines = new Map(input.invoices.flatMap((i) => i.lines.map((l) => [l.id, l] as const)))
  const findings = new Map<string, Finding>()
  const unknownLineIds: string[] = []
  for (const o of answer.overcharges ?? []) {
    const line = lines.get(o.lineId)
    if (!line) {
      unknownLineIds.push(o.lineId)
      continue
    }
    if (findings.has(o.lineId)) continue
    const evidence = o.duplicateOfLineId ? { lineIds: [o.duplicateOfLineId, o.lineId] } : { quote: o.quote, docId: o.docId }
    findings.set(o.lineId, { lineId: o.lineId, type: 'model_claim', expected: null, charged: line.unitPrice, overchargeDollars: Math.max(0, Number(o.claimedDollars) || 0), status: 'flag', note: o.reason, evidence })
  }
  for (const u of answer.undetermined ?? []) {
    const line = lines.get(u.lineId)
    if (!line) {
      unknownLineIds.push(u.lineId)
      continue
    }
    if (findings.has(u.lineId)) continue
    findings.set(u.lineId, { lineId: u.lineId, type: 'no_governing_term', expected: null, charged: line.unitPrice, overchargeDollars: 0, status: 'abstain', reason: 'model_undetermined', note: u.reason, evidence: {} })
  }
  return { findings: [...findings.values()], unknownLineIds }
}

/** The documents as the model arms are shown them. */
export function documentsBlock(input: ArmInput): string {
  return input.documents.map((d) => `<document id="${d.id}">\n${d.text.trim()}\n</document>`).join('\n\n')
}

/** Invoice lines flattened, one JSON object per line, with the invoice id and date on each. */
export function invoiceLinesBlock(input: ArmInput, itemId: string | null = null): string {
  const rows = input.invoices.flatMap((i) => i.lines.filter((l) => itemId === null || l.itemId === itemId).map((l) => JSON.stringify({ lineId: l.id, invoiceId: i.id, date: i.date, itemId: l.itemId, description: l.description, quantity: l.quantity, uom: l.uom, unitPrice: l.unitPrice, extended: l.extended })))
  return rows.join('\n')
}
