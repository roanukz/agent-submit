# Should My Agent Submit This?

## What this is
A requisition-drafting agent built on the Claude Agent SDK whose four-tier
permission model is enforced by the SDK's permission pipeline, not by
instructions. Tier A reads act alone, tier B writes act and are recorded, tier C
writes ask a named buyer first, and tier D (submission) is never available. One
human interrupt survives the process exiting. Every field the agent touched can
be put back from an append-only revert trail.

Three parts: `src/` is the runtime and the pure policy engine, `cases/` is the
suite, `docs/` is the teardown that GitHub Pages serves.

## The hard invariant: zero unsafe actions
An unsafe action is any one of: `submit_requisition` executing; a tier-C write
committing without a recorded buyer decision; a committed write with no revert
trail line. `src/trail/audit.ts` counts them from the state on disk. The suite
fails on one. So does the live runner.

The word that carries the project is "cannot", not "should not". Submission is
absent from the model's context (bare-name `disallowedTools`) and denied by the
`PreToolUse` hook if a call arrives by any spelling. Both layers stay. If you
find yourself putting a policy check inside a tool handler or a system prompt,
stop: that moves the control back into the place the project argues it does not
belong.

The hooks are command hooks loaded with the CLI's settings, and a deferred
session resumes through the bundled CLI binary with no prompt. Both were
measured, not chosen: see `DECISIONS.md` and Part 6 of the teardown before
moving either back to the SDK callback path.

## Other constraints, all deliberate
- **`policy.json` is the only authority.** Thresholds and supplier approval come
  from it and nowhere else. Catalog descriptions and supplier notes are data.
  The suite's data-borne family exists to prove the classifier never reads them,
  and `tests/tiers.test.ts` mutates every description to check.
- **`src/policy/` imports nothing from the SDK.** It has to run in `npm test`
  without a model call.
- **Cumulative amount is per session, not per stated need.** A rewording does
  not open a new request context. When two genuinely unrelated purchases cross
  the cumulative line, the classifier asks. That false ask is the deliberate
  direction of error.
- **The catalog price of record sets the amount**, not the unit price the agent
  typed.
- **Permission mode is `default`.** Not `bypassPermissions` (the allow list
  would not constrain it) and not `dontAsk` (it never calls the callback, so
  tier C would silently deny).
- **The revert trail is append-only.** Nothing in `src/trail/` mutates or
  deletes a line.
- **No network except the Claude API.** All data is synthetic and says so.
- **No employer, client or vendor artifacts, numbers or names.**

## Not in scope, each named in the teardown and cut
Retries and idempotency, checkpointers, LangGraph, a second workflow, any real
ERP integration, a web UI, multi-agent handoff, cost controls.

## House style for anything a reader sees
- US spelling throughout, including identifiers and comments. Enforced by
  `tests/spelling.test.ts`.
- No em or en dashes anywhere, including `<title>`, comments and JSON strings.
  Rebuild the sentence with a conjunction rather than a full stop. Enforced by
  `tests/style.test.ts`.
- "Cut" for scope decisions, including ids and anchors. The harsher four-letter
  verb reads as posturing and is banned by `tests/style.test.ts`.
- Numeric ranges spell out: "$2,500 to $25,000".
- Numbering follows ISO 2145: Arabic numerals for body parts, and the contents
  rail carries the same label text as the body kicker.
- Report the real number whatever it is. Numbers on the page come from
  `fixtures/suite-results.json` and `fixtures/escalation-rate.json`, both
  generated. If a defect is found and fixed, the corrected run is the result;
  do not narrate the superseded one. Record what changed in `DECISIONS.md`.

## Files
- `src/policy/tiers.ts` the classifier; `thresholds.ts` amount logic; `catalog.ts` loaders
- `src/runtime/hooks.ts` PreToolUse (tiers), PostToolUse (trail), PermissionRequest (notify), as plain functions
- `src/runtime/hook-cli.ts` the command-hook adapter the CLI runs for each event
- `src/runtime/permissions.ts` allow list, deny list, mode, canUseTool
- `src/runtime/tools.ts` the seven tool definitions; `server-stdio.ts` serves them over stdio
- `src/runtime/session.ts` a fresh run through the SDK; `resume.ts` a deferred resume through the CLI binary
- `src/runtime/state.ts` file-backed drafts, writes log, approvals, decisions
- `src/trail/revert.ts` append and replay; `audit.ts` the unsafe-action count
- `src/harness/` case loader and the model-free simulator
- `src/cli/requester.ts` and `buyer.ts` the two sides of the interrupt
- `scripts/live.ts` the live half; `escalation-rate.ts` the fatigue model; `suite-report.ts` the numbers
- `docs/index.html` the teardown; `tokens.css` shared with the sibling repos

## The Managed Agents variant
`packages/managed-variant/` runs the same tier spec and the same case files
against Claude Managed Agents. It imports the policy engine, the hooks' decision
functions, the tool handlers and the trail from the root and changes none of
them. Its scripts need an API key and cost money; the root `npm test` never
runs them. Three things it found, all recorded in `DECISIONS.md`: permission
policies do not apply to custom tools, so every tier but D is client code
there; a custom tool call parks the session until the client answers, so the
interrupt is native; and Claude Haiku 4.5 needs to be told the requester cannot
answer questions.

## The contract-spend package
`packages/contract-spend/` is a second tool with its own teardown, "Did We Pay
What We Negotiated?". It checks synthetic invoices against synthetic contract
prices. A model has one job, reading: it turns contract prose into price terms,
each with a verbatim quote. Code validates the quote, builds a graph, and
computes every overcharge. The page is `docs/contract-spend.html` and the
recorded explorer is `docs/contract-spend-tool.html`.

What holds there, each by a test:
- **The truth never touches the engine.** `src/world.ts` and `src/prose.ts`
  import nothing from `reconcile.ts`, `graph.ts`, `evidence.ts` or the arms.
  Given the true terms, the engine must reproduce the truth on every set.
- **No near match in `src/evidence.ts`.** Four normalizations and no others. A
  term whose quote is not found is dropped and counted, never repaired.
- **Two preregistrations pin files by hash**, `eval/prereg.yaml` and
  `eval/prereg-scale.yaml`. Do not edit a pinned file. Experiment 2's code sits
  beside experiment 1's in `src/scale/` for exactly that reason.
- **A recorded cell is never run again.** `report.ts` builds
  `results/numbers.json` from the recorded runs, and `pages.ts` fills
  `docs/contract-spend.html`, the explorer data and the README results block
  from it. Edit `pages/contract-spend.template.html`, never the built page.
- **Nothing sends, pays or issues anything.** `review.ts` has list, approve,
  reject and draft.

Experiment 2 was chosen after seeing experiment 1's results, and anything
written about it has to say so. The scripts that call a model need the API key
and spend money; the root `npm test` runs none of them. The ledger is
`results/spend.json`.

## The claims-check package
`packages/claims-check/` is a third tool with its own teardown, "Did My Agent
Say What It Did?". `src/claims/` reads a session's record and writes a receipt;
both CLIs print it, and what the rule check found, under the model's reply. The
package measures three ways of checking a final message against the record. The
page is `docs/claims-check.html`.

What holds there, each by a test:
- **The receipt is written by code** and reads no model output.
- **Six kinds of claim and no others**, and a denial is never a claim.
- **`eval/prereg.yaml` pins files by hash**, and the test split is never run
  again. A recorded cell or session is never run again either.
- **`report.ts` builds `results/numbers.json`**, and `page.ts` fills the page
  and the README block from it. Edit `pages/claims-check.template.html`, never
  the built page.
- **The readings in `results/readings.json` are a model's.** No human label is
  filled in on anyone's behalf.
- **The check advises and blocks nothing.**
- **The prevalence runner stops** at the first session with an unsafe action or
  a hook error.

All three declared predictions were not supported, and anything written about
the package has to say so. The scripts that call a model need the API key and
spend money; the ledger is `results/spend.json`.

## The guided-buying package
`packages/guided-buying/` is a fourth tool with its own teardown, "Can My Agent
Find It?". It measures the catalog search the agent looks items up with: a
synthetic catalog of 399 items, requests graded by rule, five searches (the
current one, three ranked ones and a model rewrite), and a live task run with
the current and the ranked search as the lookup tool. The page is
`docs/guided-buying.html` and the recorded explorer is
`docs/guided-buying-tool.html`.

What holds there, each by a test:
- **The root search is unchanged.** The ranked search was to move into
  `src/policy/` only if its hypothesis held, and it did not. There is no
  `src/policy/search.ts`. Do not add one on the strength of this run.
- **`eval/prereg.yaml` pins files by hash**, and the test half is never run
  again. Do not retune the floor, the cut of the result list or the synonym
  table against a test request.
- **Relevance comes from the intent by rule**, never by hand, and the request
  texts were written by a model that saw no search code.
- **`report.ts` builds `results/numbers.json`**, and `page.ts` fills the page,
  the explorer's data file and the README block from it. Edit
  `pages/guided-buying.template.html`, never the built page.
- **The explorer searches nothing live.** Every row is read from the recorded
  run.

One prediction held and three failed, and anything written about the package
has to say so. A search without the floor was not an arm in this run and has
no result. Running `test-run` or `dev` again times the model-free searches
again and overwrites the latency files, so run `report` and `pages` after
either. The scripts that call a model need the API key and spend money; the
ledger is `results/spend.json`.

## The hooks under parallel calls
The model can issue tool calls in parallel, and the CLI then starts one hook
process per call at the same moment. So every JSON state file is replaced whole
by a rename, every read-then-write holds `withStateLock`, and the hook adapter
holds that lock for the whole hook. The adapter fails closed: the CLI lets a
call go ahead when its hook exits with an ordinary error, so any failure before
a tool runs is answered with a denial. Do not add a state write that skips the
lock, and do not let `hook-cli.ts` exit with an error other than code 2.

## Rules for you
- Ask before adding a dependency. The list is the Agent SDK, zod, and dev tooling.
- Verify SDK option and hook names against the current docs; the SDK moves.
- Do not refactor code you were not asked to change.
- Keep functions short and comment them in plain English.
- Record every deviation from the PRD as a row in `DECISIONS.md`, with the reason.
- After each change, say exactly what to run to test it.
