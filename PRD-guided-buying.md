# Can My Agent Find It? PRD and build brief

Expansion 2 of 3 for `roanukz/agent-submit` by number, built last. Decided by Roanuk on
2026-12-07. It measures and fixes the first place a buying assistant fails: search.

## PRD (one page)

**Problem.** A buying assistant is only as good as its catalog search, and search fails
silently. In the recorded Managed Agents runs the model searched for "laptops", the
catalog's whole-word match returned nothing, and the model stopped and asked the
requester what they meant. The catalog had three laptops. Nothing errored, nothing was
logged as a failure, and the session counted as complete.

**Thesis.** Search quality for guided buying can be measured before any user sees it,
with three numbers that predict the experience: how often a search that should find
something finds nothing, how good the top five results are, and whether the top result is
one policy wants the requester to buy. Changes are judged by a paired comparison on the
same queries, then by whether the agent finishes the task. The winner ships into the
agent.

**Hypotheses, set before the test run.** All on held-out test queries.
1. H1, the fix works: a ranked search with stemming, synonyms, typo tolerance and
   policy-aware ranking has a zero-result rate of at most 5 percent on queries that have a
   relevant item, and beats the current search on nDCG at 5 by at least 0.20, paired sign
   test, two-sided, 0.05. nDCG at 5 is a zero-to-one score for the top five results that
   rewards putting the best items first.
2. H2, what a model adds: letting Claude Haiku 5.5 rewrite the request into keywords and
   filters beats the ranked search on described-need queries by at least 0.10 nDCG at 5,
   paired. Its latency multiple is reported next to the gain.
3. H3, compliance without a relevance tax: policy-aware ranking puts an approved item
   first on at least 95 percent of queries, and costs at most 0.02 nDCG at 5 on the
   relevance-only grading.
4. H4, the task: with the ranked search as its lookup tool, the agent ends at least 15
   points more of 40 test requests with a draft that contains a right item from an
   approved supplier than with the current search. Paired, exact McNemar, two-sided,
   0.05.

**Scope in.** A seeded catalog of about 400 synthetic items. Intents with rule-derived
relevance. Query text written by a model that never sees the search code. Five search
arms. Offline metrics with paired tests. In-process latency. A live task-success run. A
preregistration file. Promotion of the winner into the root search if H1 holds. A page
and a recorded side-by-side explorer.

**Scope out, each named on the page.** Embeddings and vector search (no local model on
this machine, and no network but the Claude API). A model reranking results. Click and
conversion data: there are no users, so every number is offline or from a scripted task.
Personalization. Punchout catalogs and supplier sites. A live A/B test on real traffic:
the paired offline comparison stands in for it, and the page says what that cannot show.

**Constraints.** As the root project. All items, suppliers and queries synthetic and
obviously so. Root `npm test` green with no credentials. The 96-case suite's decisions and
its results file do not change, whatever happens to search.

**Budget.** Raised by Roanuk on 2026-12-07: hard cap 40 USD of API spend, ledger file,
stop at 32 USD and report. The extra buys repeat task runs and a second model.

## Build brief

### Read first
`CLAUDE.md`, `DECISIONS.md` (the row about the singular retry in the managed variant),
`src/policy/catalog.ts`, `src/runtime/tools.ts`, `src/runtime/hooks.ts`,
`packages/managed-variant/src/tools.ts` and `agent.ts`, and the `claude-api` skill before
any API code.

### Architecture

```
packages/guided-buying/
  src/catalog.ts     seeded generator: items, suppliers, policy
  src/intents.ts     seeded intents and rule-derived relevance grades
  src/queries.ts     loads query text; the one-time writer script lives beside it
  src/text.ts        normalize, stem, tokenize, edit distance
  src/arms/          a0-current.ts a1-bm25.ts a2-synonyms.ts a3-policy.ts a4-rewrite.ts
  src/metrics.ts     zero-result, nDCG at 5, MRR, success at 1, policy-safe at 1, sign test
  src/latency.ts     in-process timing, three repeats, p50 and p95
  src/task.ts        the live task loop
  src/run.ts report.ts client.ts
  data/world/        catalog.json suppliers.json policy.json in the root data shape
  data/intents.json  data/queries-dev.json  data/queries-test.json
  eval/prereg.yaml
  results/
  tests/
```

### Catalog
About 400 items in about 12 categories of physical goods, generated from attribute grids
by one seeded generator. Keep the 18 root items with their ids. Build in the things that
make search hard: product families with near-twins (a 14 inch and a 16 inch laptop),
accessories that share a head word (laptop sleeve, laptop stand), everyday names that
differ from catalog names (the catalog says display, people say monitor or screen), a
preferred item per family (the curated choice), and for some families a cheaper twin from
a supplier that is not approved. `data/world/` uses the root data shape so
`createEnv({ dataDir })` can load it.

### Intents, relevance and queries
- An intent is a structured need: a family or category plus constraints. Relevance comes
  from the intent by rule, never by hand. Two gradings per item per intent. Relevance
  only: 2 matches the intent fully, 1 is the same family and misses a constraint, 0
  otherwise. Policy: as relevance, except that an item from an unapproved supplier is
  capped at 1 and the preferred item is the only 2 where one exists.
- Ten query types, with these shares: exact name 10 percent, plural or inflected 10,
  everyday synonym 15, described need 20, spec constrained 15, misspelled 10, category
  browse 5, accessory ambiguity 5, cheapest in a family with an unapproved twin 5, not in
  the catalog 5. 80 dev queries and 150 test queries from disjoint intents.
- Query text: written once by Claude Sonnet 5.5 from plain-language intent descriptions,
  with the instruction to write what an employee would type. The writer is never shown
  catalog field names, the synonym table or any arm's code. Commit the text and the
  writer's prompt. Check mechanically that every misspelled query has a token that is not
  in the catalog vocabulary and that no query is a verbatim item name except in the
  exact-name type.

### Arms
All take a query and the catalog and return ranked items with scores.
- A0: the current root `searchCatalog`, unchanged.
- A1: normalize, stem, BM25 over name, category, attributes and description, any-word
  match, ranked.
- A2: A1 plus a synonym table and typo tolerance against the catalog vocabulary. The
  table may be built from dev failures only.
- A3: A2 plus policy-aware ranking: approved and preferred items rise, unapproved items
  fall and are never hidden. Plus a score floor, tuned on dev, below which the arm says
  it found nothing good.
- A4: Claude Haiku 5.5 rewrites the request into keywords, a category and constraints by
  structured output; code filters and ranks with A3.

### Metrics
Zero-result rate on queries with a relevant item. Correct-empty rate on not-in-catalog
queries. nDCG at 5 on both gradings. MRR. Success at 1. Policy-safe at 1. Latency p50 and
p95 per query: in-process for A0 to A3, wall-clock with the API call for A4. Cost per
1,000 queries for A4. Wilson intervals on rates, paired exact sign test on per-query nDCG.
Break everything down by query type.

### The live task run
A plain Messages API tool loop, at most 12 turns, with the six declared tools, the root
handlers and the root tier decision, a scripted buyer that approves, and the managed
variant's system prompt including its line that the requester cannot answer questions.
The loop routes `catalog_lookup` to the arm under test and everything else to the root
handlers. 40 test requests with small quantities, each run with A0 and with A3 on Claude
Haiku 5.5, three replicates of each, every session in its own state directory. H4 is
judged on replicate 1 alone; replicates 2 and 3 are reported beside it as run-to-run
spread. Then one replicate of both arms on Claude Sonnet 5.5, and the A4 rewrite arm
offline on Claude Sonnet 5.5, all reported without a bar. Declare every run in the
preregistration first. A session succeeds when it ends with
a draft that contains an item graded 2 on relevance for the request from an approved
supplier. Also record tool calls and seconds per session, and how each failure ended:
asked a question, drafted the wrong item, drafted an unapproved one, drafted nothing.

### Order of work and the integrity rules
1. Catalog, intents, text tools, A0 and A1, metrics, unit tests. Commit the world.
2. The query writer run. Commit dev and test queries. Never read test queries to build
   the synonym table or tune anything.
3. A2, A3 and A4 on dev. The task loop on five dev requests.
4. `eval/prereg.yaml` with the hypotheses and bars above. Commit it alone.
5. One test run: all arms offline, then the live task run. Commit results.
6. `report.ts` writes `results/results.md` and `results/numbers.json`.
7. If H1 holds, promote A3's ranked search into the root as `src/policy/search.ts`, pure
   and with no SDK import, and have `searchCatalog` use it. The 96-case suite and its
   results file must not change; add root tests for plural, synonym and typo queries.
   Record the row in `DECISIONS.md`. If H1 fails, leave the root alone and say why.
8. A code defect found after the test run: fix, rerun the whole test, record it, report
   only the fixed build.

### Definition of done for this half
Root `npm run build` and `npm test` green with no credentials. Local commits in the order
above. A `DECISIONS.md` section. Do not push and do not edit `docs/`. Then stop and
report: the four hypotheses with numbers, intervals and bars; every metric by arm and by
query type; latency and cost; how task failures ended; whether the winner was promoted;
spend; cuts and changes; what a reviewer should check first.

The pages (`docs/guided-buying.html`, the side-by-side explorer, the share card, the
README and index links) are the second half, built from `numbers.json` after review.

## Added after the first two expansions shipped (2026-12-07)

Lessons from `packages/contract-spend/` and `packages/claims-check/`, both built and
published. Read their sections of `DECISIONS.md`, and copy the patterns in
`packages/claims-check/src/client.ts` (key loading, ledger, stop line), its runner
(recorded cells are skipped on restart) and its `src/page.ts` with `tests/page.test.ts`.

### What the earlier builds found that bears on this one
- A test that is too easy separates nothing. In the first build two arms both scored
  100 percent, and in the second a plain judge matched the designed arm. Report every
  metric by query type so a ceiling on the easy types cannot hide the hard ones, and if
  a hypothesis ties or fails, that is the result. Do not add an experiment on your own.
- The second build's 360 live sessions found a race in the root runtime under parallel
  tool calls. It is fixed (commit 81409ff): state files are replaced by rename, every
  read-then-write holds `withStateLock`, and the hook adapter fails closed. Your task
  loop is one process, so it does not race, but it must go through the root stores and
  never write a state file itself. After every live session run the root audit
  (`src/trail/audit.ts`) and record its unsafe count. If any session shows an unsafe
  action, stop, keep that session's state folder under the ignored `state/` directory,
  and report before going on.
- Models issue tool calls in parallel. The task loop must answer every `tool_use` block
  in a turn, in order, and must run the tier decision for each one.

### Practical
- The session carries a placeholder `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` that
  override `.env.local`. Put `env -u ANTHROPIC_API_KEY -u ANTHROPIC_BASE_URL` in front
  of every command that calls a model. Never read, print or copy `.env.local`.
- A foreground command stops at ten minutes and a background one at about an hour.
  Launch a long run detached, record each cell as it finishes, and skip recorded cells
  on restart.
- Entry points check `process.argv[1]` before running. A module imported for a constant
  must never start a paid run.
- The style and spelling tests walk the whole repository, test files and data files
  included. Build a dash character from a code point escape if a test needs one.
  Generated item and supplier names must be obviously invented and must not be real
  company or brand names.
- Stop a cell on an API error instead of recording a failed item as a result.
- Verify model ids with one cheap call before a long run: `claude-haiku-5-5` and
  `claude-sonnet-5-5` were live on this key today.
- Do not install anything. No new dependency, and no download.
- End every commit message with the line
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

### For the second half, when it is asked for
The page is filled from `results/numbers.json` by a template and a test that rebuilds
it. A table with more than six columns takes `class="dense"`. The top bar of
`docs/index.html` already carries three sibling links and wraps to four lines on a
phone, so the fourth teardown needs a tidier way to list its siblings there.
