/**
 * The one-time query writer.
 *
 *   npm run write-queries -w agent-submit-guided-buying
 *
 * Claude Sonnet 5.5 is given a plain-language brief for each intent and
 * writes what an employee would type. Code checks each text mechanically, a
 * second call screens for brand names, and a text that fails is written
 * again with the reason, never with the text. A text that still fails a
 * type-shape check after three tries is kept and flagged; one that fails a
 * hard check is never kept.
 *
 * Nothing here prints a query. The log holds ids, attempt numbers and
 * check codes, so the test split can be written without anyone reading it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { theWorld } from './catalog.js'
import { callModel, EFFORT, jsonOf, makeClient, MODELS, unusable, verifyModels } from './client.js'
import { loadIntents, type GradedIntent, type Split } from './intents.js'
import { briefLines, catalogVocabulary, checkQuery, HARD, kindOf, queriesFileText, queriesPath, readQueryRecords, REASONS, type QueryRecord } from './queries.js'
import { PKG_ROOT, RESULTS_DIR } from './world.js'

export const WRITER_MODEL = MODELS.sonnet
const BATCH = 25
/** A type-shape check is retried up to this many tries, then the text is kept with a flag. */
const SOFT_TRIES = 3
/** A hard check is retried up to this many tries, then the run stops. */
const HARD_TRIES = 6
const WRITER_MAX_TOKENS = 16000

export const LOG_PATH = join(RESULTS_DIR, 'query-writer-log.json')
const prompt = (name: string) => readFileSync(join(PKG_ROOT, 'prompts', name), 'utf8')

interface Pending {
  intent: GradedIntent
  attempts: number
  notes: string[]
}

interface LogEntry {
  id: string
  attempt: number
  codes: string[]
}

const WRITE_SCHEMA = {
  type: 'object',
  properties: { searches: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' }, text: { type: 'string' } }, required: ['n', 'text'], additionalProperties: false } } },
  required: ['searches'],
  additionalProperties: false
}

const SCREEN_SCHEMA = {
  type: 'object',
  properties: { flagged: { type: 'array', items: { type: 'integer' } } },
  required: ['flagged'],
  additionalProperties: false
}

/** The numbered briefs of one batch, each with any note from an earlier rejection. */
function briefsText(batch: Pending[]): string {
  const world = theWorld()
  return batch
    .map((p, index) => {
      const lines = briefLines(p.intent, world)
      if (p.notes.length > 0) lines.push(`note: an earlier search text for this brief was rejected because ${p.notes.join(', and because ')}`)
      return `${index + 1}. ${lines.join('\n   ')}`
    })
    .join('\n\n')
}

/** One structured call, with one more try when the reply cannot be used. */
async function ask<T>(client: Anthropic, system: string, content: string, schema: Record<string, unknown>, what: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const { message } = await callModel(
      client,
      { model: WRITER_MODEL, max_tokens: WRITER_MAX_TOKENS, system, messages: [{ role: 'user', content }], output_config: { effort: EFFORT, format: { type: 'json_schema', schema } } },
      'writer',
      what
    )
    try {
      return jsonOf(message) as T
    } catch (error) {
      if (!unusable(error) || attempt >= 2) throw error
    }
  }
}

/** Write one batch. The texts come back by brief number. */
async function writeBatch(client: Anthropic, batch: Pending[], what: string): Promise<Map<number, string>> {
  const reply = await ask<{ searches: { n: number; text: string }[] }>(client, prompt('query-writer.md'), briefsText(batch), WRITE_SCHEMA, what)
  return new Map(reply.searches.map((s) => [s.n, s.text]))
}

/** The phrase a brief told the writer to use, which the brand screen must not flag. */
function allowedPhrase(intent: GradedIntent): string | null {
  const kind = kindOf(intent)
  if (kind === 'everyday') return intent.everyday as string
  if (kind === 'listing' || kind === 'need' || kind === 'browse') return null
  if (kind === 'other') return intent.absent as string
  if (kind === 'bare') return intent.bare as string
  return theWorld().families.find((f) => f.key === intent.family)?.term ?? null
}

/** Ask the screen which of these texts name a brand. Returns the positions flagged. */
async function screenBatch(client: Anthropic, items: { intent: GradedIntent; text: string }[], what: string): Promise<Set<number>> {
  if (items.length === 0) return new Set()
  const listed = items.map((item, index) => `${index + 1}. ${item.text}${allowedPhrase(item.intent) ? `\n   allowed phrase: ${allowedPhrase(item.intent)}` : ''}`).join('\n')
  const reply = await ask<{ flagged: number[] }>(client, prompt('brand-screen.md'), listed, SCREEN_SCHEMA, what)
  return new Set(reply.flagged.map((n) => n - 1))
}

function tally(codes: string[]): string {
  const counts = new Map<string, number>()
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1)
  return [...counts].map(([code, n]) => `${code} ${n}`).join(', ')
}

async function writeSplit(client: Anthropic, split: Split, log: LogEntry[]): Promise<string[]> {
  const world = theWorld()
  const vocabulary = catalogVocabulary(world)
  const records: QueryRecord[] = readQueryRecords(split)
  const done = new Set(records.map((r) => r.id))
  const pending: Pending[] = loadIntents().filter((i) => i.split === split && !done.has(i.id)).map((intent) => ({ intent, attempts: 0, notes: [] }))
  const failed: string[] = []
  let round = 0
  while (pending.length > 0) {
    round++
    const batch = pending.splice(0, BATCH)
    const texts = await writeBatch(client, batch, `${split} batch ${round}`)
    const written = batch.map((p, index) => ({ pending: p, text: (texts.get(index + 1) ?? '').trim(), codes: [] as string[] }))
    for (const w of written) w.codes = texts.has(written.indexOf(w) + 1) ? checkQuery(w.pending.intent, w.text, world, vocabulary) : ['missing']
    // Only a text that passed every hard check is shown to the brand screen.
    const clean = written.filter((w) => !w.codes.some((code) => HARD.has(code)))
    const flagged = await screenBatch(client, clean.map((w) => ({ intent: w.pending.intent, text: w.text })), `${split} screen ${round}`)
    clean.forEach((w, index) => {
      if (flagged.has(index)) w.codes.push('brand')
    })
    let accepted = 0
    for (const w of written) {
      const p = w.pending
      p.attempts++
      log.push({ id: p.intent.id, attempt: p.attempts, codes: w.codes })
      const hard = w.codes.filter((code) => HARD.has(code))
      const soft = w.codes.filter((code) => !HARD.has(code))
      if (hard.length === 0 && (soft.length === 0 || p.attempts >= SOFT_TRIES)) {
        records.push({ id: p.intent.id, text: w.text, attempts: p.attempts, ...(soft.length > 0 ? { flags: soft } : {}) })
        accepted++
      } else if (p.attempts >= HARD_TRIES) {
        failed.push(p.intent.id)
      } else {
        p.notes = w.codes.map((code) => REASONS[code] ?? code)
        pending.push(p)
      }
    }
    writeFileSync(queriesPath(split), queriesFileText(split, WRITER_MODEL, records))
    writeFileSync(LOG_PATH, `${JSON.stringify({ model: WRITER_MODEL, softTries: SOFT_TRIES, hardTries: HARD_TRIES, entries: log }, null, 1)}\n`)
    const rejected = written.flatMap((w) => w.codes)
    console.log(`${split} batch ${round}: ${batch.length} written, ${accepted} kept${rejected.length > 0 ? `, checks raised: ${tally(rejected)}` : ''}`)
  }
  console.log(`${split}: ${records.length} queries, ${records.filter((r) => r.flags).length} kept with a flag, ${failed.length} failed`)
  return failed
}

async function main(): Promise<void> {
  const client = makeClient()
  await verifyModels(client, [MODELS.sonnet, MODELS.haiku])
  mkdirSync(RESULTS_DIR, { recursive: true })
  // A restart keeps the lines an earlier run logged.
  const log: LogEntry[] = existsSync(LOG_PATH) ? (JSON.parse(readFileSync(LOG_PATH, 'utf8')) as { entries: LogEntry[] }).entries : []
  const failed = [...(await writeSplit(client, 'dev', log)), ...(await writeSplit(client, 'test', log))]
  if (failed.length > 0) throw new Error(`These intents have no usable query after ${HARD_TRIES} tries: ${failed.join(', ')}`)
}

if (process.argv[1]?.endsWith('write-queries.ts')) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
