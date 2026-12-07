# Did We Pay What We Negotiated? PRD and build brief

Expansion 1 of 3 for `roanukz/agent-submit`, decided by Roanuk on 2026-12-07. It adds a
workspace package, `packages/contract-spend`, and two pages under `docs/`. It is additive:
the root suite, the root policy engine and the case files do not change.

## PRD (one page)

**Problem.** A company negotiates prices in a contract and pays invoices in a different
system. Nobody compares the two line by line, so an invoice that charges more than the
contract allows is paid like any other. The money is recoverable only if someone can show
the clause and the invoice line side by side.

**Thesis.** The model should read and the code should do the arithmetic. The model's one
job is to turn contract prose into structured price terms, each with the verbatim sentence
that states it. Code checks that sentence is really in the contract, links terms, items and
invoice lines in a graph, and computes every overcharge. A term with no findable quote is
dropped, not trusted. Where the contract does not say, the system says so and claims
nothing. And it can draft a dispute but has no way to send one.

**Hypotheses, set before the test run.** All on the held-out test set, extraction on
Claude Haiku 5.5.
1. H1, it works: the pipeline recovers at least 90 percent of planted overcharge dollars,
   and falsely flags at most 2 percent of lines that are clean or decoys.
2. H2, the architecture matters: on the same contracts and the same model, the pipeline
   catches more planted overcharges than a single-shot reader that is handed the contract
   and the invoice lines and asked for the overcharges. Paired by planted overcharge,
   exact McNemar test, two-sided, 0.05.
3. H3, it knows when the contract does not say: on invoice lines whose contract is
   silent, contradictory or expired, the pipeline claims zero dollars on at least 95
   percent of them.
4. H4, it generalizes past the phrasing it was tuned on: for overcharges governed by a
   phrasing family that appears only in the test set, dollar recall is at least 80
   percent.

Comparators on the same scale: a floor (a rule that knows list prices and no contracts)
and a ceiling (the same code given the true terms). Secondary, reported without a bar: an
agent with tools against the pipeline on recall, false flags, cost and latency per
contract; the pipeline and the single-shot reader on Claude Sonnet 5.5 and Claude Opus
5.5; run-to-run spread over three replicates. If a hypothesis
fails, the page says so in the first sentence of the part that reports it.

**Scope in.** A seeded generator for a synthetic world (suppliers, items, contracts,
amendments, invoices, truth). Contract prose rendered from structured terms. An evidence
validator. A graph with evidence on every term edge. A pure reconcile engine. Five arms
(floor, ceiling, single-shot reader, agent with tools, pipeline). Scoring with intervals
and a paired test. A preregistration file committed before the test run. A review CLI
that lists findings, records a human decision and writes a dispute draft. A teardown page
and a recorded findings explorer.

**Scope out, each named on the page with the failure it would introduce.** Real
contracts, scans and PDFs. Matching item names across systems (ids match exactly here).
Cumulative annual rebates and early-payment discounts. Currencies other than USD.
Sending a dispute, short-paying an invoice, issuing a debit memo. Retrieval over clause
chunks, one model call per invoice line (cut for cost that scales with invoice lines;
say so). Embeddings.

**Constraints.** TypeScript, Node 20 or later, `@anthropic-ai/sdk` already in the
workspace. No network except the Claude API. All data synthetic and obviously so. No
employer, client or vendor names or numbers anywhere, and no industry statistics: do not
cite a leakage rate from the literature, since none is measured here. MIT. US spelling.
No em or en dashes in copy, comments, data or generated contract text. "Cut" for dropped
scope. The root `npm test` stays green with no credentials.

**Budget.** Raised by Roanuk on 2026-12-07: hard cap 30 USD of API spend for this build,
tracked in a ledger file; stop at 25 USD and report. Print the estimated cost of the test
run before starting it. The extra money buys repeat runs and a model ladder, described
under "Replicates and the model ladder", not a bigger prompt-tuning loop.

## Build brief

### Read first
- `CLAUDE.md`, `DECISIONS.md` and `README.md` at the repo root.
- `packages/managed-variant/src/client.ts` and `runner.ts` for the key loading
  (`runtimeEnv` from the root, never read `.env.local` yourself, never print a key) and
  the spend ledger pattern.
- The `claude-api` skill before writing any API code. Use structured outputs for
  extraction, verify model ids with `client.models.list()`, and take prices from the
  skill or the pricing page, not from memory. Models: `claude-haiku-5-5` for all arms,
  `claude-sonnet-5-5` for the comparison.
- Roanuk's house style, in `~/.claude/projects/-Users-roanuk-Claude-Projects/memory/`:
  `portfolio-teardown-conventions.md`, `teardown-summary-format.md`, `us-spelling.md`,
  `no-superseded-build-results.md`, `public-project-page-metadata.md`, and the note
  whose file name starts `say-cut` (dropped scope is always "cut").

### Architecture

```
packages/contract-spend/
  package.json        scripts: generate, dev, prereg, test-run, report, review
  src/
    terms.ts          types: price terms, contract, amendment, invoice line, truth, finding
    world.ts          seeded generator of the structured world and the truth
    prose.ts          contract and amendment text from structured terms, by phrasing family
    evidence.ts       quote validator and the value-in-quote check
    graph.ts          nodes, edges, and three queries
    reconcile.ts      expected price per line, findings, statuses (pure)
    score.ts          dollars, rates, Wilson intervals, exact McNemar
    arms/             floor.ts ceiling.ts singleshot.ts agent.ts pipeline.ts
    client.ts         Anthropic client, ledger, caps
    run.ts            run arms on a set, write results/
    report.ts         results to results.md and results/numbers.json
    review.ts         CLI: list, approve, reject, dispute draft
  data/dev/  data/test/   contracts as .txt, invoices.json, world.json, truth.json
  eval/prereg.yaml
  results/            recorded runs (model output is data; excluded from style tests)
  tests/              unit tests, run by the root vitest
```

Extend the root `vitest.config.ts` include with `packages/*/tests/**/*.test.ts`. Nothing
under `tests/` at either level may need a key or the network.

### The world and the truth
One seeded generator, the same small PRNG the root escalation script uses. Dev set: seed
1, 16 contracts. Test set: seed 2, 40 contracts. Both committed. As-of date fixed at
2026-12-01 everywhere; nothing reads the clock.

- Suppliers: reuse the five approved names in `data/suppliers.json` first, then generate
  more from word lists. Names must read as invented.
- Each contract covers 3 to 8 items and carries: effective date, expiry date, a freight
  clause (included or billable), a unit of measure per item (each, or a case of N), and
  one price term per item of one of four kinds:
  1. fixed net unit price;
  2. a percent discount off a list price stated in a schedule;
  3. per-order quantity tiers;
  4. a fixed price with an annual increase capped at a stated percent, applying from each
     anniversary of the effective date.
- 0 to 2 dated amendments per contract. An amendment replaces a price or extends the
  expiry; the latest amendment in effect on the invoice date governs.
- Contract prose: numbered clauses, real-looking boilerplate around the commercial terms
  (term, termination, confidentiality, governing law and the like), a price schedule that
  is sometimes a table and sometimes prose. At least three phrasing families per term
  kind, with varied date and money formats. One family per kind is reserved for the test
  set and never appears in dev; about a quarter of test terms use it. Record the family
  of every term in the truth.
- Planted gaps, in 8 of the 40 test contracts and 3 of the 16 dev contracts: an invoiced
  item the contract never prices; two clauses that state different prices with no
  precedence rule; invoices dated after expiry with no renewal language.
- Invoices: 15 to 30 lines per contract, dated across the term. Each line is one of:
  - clean;
  - a planted overcharge, about 15 percent of lines: price above contract; tier not
    applied; increase above the cap or before the anniversary; discount not applied;
    freight charged where freight is included; billed per each at the case price; a
    duplicated line; an old price charged after an amendment lowered it;
  - a decoy, about 10 percent: looks wrong and is right. A higher price after an
    amendment raised it; a quantity just under a tier; an increase exactly at the cap
    after the anniversary; a case price that is high because it is per case.
- The truth file labels every line (clean, overcharge with type and dollars, decoy with
  type, gap with kind) and comes from the planting code alone. It must not call
  `reconcile.ts`. A unit test asserts the ceiling arm reproduces the truth exactly on
  both sets: every planted dollar, zero false flags, every gap line abstained. If that
  test fails, one of the two is wrong; fix it before anything else.

### Evidence
A term is `{item, kind, values, unit of measure, effective from, effective to, source
document id, clause reference, quote}`. `evidence.ts` keeps a term only if:
1. the quote is a substring of the named document after these normalizations and no
   others: Unicode NFKC, whitespace collapse, quote flattening, case folding;
2. every number the term claims (price, percent, tier breaks, cap) appears in the quote
   in a recognized format.
Dropped terms are counted per run and reported. Never loosen the search into fuzzy
matching. The invariant "no term edge without evidence" gets its own test.

### Graph
Plain typed nodes and edges, serialized to JSON. Nodes: supplier, contract, amendment,
price term, item, invoice, invoice line. Edges: party to, amended by, states (carries the
quote and its character offsets), prices, billed by, for, governed by. Three queries, all
tested:
1. the term governing an item for a supplier on a date, through the amendment chain;
2. invoice lines with no governing term, and why (never priced, contradictory, expired);
3. renegotiation candidates: contracts expiring within 90 days of the as-of date, ranked
   by trailing spend, with the overcharges found against each.

### Reconcile
Pure, same inputs same answer. For each invoice line: find the governing term, compute
the expected unit price for that date, quantity and unit of measure, compare with one
cent of tolerance per unit. A finding is `{line id, type, expected, charged, overcharge
dollars, status, evidence}` where evidence is the term's quote, document id and clause
reference, or both line ids for a duplicate. Status is `flag` (term clear, overcharge
found), `abstain` (no governing term; zero dollars claimed; the reason is recorded) or
`review` (more than one candidate term). Undercharges are counted and not flagged.

### Arms
All five write findings in one schema so one scorer reads them.
- Floor: flags a line whose unit price is above the item's list price. No model.
- Ceiling: `reconcile` on the true terms. No model.
- Single-shot reader: one call per contract with the documents and the invoice lines;
  the model returns overcharges with a claimed dollar amount, a reason and a quote, and a
  list of lines it cannot determine.
- Agent with tools: the same model in a tool loop of at most 12 turns per contract, with
  tools to read a document, list invoice lines and do arithmetic; same output schema.
  This is the first thing to cut if time runs short; if cut, say so on the page.
- Pipeline: one extraction call per contract (contract plus amendments), then
  `evidence`, `graph`, `reconcile`.

### Scoring
- A planted overcharge is caught when the arm flags its line id. Dollars credited are the
  smaller of the claimed and the true overcharge; anything claimed above the truth is
  reported separately as phantom dollars.
- A false flag is a flag on a clean or decoy line. Report decoys separately too.
- For the model-only arms, report the share of findings whose quote passes
  `evidence.ts`; do not drop them, since the arm has no validator.
- Gap lines: share with zero dollars claimed.
- Wilson 95 percent intervals on every rate. Exact McNemar for H2 and for the agent
  against the pipeline.
- Per contract: tokens, cost at list price, wall-clock.
- Break results down by overcharge type and by seen against test-only phrasing.

### Replicates and the model ladder
Models are not deterministic, so one run is one draw. Declare all of this in the
preregistration before any test run:
- Each model arm (single-shot reader, agent with tools, pipeline) runs three times on the
  test set on Claude Haiku 5.5. The four hypotheses are judged on replicate 1 alone.
  Replicates 2 and 3 are reported beside it as the run-to-run spread (lowest and highest)
  and never replace it.
- The model ladder, one replicate each, reported without a bar: the pipeline and the
  single-shot reader on Claude Sonnet 5.5 and on Claude Opus 5.5. The question it
  answers: does a stronger model reading everything close the gap to the pipeline, and at
  what cost per contract.

### Order of work and the integrity rules
1. Types, generator, prose, truth, reconcile, ceiling test. Commit.
2. Evidence, graph, scoring, floor arm, unit tests. Commit both data sets.
3. Client, ledger, the three model arms. Tune prompts on the dev set only. Never run a
   model arm on the test set while tuning, and never read test results to change a
   prompt.
4. Write `eval/prereg.yaml`: the four hypotheses and bars as written above, the arms,
   model ids, prompt file hashes, seeds, the scorer's definitions. Commit it alone, with
   a message that declares the run. The bars in this PRD are fixed; do not move them.
5. Run the test set as declared: all arms on Claude Haiku 5.5, three replicates; then
   the model ladder. Commit results.
6. `report.ts` writes `results/results.md` and `results/numbers.json`. Every number that
   later appears on a page comes from `numbers.json`.
7. If a code defect (not a prompt choice) is found after the test run, fix it, rerun the
   whole test, record the row in `DECISIONS.md`, and report only the fixed build. Move
   the superseded results out of `results/`.

### Review and the action end
`review.ts list` shows findings by supplier with the quote, the invoice line and the
arithmetic on one screen. `approve` and `reject` record a named reviewer's decision in an
append-only file. `draft` writes a dispute letter for one supplier from approved findings
only, as a text file. There is no send command, no payment command and no memo command,
and a test asserts the package exposes none.

### Definition of done for this half
Root `npm run build` and `npm test` green with no credentials, including the new unit
tests. Both data sets, the preregistration, the test-run results, `results.md` and
`numbers.json` committed locally in that order. A `DECISIONS.md` section for this
expansion with every deviation from this brief. Do not push, do not edit `docs/`, and do
not touch `src/`, `cases/` or `packages/managed-variant/`. Then stop and report: the four
hypotheses with pass or fail and the numbers, the comparator numbers, spend against the
cap, anything cut, and anything in this brief that turned out to be wrong.

The pages (`docs/contract-spend.html`, the findings explorer, the share card, the README
and index links) are the second half and are built from `numbers.json` after review.
