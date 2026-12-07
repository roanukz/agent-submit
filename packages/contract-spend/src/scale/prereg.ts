/**
 * Write eval/prereg-scale.yaml: the declaration for experiment 2, made before
 * any model call on the scale sets.
 *
 *   npm run --workspace packages/contract-spend scale-prereg
 *
 * Experiment 2 was chosen after seeing experiment 1's results, and this file
 * says so in its first lines. Experiment 1's own declaration and verdicts are
 * untouched by it.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EFFORT, MODELS, readLedger } from '../client.js'
import { PKG_ROOT, loadSet } from '../data.js'
import { BOOTSTRAP_DRAWS, BOOTSTRAP_SEED } from '../score.js'
import { SETS } from '../world.js'
import { HAIKU_LONG_PROMPT_TOKENS, SCALE_HARD_CAP_USD, SCALE_STOP_AT_USD } from './client.js'
import { SCALE_BARS } from './hypotheses.js'
import { CHUNK_LINES, OPUS_PAIR_LIMIT_USD, PINNED_SCALE_FILES, SCALE_CONCURRENCY, SCALE_JUDGED_MODEL, SCALE_LADDER, SCALE_MAX_TOKENS, SIZE_SET } from './plan.js'

/** The day the declaration is made. Written here, not read from the clock. */
export const SCALE_DECLARED_ON = '2026-12-07'

const sha256 = (path: string) => createHash('sha256').update(readFileSync(join(PKG_ROOT, path))).digest('hex')

function denominators(size: 'M' | 'L'): string[] {
  const data = loadSet(SIZE_SET[size])
  const count = (pred: (t: (typeof data.truth)[number]) => boolean) => data.truth.filter(pred).length
  const cfg = SETS[SIZE_SET[size]]
  return [
    `  ${size}:`,
    `    set: data/${SIZE_SET[size]}`,
    `    seed: ${cfg.seed}`,
    `    contracts: ${cfg.contracts}`,
    `    priced_items_per_contract: ${cfg.scale?.items}`,
    `    invoice_lines_per_contract: ${cfg.scale?.lines}`,
    `    contracts_with_a_planted_gap: ${cfg.gaps.length}`,
    `    invoice_lines: ${data.truth.length}`,
    `    planted_overcharges: ${count((t) => t.label === 'overcharge')}`,
    `    planted_overcharge_dollars: ${data.truth.reduce((n, t) => n + t.dollars, 0).toFixed(2)}`,
    `    clean_lines: ${count((t) => t.label === 'clean')}`,
    `    decoy_lines: ${count((t) => t.label === 'decoy')}`,
    `    gap_lines: ${count((t) => t.label === 'gap')}`
  ]
}

export function scalePreregText(): string {
  const lines = [
    '# Preregistration for experiment 2 of contract-spend: the scale test.',
    '# This experiment was chosen after seeing experiment 1\'s results. It is not part of the first declaration.',
    '# Written by src/scale/prereg.ts and committed alone, before any model call on the scale sets.',
    '',
    `declared_on: ${SCALE_DECLARED_ON}`,
    'package: packages/contract-spend',
    'experiment: 2',
    'title: The scale test',
    '',
    'why:',
    '  chosen_after_seeing_experiment_1: true',
    '  what_experiment_1_showed: On contracts of 15 to 30 invoice lines every model arm on claude-haiku-5-5 was at or near the ceiling. The pipeline and the single-shot reader both caught 123 of 123 planted overcharges, so H2 failed.',
    '  what_this_asks: Whether the arms separate when a contract has a long price schedule and hundreds or a thousand invoice lines.',
    '  experiment_1_stands: Its declaration in eval/prereg.yaml, its recorded runs and its four verdicts are unchanged by this file, including the failure of H2.',
    '',
    'sizes:',
    '  S: Experiment 1\'s test set, replicate 1, reused as recorded. It is not run again.',
    ...denominators('M'),
    ...denominators('L'),
    '  planting: The same generator, the same planting rates and the same phrasing families as experiment 1, the test-only families included. A scale contract carries about one amendment for every ten priced items.',
    '  gate: A unit test holds the ceiling arm equal to the truth on both scale sets. It passed before this declaration.',
    '',
    'hypotheses:',
    `  note: All three are judged on one replicate on ${MODELS[SCALE_JUDGED_MODEL]}, on the point estimate. A failed hypothesis is reported as failed.`,
    '  S1:',
    '    statement: The pipeline recovers at least 90 percent of planted overcharge dollars with at most 2 percent false flags on clean lines and decoys, at M and at L.',
    `    bar_dollar_recall_at_least: ${SCALE_BARS.s1DollarRecall}`,
    `    bar_false_flag_rate_at_most: ${SCALE_BARS.s1FalseFlagRate}`,
    '    passes_when: both parts hold at both sizes',
    '  S2:',
    '    statement: At L, the pipeline catches more planted overcharges than the whole-contract reader.',
    '    test: paired by planted overcharge, exact McNemar, two-sided',
    `    alpha: ${SCALE_BARS.alpha}`,
    '    passes_when: the pipeline alone catches more overcharges than the whole-contract reader alone catches, and p is below alpha',
    '  S3:',
    '    statement: At L, the pipeline catches more planted overcharges than the chunked reader.',
    '    test: paired by planted overcharge, exact McNemar, two-sided',
    `    alpha: ${SCALE_BARS.alpha}`,
    '    passes_when: the pipeline alone catches more overcharges than the chunked reader alone catches, and p is below alpha',
    '',
    'arms:',
    '  floor: Flags a line whose unit price is above the item list price. No model.',
    '  ceiling: The evidence, graph and reconcile code given the true terms. No model.',
    '  pipeline: One extraction call per contract (contract plus amendments), then the evidence validator, the graph and the reconcile engine.',
    '  whole: The single-shot reader of experiment 1, handed the whole contract and every invoice line in one call.',
    `  chunked: The same reader handed the contract with about ${CHUNK_LINES} invoice lines per call. Whole invoices are kept together, so a chunk can be a few lines short. The contract is marked for the prompt cache and read from it on every call after the first.`,
    '  agent: Not run at scale.',
    '',
    'frozen:',
    '  prompts: The experiment 1 prompt files, unchanged, pinned by hash below. The extraction prompt for the pipeline, the single-shot prompt for both readers.',
    '  tuning: None. There is no dev set at scale and no model call on a scale set before this declaration.',
    `  effort: ${EFFORT}, as in experiment 1`,
    '  thinking: left at each model\'s default, which is adaptive',
    `  max_tokens: ${SCALE_MAX_TOKENS}, the most each of the three models allows, with every reply streamed`,
    '  fallback_model: none',
    '',
    'failure_rules:',
    '  cut_off: An answer that stops at the output limit is the result for that contract, or for that chunk. It is counted and reported. It is not retried, not salvaged and not asked again in a different shape. The lines it covered score as no findings.',
    '  unusable_but_not_cut_off: A refusal or a reply that is not valid JSON is asked once more. If it fails again the contract or chunk scores as no findings.',
    '  api_or_network_error: Not an answer. The contract is tried again, three times in all, then the cell stops and resumes later.',
    '  once: A recorded cell is never run again.',
    '',
    'runs:',
    `  judged: One replicate of the pipeline, the whole-contract reader and the chunked reader at M and at L on ${MODELS[SCALE_JUDGED_MODEL]}.`,
    `  ladder: At L only, one replicate, no bar. ${SCALE_LADDER.map((c) => `${c.arm} on ${MODELS[c.model]}`).join('; ')}.`,
    `  opus_rule: After the ${MODELS[SCALE_JUDGED_MODEL]} cells at L are recorded, the two Opus cells are estimated from the token counts recorded there, with output scaled by each model's output relative to ${MODELS[SCALE_JUDGED_MODEL]} on the same arm in experiment 1. If the two together come to more than ${OPUS_PAIR_LIMIT_USD} USD, the Opus whole-contract reader is dropped and the report says so.`,
    `  order: M before L, then the ladder with the most expensive model last. Contracts in flight at once are ${Object.entries(SCALE_CONCURRENCY).map(([k, v]) => `${k} ${v}`).join(', ')}.`,
    '',
    'scoring:',
    '  scorer: src/score.ts, the scorer of experiment 1, unchanged. Caught, dollars credited, phantom dollars, false flags and gap lines mean what they meant there.',
    '  intervals_on_rates: Wilson, 95 percent',
    `  intervals_on_dollar_recall: Percentile bootstrap over contracts, ${BOOTSTRAP_DRAWS} draws, seed ${BOOTSTRAP_SEED}. With 12 contracts a size, these intervals are wide.`,
    '  reported_without_a_bar: Cost per contract and per 1,000 invoice lines by arm and size. Wall-clock time. Phantom dollars. Gap lines. Answers cut off at the output limit.',
    `  prices: List prices as in experiment 1. ${MODELS.haiku} bills a prompt over ${HAIKU_LONG_PROMPT_TOKENS} tokens at five times its base rates, and the ledger applies that.`,
    '',
    'budget:',
    `  hard_cap_usd: ${SCALE_HARD_CAP_USD}`,
    `  stop_at_usd: ${SCALE_STOP_AT_USD}`,
    `  spent_before_this_declaration_usd: ${readLedger().totalUsd.toFixed(2)}`,
    '  ledger: results/spend.json, shared with experiment 1',
    '',
    'known_limits:',
    '  same_author: The person who wrote the prompts also wrote the generator and the test-only phrasing templates.',
    '  one_replicate: Every cell is one draw. Experiment 1 measured run-to-run spread at S and this experiment does not repeat that at M or L.',
    '  twelve_contracts: Each size has 12 contracts, so results are lumpy by contract even with thousands of lines.',
    '',
    'pinned_files_sha256:',
    ...PINNED_SCALE_FILES.map((file) => `  ${file}: ${sha256(file)}`),
    ''
  ]
  return lines.join('\n')
}

if (process.argv[1]?.endsWith('prereg.ts') && process.argv[1].includes('scale')) {
  const dir = join(PKG_ROOT, 'eval')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'prereg-scale.yaml'), scalePreregText())
  console.log(scalePreregText())
}
