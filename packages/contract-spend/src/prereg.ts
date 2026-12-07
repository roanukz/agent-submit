/**
 * Write eval/prereg.yaml: the declaration made before the test set is run.
 *
 *   npm run --workspace packages/contract-spend prereg
 *
 * It states the four hypotheses and their bars as the brief fixes them, the
 * arms, the models, the replicates and the ladder, the seeds, the scorer's
 * definitions and the hash of every file the result depends on. The runner
 * refuses the test set unless this file is committed and those hashes still
 * match, and a unit test holds the hashes after the run as well.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_TURNS } from './arms/agent.js'
import { EFFORT, HARD_CAP_USD, MAX_TOKENS, MODELS, STOP_AT_USD, readLedger } from './client.js'
import { PKG_ROOT, loadSet } from './data.js'
import { BARS } from './hypotheses.js'
import { JUDGED_MODEL, JUDGED_REPLICATE, LADDER, MODEL_ARMS, PINNED_FILES, REPLICATES } from './plan.js'
import { BOOTSTRAP_DRAWS, BOOTSTRAP_SEED } from './score.js'
import { AS_OF } from './terms.js'
import { HELD_OUT_SHARE, SETS } from './world.js'

/** The day the declaration is made. Written here, not read from the clock. */
export const DECLARED_ON = '2026-12-07'

const sha256 = (path: string) => createHash('sha256').update(readFileSync(join(PKG_ROOT, path))).digest('hex')

export function preregText(): string {
  const test = loadSet('test')
  const count = (pred: (t: (typeof test.truth)[number]) => boolean) => test.truth.filter(pred).length
  const dollars = (pred: (t: (typeof test.truth)[number]) => boolean) => test.truth.filter(pred).reduce((n, t) => n + t.dollars, 0).toFixed(2)
  const spent = readLedger().totalUsd
  const lines = [
    '# Preregistration for the contract-spend test run.',
    '# Written by src/prereg.ts and committed alone, before any model saw the test set.',
    '# The runner refuses the test set unless this file is committed and the hashes below still match.',
    '',
    `declared_on: ${DECLARED_ON}`,
    'package: packages/contract-spend',
    'title: Did We Pay What We Negotiated?',
    '',
    'hypotheses:',
    '  note: All four are judged on the held-out test set, on the pipeline with extraction on the judged model, on the judged replicate, and on nothing else. The bars are the brief\'s and are fixed.',
    '  H1:',
    '    statement: The pipeline recovers at least 90 percent of planted overcharge dollars, and falsely flags at most 2 percent of lines that are clean or decoys.',
    `    bar_dollar_recall_at_least: ${BARS.h1DollarRecall}`,
    `    bar_false_flag_rate_at_most: ${BARS.h1FalseFlagRate}`,
    '    passes_when: both parts hold',
    '  H2:',
    '    statement: On the same contracts and the same model, the pipeline catches more planted overcharges than a single-shot reader that is handed the contract and the invoice lines and asked for the overcharges.',
    '    test: paired by planted overcharge, exact McNemar, two-sided',
    `    alpha: ${BARS.h2Alpha}`,
    '    passes_when: the pipeline alone catches more overcharges than the single-shot reader alone catches, and p is below alpha',
    '  H3:',
    '    statement: On invoice lines whose contract is silent, contradictory or expired, the pipeline claims zero dollars on at least 95 percent of them.',
    `    bar_share_at_least: ${BARS.h3ZeroClaimed}`,
    '  H4:',
    '    statement: For overcharges governed by a phrasing family that appears only in the test set, dollar recall is at least 80 percent.',
    `    bar_dollar_recall_at_least: ${BARS.h4TestOnlyDollarRecall}`,
    '  verdict_rule: Each verdict is made on the point estimate. The interval is reported beside it and does not decide it. A failed hypothesis is reported as failed.',
    '',
    'judged_on:',
    '  set: test',
    `  model: ${MODELS[JUDGED_MODEL]}`,
    `  replicate: ${JUDGED_REPLICATE}`,
    '',
    'data:',
    `  as_of_date: ${AS_OF}`,
    `  dev: { seed: ${SETS.dev.seed}, contracts: ${SETS.dev.contracts}, contracts_with_a_planted_gap: ${SETS.dev.gaps.length} }`,
    `  test: { seed: ${SETS.test.seed}, contracts: ${SETS.test.contracts}, contracts_with_a_planted_gap: ${SETS.test.gaps.length} }`,
    `  test_only_phrasing_share_by_design: ${HELD_OUT_SHARE}`,
    '  test_denominators:',
    `    invoice_lines: ${test.truth.length}`,
    `    planted_overcharges: ${count((t) => t.label === 'overcharge')}`,
    `    planted_overcharge_dollars: ${dollars((t) => t.label === 'overcharge')}`,
    `    clean_lines: ${count((t) => t.label === 'clean')}`,
    `    decoy_lines: ${count((t) => t.label === 'decoy')}`,
    `    gap_lines: ${count((t) => t.label === 'gap')}`,
    `    overcharges_under_test_only_phrasing: ${count((t) => t.label === 'overcharge' && t.heldOutFamily)}`,
    `    overcharge_dollars_under_test_only_phrasing: ${dollars((t) => t.label === 'overcharge' && t.heldOutFamily)}`,
    '  truth: Labels come from the planting code in src/world.ts alone. A unit test holds the ceiling arm equal to the truth on both sets.',
    '',
    'arms:',
    '  floor: Flags a line whose unit price is above the item list price. No model.',
    '  ceiling: The evidence, graph and reconcile code given the true terms. No model.',
    '  singleshot: One call per contract with the documents and the invoice lines. The model returns overcharges with claimed dollars, a reason and a quote, and the lines it cannot determine.',
    `  agent: The same model in a tool loop of at most ${MAX_TURNS} turns per contract, with tools to read a document, list invoice lines and do arithmetic. Same answer shape as the single-shot reader.`,
    '  pipeline: One extraction call per contract (contract plus amendments), then the evidence validator, the graph and the reconcile engine.',
    '',
    'model_settings:',
    `  effort: ${EFFORT}`,
    `  max_tokens: ${MAX_TOKENS}`,
    '  thinking: left at each model\'s default, which is adaptive',
    '  structured_outputs: every answer is constrained by a JSON schema from src/arms/schemas.ts',
    '  fallback_model: none. A refusal is a failed call. Swapping models inside a model comparison would spoil it.',
    '  failure_rule: A contract whose answer is unusable (a refusal, a reply cut off at the token limit, invalid JSON, or an agent with no answer in its turns) is tried once more. If it fails again it scores as no findings for that arm. An API or network error is not an answer. The cell stops and runs that contract when it resumes.',
    '',
    'runs:',
    `  replicates: Each model arm (${MODEL_ARMS.join(', ')}) runs ${REPLICATES.length} times on the test set on ${MODELS[JUDGED_MODEL]}. The hypotheses are judged on replicate ${JUDGED_REPLICATE} alone. Replicates 2 and 3 are reported beside it as the run-to-run spread, lowest and highest, and never replace it.`,
    `  ladder: One replicate each, reported without a bar. ${LADDER.map((c) => `${c.arm} on ${MODELS[c.model]}`).join('; ')}. The question is whether a stronger model reading everything closes the gap to the pipeline, and at what cost per contract.`,
    '  order: Replicate 1 of all three arms first, then replicates 2 and 3, then the ladder with the most expensive model last.',
    '  once: A recorded cell is never run again. An interrupted cell resumes with the contracts it had not reached.',
    '',
    'tuning:',
    '  rule: Prompts were tuned on the dev set only. No model arm was run on the test set before this declaration.',
    '  what_changed_on_dev: The extraction prompt was revised twice, both times to make quotes verbatim and whole. The single-shot and agent prompts were not changed after their first dev run.',
    `  spend_before_declaration_usd: ${spent.toFixed(2)}`,
    '  known_limit: The person who wrote the prompts also wrote the test-only phrasing templates. The test-only families were held out of every dev run, not out of the author\'s knowledge.',
    '',
    'scoring:',
    '  caught: A planted overcharge is caught when the arm flags its line id.',
    '  dollars_credited: The smaller of the claimed and the true overcharge on a caught line.',
    '  phantom_dollars: Anything claimed above the truth, reported separately. On a line that is not an overcharge the whole claim is phantom.',
    '  false_flag: A flag on a clean line or a decoy. Decoys are also reported on their own.',
    '  gap_line_passes: The arm claims zero dollars on it.',
    '  quote_check_for_model_only_arms: The share of their cited quotes that pass the substring check in src/evidence.ts. Findings are not dropped on it, since those arms have no validator.',
    '  intervals_on_rates: Wilson, 95 percent',
    `  intervals_on_dollar_recall: Dollar recall is a ratio of sums and not a rate, so Wilson does not apply. Percentile bootstrap over contracts, ${BOOTSTRAP_DRAWS} draws, seed ${BOOTSTRAP_SEED}.`,
    '  paired_tests: Exact McNemar, two-sided, for the pipeline against the single-shot reader (H2) and for the agent against the pipeline (no bar).',
    '  breakdowns: By overcharge type, and by phrasing seen in dev against test-only phrasing. Duplicated lines have no governing clause and sit in neither group.',
    '  per_contract: Tokens, cost at list price and wall-clock time.',
    '',
    'budget:',
    `  hard_cap_usd: ${HARD_CAP_USD}`,
    `  stop_at_usd: ${STOP_AT_USD}`,
    '  ledger: results/spend.json, every call costed at list price',
    '',
    'after_the_run:',
    '  defect_rule: If a defect in the code, not a prompt choice, is found after the test run, it is fixed, the whole test is rerun, the row goes in DECISIONS.md, and only the fixed build is reported. The superseded results leave results/.',
    '',
    'pinned_files_sha256:',
    ...PINNED_FILES.map((file) => `  ${file}: ${sha256(file)}`),
    ''
  ]
  return lines.join('\n')
}

if (process.argv[1]?.endsWith('prereg.ts')) {
  const dir = join(PKG_ROOT, 'eval')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'prereg.yaml'), preregText())
  console.log(preregText())
  console.log(`wrote ${join(dir, 'prereg.yaml')}`)
}
