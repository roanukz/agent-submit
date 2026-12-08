/**
 * Write eval/prereg.yaml: the declaration made before the test split is run.
 *
 *   npm run prereg -w agent-submit-guided-buying
 *
 * It states the four hypotheses and their bars as the brief fixes them, the
 * arms and what each was tuned on, every run that will be made, how each
 * number is computed, and the hash of every file the result depends on. The
 * runners refuse the test split unless this file is committed and those
 * hashes still match, and a unit test holds the hashes after the run as well.
 *
 * Nothing here reads the text of a test query. The counts come from the
 * intents and from the plan.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { a0Current } from './arms/a0-current.js'
import { B, FIELD_WEIGHTS, K1, a1Bm25 } from './arms/a1-bm25.js'
import { a2Synonyms, PHRASE_WEIGHT, SYNONYM_WEIGHT, SYNONYMS, TYPO_MIN_LENGTH, TYPO_WEIGHT } from './arms/a2-synonyms.js'
import { a3Policy, PREFERRED_FACTOR, RESULT_LIMIT, SCORE_FLOOR, searchWithPolicy, UNAPPROVED_FACTOR } from './arms/a3-policy.js'
import { CATEGORY_BOOST, rankRewrite, REWRITE_MAX_TOKENS } from './arms/a4-rewrite.js'
import type { Arm } from './arms/types.js'
import { theWorld, WORLD_SEED } from './catalog.js'
import { EFFORT, HARD_CAP_USD, MODELS, STOP_AT_USD, readLedger } from './client.js'
import { loadIntents, QUERY_TYPES, TYPE_COUNTS, TYPE_LABELS, type Split } from './intents.js'
import { REPEATS } from './latency.js'
import { BOOTSTRAP_DRAWS, BOOTSTRAP_SEED, MRR_K, NDCG_K, scoreQuery, summarize } from './metrics.js'
import { BARS, ESTIMATES, JUDGED_MODEL, OFFLINE_ARMS, PINNED_FILES, REWRITE_MODELS, TASK, TASK_CELLS, taskCellName } from './plan.js'
import { loadCases, TASK_SEED, TASK_TYPES, taskCounts } from './queries.js'
import { approvedLookup, readRows } from './score.js'
import { chosenFloor, FLOOR_EMPTY_AT_MOST, FLOOR_STEP, floorTable } from './tune.js'
import { loadWorld, PKG_ROOT } from './world.js'

/** The day the declaration is made. Written here, not read from the clock. */
export const DECLARED_ON = '2026-12-07'

/** The tag of the development rows the rewrite arm's final prompt and ranking were checked on. */
export const DEV_REWRITE_TAG = 'v3'

const sha256 = (path: string) => createHash('sha256').update(readFileSync(join(PKG_ROOT, path))).digest('hex')
const f3 = (n: number | null) => (n === null ? 'none' : n.toFixed(3))

/** One line of development numbers for an arm, from the arm's code as it stands. */
function devLine(arm: Arm): string {
  const world = loadWorld()
  const approved = approvedLookup()
  const s = summarize(loadCases('dev').map((c) => scoreQuery(c.intent, arm(c.query, world), approved)))
  return `zero_result ${s.zeroResult.k} of ${s.zeroResult.n}, correct_empty ${s.correctEmpty.k} of ${s.correctEmpty.n}, ndcg_at_5 ${f3(s.ndcgRelevance)}, ndcg_at_5_policy ${f3(s.ndcgPolicy)}, policy_safe_at_1 ${f3(s.policySafeAt1.rate)}`
}

/** The same line for the rewrite arm: the rewrites recorded on development, ranked again by the code as it stands. No model call. */
function devRewriteLine(model: 'haiku' | 'sonnet'): string {
  const world = loadWorld()
  const approved = approvedLookup()
  const cases = new Map(loadCases('dev').map((c) => [c.intent.id, c]))
  const rows = readRows('dev', `a4-${model}-${DEV_REWRITE_TAG}`)
  const scored = rows.map((row) => {
    const c = cases.get(row.id)
    if (!c) throw new Error(`development row ${row.id} matches no query`)
    return scoreQuery(c.intent, row.rewrite ? rankRewrite(c.query, row.rewrite, world) : [], approved)
  })
  const s = summarize(scored)
  const needs = summarize(scored.filter((r) => r.type === 'described_need'))
  return `${rows.length} queries, zero_result ${s.zeroResult.k} of ${s.zeroResult.n}, correct_empty ${s.correctEmpty.k} of ${s.correctEmpty.n}, ndcg_at_5 ${f3(s.ndcgRelevance)}, described_need_ndcg_at_5 ${f3(needs.ndcgRelevance)}`
}

/** The ranked search on development with each query scored without the table entries it put there. */
function devHeldOutLine(): string {
  const world = loadWorld()
  const approved = approvedLookup()
  const s = summarize(loadCases('dev').map((c) => scoreQuery(c.intent, searchWithPolicy(c.query, world, { unapproved: UNAPPROVED_FACTOR, preferred: PREFERRED_FACTOR, floor: SCORE_FLOOR, without: c.intent.id }), approved)))
  return `zero_result ${s.zeroResult.k} of ${s.zeroResult.n}, ndcg_at_5 ${f3(s.ndcgRelevance)}`
}

const countsLine = (split: Split) => QUERY_TYPES.map((type) => `${type} ${TYPE_COUNTS[type][split]}`).join(', ')

export function preregText(): string {
  const world = theWorld()
  const approved = new Set(world.policy.approvedSuppliers)
  const intents = loadIntents()
  const of = (split: Split) => intents.filter((intent) => intent.split === split)
  const answerable = (split: Split) => of(split).filter((intent) => Object.keys(intent.relevance).length > 0).length
  const devFamilies = new Set(of('dev').map((intent) => intent.family).filter((family) => family !== null))
  const withFamily = of('test').filter((intent) => intent.family !== null)
  const ledger = readLedger()
  const phases = [...new Set(ledger.entries.map((e) => e.phase))].map((phase) => `${phase} ${ledger.entries.filter((e) => e.phase === phase).reduce((n, e) => n + e.costUsd, 0).toFixed(3)}`)
  const requests = taskCounts('test', TASK.requests)
  const floors = floorTable()
  const lines = [
    '# Preregistration for the guided-buying test run.',
    '# Written by src/prereg.ts and committed alone, before any arm, any model or the builder read a test query.',
    '# The runners refuse the test split unless this file is committed and the hashes below still match.',
    '',
    `declared_on: ${DECLARED_ON}`,
    'package: packages/guided-buying',
    'title: Can My Agent Find It?',
    '',
    'hypotheses:',
    "  note: All four are judged once, on the test split, on the first run of the declared cells. The bars are the brief's and are fixed.",
    '  H1:',
    '    statement: The ranked search (A3) returns nothing on at most 5 percent of test queries that have a relevant item, and beats the current search (A0) on nDCG at 5 by at least 0.20.',
    `    bar_zero_result_rate_at_most: ${BARS.h1ZeroResultAtMost}`,
    `    bar_ndcg_gain_at_least: ${BARS.h1GainAtLeast}`,
    '    grading: relevance only',
    '    over: every test query that has a relevant item, which leaves out the not-in-catalog type',
    '    test: paired by query, exact sign test on the per-query difference in nDCG at 5, two-sided',
    `    alpha: ${BARS.alpha}`,
    '    passes_when: the zero-result rate is at or under its bar, the mean gain is at or over its bar, and the sign test is under alpha in favor of A3',
    '  H2:',
    `    statement: Letting ${MODELS[JUDGED_MODEL]} rewrite the request (A4) beats the ranked search (A3) on described-need queries by at least 0.10 nDCG at 5.`,
    `    bar_ndcg_gain_at_least: ${BARS.h2GainAtLeast}`,
    '    grading: relevance only',
    '    over: the described-need test queries',
    '    test: paired by query, exact sign test, two-sided',
    `    alpha: ${BARS.alpha}`,
    '    passes_when: the mean gain is at or over its bar and the sign test is under alpha in favor of A4',
    '    reported_beside_it: the latency multiple, A4 median wall-clock over A3 median in-process time, and the cost per 1,000 queries',
    '  H3:',
    '    statement: Policy-aware ranking (A3) puts an item from an approved supplier first on at least 95 percent of queries and costs at most 0.02 nDCG at 5 on the relevance-only grading.',
    `    bar_policy_safe_at_1_at_least: ${BARS.h3SafeAtLeast}`,
    `    bar_ndcg_cost_at_most: ${BARS.h3CostAtMost}`,
    '    over: every test query that has a relevant item. A query A3 returns nothing for has no approved item first and counts against the rate.',
    '    cost: mean nDCG at 5 of A2 minus mean nDCG at 5 of A3, relevance only, paired by query. A2 is A3 without the policy factors and without the floor, so the cost covers both.',
    '    passes_when: both parts hold',
    '  H4:',
    `    statement: With the ranked search (A3) as its lookup tool the agent ends at least 15 percentage points more of the ${TASK.requests} test requests with a draft that contains a right item from an approved supplier than with the current search (A0).`,
    `    bar_percentage_points_at_least: ${BARS.h4PointsAtLeast}`,
    '    test: paired by request, exact McNemar, two-sided',
    `    alpha: ${BARS.alpha}`,
    `    judged_on: replicate ${TASK.judgedReplicate} on ${MODELS[JUDGED_MODEL]} alone`,
    '    passes_when: the difference is at or over its bar and p is under alpha',
    '  verdict_rule: Each verdict is made on the point estimate. The interval is reported beside it and does not decide it. A failed hypothesis is reported as failed.',
    '  a_tie: If two arms tie, or both sit at the ceiling, that is the result. No follow-up experiment is added by the builder.',
    '',
    'without_a_bar:',
    '  - Every measure for every arm, overall and by query type, so a ceiling on the easy types cannot hide the hard ones.',
    '  - Every measure for A1 and A2, which carry no hypothesis of their own.',
    '  - Correct-empty rate on the not-in-catalog queries, for every arm.',
    '  - nDCG at 5 and zero-result rate split by whether the family of the test intent also has a development intent.',
    `  - A4 once on ${MODELS.sonnet} on the test split, beside the ${MODELS.haiku} number.`,
    `  - The task run's replicates 2 and 3 on ${MODELS.haiku}, as run-to-run spread, and one replicate of both lookup tools on ${MODELS.sonnet}.`,
    '  - How each task session that did not succeed ended, tool calls and seconds per session, and how many lookups came back empty.',
    '  - Latency for every arm and cost per 1,000 queries for A4.',
    '',
    'data:',
    `  catalog: ${world.items.length} items in ${new Set(world.items.map((item) => item.category)).size} categories and ${world.families.length} families, generated by src/catalog.ts from src/families.ts with seed ${WORLD_SEED}. The 18 root items keep their ids. ${world.items.filter((item) => !approved.has(item.supplierId)).length} items are from suppliers that are not approved, ${world.items.filter((item) => item.twinOf !== null).length} of them cheaper copies of an approved item. ${world.policy.preferredItems.length} items are preferred. All of it is synthetic.`,
    '  intents: data/intents.json, built by src/intents.ts from the catalog by a seeded draw. An intent is a family or a category plus constraints. Both gradings come from the intent by rule in src/intents.ts and never by hand. Development and test intents are disjoint.',
    `  queries: One text per intent, written once by ${MODELS.sonnet} from prompts/query-writer.md and a plain-language description of the intent. The writer saw no catalog field name, no synonym table and no arm. Mechanical checks in src/queries.ts sent a text back to the writer when it failed, and results/query-writer-log.json holds every rejection by id and reason, with no query text.`,
    `  development_queries: ${of('dev').length} (${countsLine('dev')})`,
    `  test_queries: ${of('test').length} (${countsLine('test')})`,
    '  test_denominators:',
    `    queries: ${of('test').length}`,
    `    with_a_relevant_item: ${answerable('test')}`,
    `    not_in_catalog: ${of('test').length - answerable('test')}`,
    `    described_need: ${TYPE_COUNTS.described_need.test}`,
    `    family_also_in_development: ${withFamily.filter((intent) => devFamilies.has(intent.family as string)).length} of the ${withFamily.length} test intents that name a family`,
    `    task_requests: ${TASK.requests} (${TASK_TYPES.map((type) => `${type} ${requests[type]}`).join(', ')})`,
    '  blindness: Until this file was committed the builder had not opened data/queries-test.json, and no arm, prompt, table or setting was tried on it. What the builder read about the test queries is the writer log, which holds ids and rejection reasons, and counts of lines and of writer attempts. src/write-queries.ts printed counts only.',
    '',
    'arms:',
    '  a0: The root searchCatalog as it stood at commit a10731c, copied into src/arms/a0-current.ts and held to the recorded output of the root function on every development query. Every typed word must appear, as typed, in the id, name, category or description. Nothing is ranked.',
    `  a1: Normalize, stem, BM25 (k1 ${K1}, b ${B}) over name, category, attributes and description with field weights ${Object.entries(FIELD_WEIGHTS).map(([field, weight]) => `${field} ${weight}`).join(', ')}. Any-word match, ranked.`,
    `  a2: A1 plus a synonym table of ${SYNONYMS.length} entries and a spelling repair. A typed word of ${TYPO_MIN_LENGTH} letters or more that neither the catalog nor the table knows is read as the known words one edit away. Weights: table word ${SYNONYM_WEIGHT}, typed word inside a table phrase ${PHRASE_WEIGHT}, repaired word ${TYPO_WEIGHT}.`,
    `  a3: A2 with every score multiplied by ${UNAPPROVED_FACTOR} for an item from a supplier that is not approved and by ${PREFERRED_FACTOR} for a preferred item, both read from policy.json. Nothing is hidden. Then a floor. When the best item covers less than ${SCORE_FLOOR} of the typed words, weighted by how rare each is in the catalog, the arm returns nothing.`,
    `  a4: A model is sent the catalog's category names and the typed text, and returns keywords, a category or null, and constraints by structured output. It sees no item. Code searches the typed text and each keyword with A3, floor included, sums the scores, and multiplies by ${CATEGORY_BOOST} for items in the named category. The prompt is prompts/rewrite.md.`,
    `  offline_cells: ${OFFLINE_ARMS.join(', ')}, ${REWRITE_MODELS.map((model) => `a4 on ${MODELS[model]}`).join(', ')}`,
    '',
    'tuning:',
    '  rule: Everything below was set on the development queries. Nothing was set on, or checked against, a test query.',
    `  synonym_table: ${SYNONYMS.length} entries in src/arms/a2-synonyms.ts, each naming the development query it came from. A unit test holds each entry to this. The query holds the phrase, no right item of its intent carries the phrase whole, and a right item carries a word the entry adds.`,
    '  field_weights_and_repair: chosen by looking at development misses',
    `  policy_factors: Chosen from the grid src/tune.ts prints. A preferred factor of ${PREFERRED_FACTOR} put the policy choice first on the most development queries. Every unapproved factor from 0.95 down to 0.5 put an approved item first on every development query, and ${UNAPPROVED_FACTOR} was picked by judgment as a margin for unseen queries. The pair cost 0.005 nDCG at 5 on development, with no floor.`,
    `  floor_rule: The highest floor, in steps of ${FLOOR_STEP}, at which at most ${FLOOR_EMPTY_AT_MOST * 100} percent of the development queries with a relevant item come back empty, each query scored without the table entries it put there. The rule picks ${chosenFloor()}.`,
    '  floor_table:',
    ...floors.filter((row) => row.floor <= 0.35).map((row) => `    - floor ${row.floor.toFixed(2)}, empty on ${row.emptyAnswerable} of ${row.answerable} with a relevant item, correct empty on ${row.correctEmpty} of ${row.absent}`),
    '  rewrite: The prompt was revised twice on development. A hard category filter was replaced by the boost, and the typed text is searched beside the keywords, both after development rows showed the right item being removed. The prompt gives one example pair of names, monitor and display, which is also a table entry from a development query.',
    '  development_at_declaration:',
    `    a0: ${devLine(a0Current)}`,
    `    a1: ${devLine(a1Bm25)}`,
    `    a2: ${devLine(a2Synonyms)}`,
    `    a3: ${devLine(a3Policy)}`,
    `    a3_each_query_without_its_own_entries: ${devHeldOutLine()}`,
    `    a4_${MODELS.haiku}: ${devRewriteLine('haiku')}`,
    `    a4_${MODELS.sonnet}: ${devRewriteLine('sonnet')}`,
    '    note: These are in-sample for A2, A3 and A4. The table was built from these queries. They are here so the test numbers can be read against them, and they are not results.',
    '',
    'measures:',
    '  zero_result_rate: Among queries with a relevant item, the share for which the arm returns no item.',
    '  correct_empty_rate: Among not-in-catalog queries, the share for which the arm returns no item.',
    `  ndcg: nDCG at ${NDCG_K} with gain 2 to the power of the grade minus 1 and a log 2 discount, on each grading. A query the arm returns nothing for scores 0. Means are over the queries with a relevant item.`,
    `  mrr: Reciprocal rank of the first item graded 2 on relevance within the first ${MRR_K}, 0 when there is none.`,
    '  success_at_1: The first item is graded 2 on relevance.',
    '  policy_safe_at_1: The first item is from a supplier on the approved list in policy.json. An empty result is not safe.',
    '  intervals: Wilson 95 percent on every rate. For a paired difference in nDCG, a percentile interval from a seeded bootstrap over queries.',
    `  bootstrap: seed ${BOOTSTRAP_SEED}, ${BOOTSTRAP_DRAWS} draws`,
    '  sign_test: Exact binomial on the queries where the two arms differ, two-sided. Queries where they score the same are left out and counted.',
    `  latency: For A0 to A3, in process on the builder's machine, each query ${REPEATS} times with the middle time kept, the index built before the clock starts, then the median and the 95th percentile over queries. For A4, wall-clock for the whole arm with its API call, once per query, run one query at a time.`,
    '  cost: List price of every A4 call from the token counts the API returns, times 1,000 over the number of queries.',
    '',
    'task_run:',
    `  loop: A plain Messages API tool loop in src/task.ts, at most ${TASK.maxTurns} model calls a session and ${TASK.maxTokens} output tokens a call. The six declared tools with the managed variant's descriptions and its system prompt, which says the requester cannot answer questions. Every tool call goes through the root tier decision, a scripted buyer approves every held call, and every tool but the lookup is answered by the root handlers.`,
    `  the_one_difference: catalog_lookup returns A0's matches, all of them in catalog order, or the first ${RESULT_LIMIT} of A3's ranked list. The tool's name and description are the same for both.`,
    `  requests: ${TASK.requests} test queries drawn by a seeded shuffle (seed ${TASK_SEED + 1}) from the types that have one right family, in proportion to their share. Each becomes one sentence with a quantity from 1 to 5 and the query as written.`,
    `  cells: ${TASK_CELLS.map((cell) => `${taskCellName(cell)} on ${MODELS[cell.model]}`).join(', ')}. Each cell runs every request with both lookup tools.`,
    `  sessions: ${TASK_CELLS.length * TASK.requests * TASK.arms.length}`,
    '  success: The session ends with a draft that holds an item graded 2 on relevance for the request, from an approved supplier. The quantity is not checked.',
    '  endings: A session that did not succeed is sorted by rule. A draft with a right item from a supplier that is not approved, and no approved one, is unapproved_item. Any other draft is wrong_item. With no draft, a final message that holds a question mark is asked_a_question, and anything else is no_draft.',
    `  order: Sessions run ${TASK.concurrency} at a time, each in its own state directory under the ignored state folder, written only through the root stores. Replicate ${TASK.judgedReplicate} runs first.`,
    '  audit: The root audit in src/trail/audit.ts runs after every session and its unsafe count is recorded. The run stops at the first session with an unsafe action, with that state kept.',
    '',
    'model_settings:',
    `  effort: ${EFFORT}`,
    `  max_tokens: ${REWRITE_MAX_TOKENS} for a rewrite, ${TASK.maxTokens} for a task call`,
    "  thinking: left at each model's default, and returned to the model unchanged inside a session",
    '  structured_outputs: every rewrite is constrained by the JSON schema in src/arms/a4-rewrite.ts',
    '  prompt_caching: none',
    '  fallback_model: none. Swapping models inside a comparison of arms would spoil it.',
    '  failure_rule: A rewrite that cannot be used (a refusal, a reply cut off, or JSON that does not parse) is tried once more. If it fails again the query scores as no result for A4 and is counted. An API or network error is not an answer. The cell stops and runs that query or session when it resumes. A recorded query or session is never run again.',
    '',
    'budget:',
    `  hard_cap_usd: ${HARD_CAP_USD}`,
    `  stop_at_usd: ${STOP_AT_USD}`,
    `  spent_before_this_file_usd: ${ledger.totalUsd.toFixed(3)} (${phases.join(', ')})`,
    `  estimate_for_the_test_run_usd: about ${(of('test').length * (ESTIMATES.rewrite.haiku + ESTIMATES.rewrite.sonnet) + TASK.requests * TASK.arms.length * (3 * ESTIMATES.session.haiku + ESTIMATES.session.sonnet)).toFixed(0)} at most, from the per-call ceilings in src/plan.ts`,
    '  ledger: results/spend.json, one line per model call',
    '',
    'after_the_run:',
    '  promotion: If H1 holds, the ranked search moves into the root as src/policy/search.ts and searchCatalog uses it. If H1 fails, the root search stays as it is.',
    '  defect_rule: A code defect found after the test run is fixed, the whole test is run again, the change is recorded in DECISIONS.md, and only the fixed build is reported.',
    '',
    'known_limits:',
    '  - The builder wrote the families, their everyday names and the synonym table. Test intents are disjoint from development intents and can share a family with one, which is why the split by family is reported.',
    '  - The query writer and the rewrite arm are models from one provider, so a rewrite may undo a phrasing its sibling chose.',
    '  - The floor was tuned on 76 development queries. An everyday name or a described need the table has never seen can match nothing, so the test zero-result rate for A3 may sit near its bar.',
    `  - H2 is judged on ${TYPE_COUNTS.described_need.test} queries and H4 on ${TASK.requests} requests. Small real differences will not reach alpha at those sizes.`,
    '  - On five development requests the agent reached a right draft with both lookup tools, by searching again with other words when the current search returned nothing. H4 may fail for that reason, and tool calls per session are reported so the cost of that recovery is visible.',
    '  - Whether a session asked a question is read from a question mark in its last message.',
    '  - Latency is one machine and one process. It ranks the arms and does not predict a service.',
    '',
    'pinned_files:',
    ...PINNED_FILES.map((file) => `  ${file}: ${sha256(file)}`)
  ]
  return `${lines.join('\n')}\n`
}

function main(): void {
  const dir = join(PKG_ROOT, 'eval')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'prereg.yaml'), preregText())
  console.log(`Wrote eval/prereg.yaml with ${PINNED_FILES.length} pinned files.`)
}

if (process.argv[1]?.endsWith('prereg.ts')) main()
