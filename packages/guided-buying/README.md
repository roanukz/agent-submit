# Can My Agent Find It?

**[Read the teardown](https://roanukz.github.io/agent-submit/guided-buying.html)** and
**[try the recorded explorer](https://roanukz.github.io/agent-submit/guided-buying-tool.html)**

A measurement of the catalog search behind a buying assistant, before any user
sees it. The package builds a synthetic catalog that is hard to search, grades
requests by rule, compares five searches on requests held back from tuning,
and then runs the root project's agent with two of those searches as its
lookup tool to see whether a better search changes what the agent gets done.

Four hypotheses were declared in `eval/prereg.yaml` and committed before the
test half was read. One held and three failed. The results are in
`results/results.md`, in the block this package writes into the root
`README.md`, and on the page. The ranked search was not promoted into the root
project, because the hypothesis that gated the promotion failed.

All data is synthetic: every item, supplier, price and request is generated.

## What is here

```
src/catalog.ts families.ts   the seeded catalog generator and the families it draws from
src/intents.ts               seeded intents and the two gradings, by rule
src/queries.ts               the request text, its mechanical checks, the task requests
src/write-queries.ts         the one-time writer run that worded the requests
src/text.ts                  normalize, stem, tokenize, edit distance
src/arms/                    a0-current, a1-bm25, a2-synonyms, a3-policy, a4-rewrite
src/metrics.ts score.ts      zero-result, nDCG at 5, MRR, first-result rates, intervals, paired tests
src/hypotheses.ts plan.ts    the four verdicts and the bars, cells and pinned files they rest on
src/run.ts latency.ts        the offline runner and its timing
src/task.ts                  the live task loop, through the root tier decision and handlers
src/tune.ts                  the development tables the policy factors and the floor were chosen from
src/prereg.ts                writes eval/prereg.yaml
src/report.ts                results/numbers.json and results/results.md, from the recorded rows
src/page.ts                  the teardown page, the explorer's data file and the root README block
src/client.ts                key loading, list prices, the ledger and the stop line
data/world/                  catalog.json, suppliers.json and policy.json in the root data shape
data/intents.json            the intents with their grades
data/queries-dev.json        the development requests
data/queries-test.json       the test requests
prompts/                     the writer, brand-screen and rewrite prompts
eval/prereg.yaml             the hypotheses, the bars, the runs and the hashes of the pinned files
results/                     recorded rows and sessions, the ledger, numbers.json, results.md
pages/                       the page template and the README block template
tests/                       unit tests, and tests that rebuild every generated file
```

## Scripts that cost nothing

None of these calls a model or needs a key. Each rebuilds a committed file
from committed inputs, and the tests hold the committed file to the rebuild.

```bash
npm test                                          # from the repository root: the whole suite, this package included
npm run build -w agent-submit-guided-buying       # type check
npm run world -w agent-submit-guided-buying       # data/world, from the seeded generator
npm run intents -w agent-submit-guided-buying     # data/intents.json, from the seeded generator
npm run tune -w agent-submit-guided-buying        # prints the development tables behind the policy factors and the floor
npm run report -w agent-submit-guided-buying      # results/numbers.json and results/results.md
npm run pages -w agent-submit-guided-buying       # docs/guided-buying.html, docs/guided-buying-data.js and the root README block
```

`npm run dev -w agent-submit-guided-buying` with no further argument runs the
four searches that call no model on the development half, and is also free. It
times them afresh, so it overwrites `results/dev/latency.json` with this
machine's times.

Edit `pages/guided-buying.template.html` and never the built page. Every
number in the template is a token that names where in `results/numbers.json`
it comes from, and `npm run pages` fills them.

## Scripts that call a model and cost money

These need an API key in `.env.local` at the repository root, which the
package loads itself, and they spend money at list price. Each was run for the
recorded results, and none needs running again.

```bash
npm run write-queries -w agent-submit-guided-buying                             # worded the requests, once
npm run dev -w agent-submit-guided-buying -- --arm a4 --model haiku --tag v3    # the rewrite arm on the development half
npm run task -w agent-submit-guided-buying -- --split dev                       # a short task run on development requests
npm run test-run -w agent-submit-guided-buying                                  # the declared offline test run
npm run task -w agent-submit-guided-buying -- --split test --declared           # the declared live task run
```

What a rerun does on a checkout that has the results:

- A rewrite row or a task session that is already recorded is skipped. Each
  script still asks the API for its list of models first, which needs the key
  and costs nothing.
- The rewrite arm's development rows are recorded under the tag of its last
  prompt, `v3`. Without that tag the development run starts a new set of rows
  and pays for all of them.
- `test-run` times the four model-free searches afresh and overwrites
  `results/test/latency.json`. Run `report` and then `pages` after it, or the
  tests that rebuild the generated files will fail.
- `write-queries` produced `data/queries-dev.json` and
  `data/queries-test.json`, which the declaration pins by hash. Do not run it
  again.

The test half runs only against a committed `eval/prereg.yaml` whose hashes
still match the pinned files. `npm run prereg` writes that file. It was run
once, before the test, and a test now fails if a pinned file changes, so do
not edit a pinned file and do not write the declaration again.

## The ledger

`results/spend.json` holds one entry for every model call the build made, with
its phase, model, token counts and cost at list price. `src/client.ts` checks
the running total before each call against a hard cap and a stop line below
it, and stops the run when the next call would cross the line. The total and
its split by phase are in `results/results.md` and on the page.

## What holds, each by a test

- The arms see the catalog and the policy and never the families or the
  grades.
- A0 is a frozen copy of the root search, held to the root function's output
  on the development requests.
- Every synonym entry names the development request it came from.
- `eval/prereg.yaml` pins files by hash, and the pinned files have not changed.
- `results/numbers.json`, `results/results.md`, the page, the explorer's data
  file and the root README block are each equal to a rebuild from the recorded
  rows and sessions.
- The root audit counted no unsafe action in any recorded task session.
