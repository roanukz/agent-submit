/**
 * A4: a model rewrites the request into keywords, a category and
 * constraints by structured output, and code filters and ranks with A3.
 *
 * The model is shown the catalog's category names and the typed text and
 * nothing else: no item, no synonym table, no grade. The keywords and the
 * constraints are ranked by A3, floor included, and the category lifts the
 * items that are in it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { callModel, EFFORT, jsonOf, unusable } from '../client.js'
import { PKG_ROOT } from '../world.js'
import { rankWithPolicy, searchWithPolicy } from './a3-policy.js'
import type { Hit, SearchWorld } from './types.js'

export interface Rewrite {
  keywords: string[]
  category: string | null
  must_have: string[]
}

export const REWRITE_MAX_TOKENS = 2000

/** The catalog's category names, in the order they first appear. */
export const categoriesOf = (world: SearchWorld) => [...new Set(world.items.map((item) => item.category))]

export function rewriteSchema(categories: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      keywords: { type: 'array', items: { type: 'string' } },
      category: { anyOf: [{ type: 'string', enum: categories }, { type: 'null' }] },
      must_have: { type: 'array', items: { type: 'string' } }
    },
    required: ['keywords', 'category', 'must_have'],
    additionalProperties: false
  }
}

export const rewritePrompt = () => readFileSync(join(PKG_ROOT, 'prompts', 'rewrite.md'), 'utf8')

/** What the model is sent for one query. */
export const rewriteMessage = (query: string, categories: string[]) => `Categories: ${categories.join('; ')}\n\nThe employee typed: ${query}`

/** A reply in the shape the schema asks for, or null. */
export function readRewrite(value: unknown, categories: string[]): Rewrite | null {
  const raw = value as Partial<Rewrite> | null
  if (!raw || !Array.isArray(raw.keywords) || !Array.isArray(raw.must_have)) return null
  if (!raw.keywords.every((k) => typeof k === 'string') || !raw.must_have.every((k) => typeof k === 'string')) return null
  const category = typeof raw.category === 'string' && categories.includes(raw.category) ? raw.category : null
  return { keywords: raw.keywords, category, must_have: raw.must_have }
}

/** What an item's score is multiplied by when it is in the category the model named. Set on the development queries. */
export const CATEGORY_BOOST = 1.5

/**
 * Rank a rewrite with A3. Each keyword is one name for the product, so each
 * is searched on its own, floor included, and a name A3 finds nothing good
 * for adds nothing. The constraints join every keyword search as ranking
 * words. The text as typed is searched too, the same way, because on the
 * development queries a rewrite sometimes dropped a word that mattered. An
 * item's score is its sum over these searches, times the category boost
 * when it is in the category the model named. A hard category filter
 * removed the right item whenever the model's category was not the
 * catalog's, so the category only lifts.
 */
export function rankRewrite(query: string, rewrite: Rewrite, world: SearchWorld, boost: number = CATEGORY_BOOST): Hit[] {
  const constraints = rewrite.must_have.join(' ')
  const total = new Map<string, number>()
  const add = (gate: string, text: string) => {
    if (searchWithPolicy(gate, world).length === 0) return
    for (const hit of rankWithPolicy(text, world).hits) total.set(hit.id, (total.get(hit.id) ?? 0) + hit.score)
  }
  add(query, query)
  for (const keyword of rewrite.keywords) add(keyword, `${keyword} ${constraints}`)
  const position = new Map(world.items.map((item, index) => [item.id, index]))
  const categoryOf = new Map(world.items.map((item) => [item.id, item.category]))
  return [...total]
    .map(([id, score]) => ({ id, score: rewrite.category !== null && categoryOf.get(id) === rewrite.category ? score * boost : score }))
    .sort((a, b) => b.score - a.score || (position.get(a.id) as number) - (position.get(b.id) as number))
}

export interface RewriteResult {
  /** Null when the model gave no usable answer in two tries. */
  rewrite: Rewrite | null
  hits: Hit[]
  /** Wall-clock for the whole arm: every model call and the ranking. */
  ms: number
  costUsd: number
  calls: number
}

/**
 * One query through A4. An unusable answer is tried once more, and after
 * that the query scores as no result. An API error is thrown, so the cell
 * stops and the query runs again when it resumes.
 */
export async function searchWithRewrite(client: Anthropic, model: string, query: string, world: SearchWorld, phase: string, what: string): Promise<RewriteResult> {
  const categories = categoriesOf(world)
  const started = performance.now()
  let costUsd = 0
  for (let calls = 1; ; calls++) {
    const reply = await callModel(
      client,
      { model, max_tokens: REWRITE_MAX_TOKENS, system: rewritePrompt(), messages: [{ role: 'user', content: rewriteMessage(query, categories) }], output_config: { effort: EFFORT, format: { type: 'json_schema', schema: rewriteSchema(categories) } } },
      phase,
      what
    )
    costUsd += reply.costUsd
    let rewrite: Rewrite | null = null
    try {
      rewrite = readRewrite(jsonOf(reply.message), categories)
    } catch (error) {
      if (!unusable(error)) throw error
    }
    if (rewrite !== null) {
      const hits = rankRewrite(query, rewrite, world)
      return { rewrite, hits, ms: performance.now() - started, costUsd, calls }
    }
    if (calls >= 2) return { rewrite: null, hits: [], ms: performance.now() - started, costUsd, calls }
  }
}
