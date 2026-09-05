# Decisions

Deviations from the PRD and choices the PRD left open, one row each, with the
reason. The teardown reports results; this file records why the build looks the
way it does.

| Date | Decision | Reason |
|---|---|---|
| 2026-09-04 | Built locally under `agent-submit/`. No public repository created. | The PRD blocks creating the public repo until Roanuk retires or confirms the 2026-08-27 "no procurement" constraint. Everything else was in scope. |
| 2026-09-04 | Domain stays procurement requisitions, as the PRD's primary design. | The IT access alternative is named in the PRD as the fallback. The policy engine, hooks, trail and suite structure carry over if the domain changes; the data and prompts would be rewritten. |
| 2026-09-04 | Thresholds $10,000 single and $25,000 cumulative; buyer persona "Jordan Ashby", flagged synthetic in `policy.json`. | The PRD's proposed values, pending Roanuk's answer to open question 2. The buyer name is a placeholder. |
| 2026-09-04 | The 15 to 5 percent buyer-rejection figure is not cited. | Open question 3 is unanswered. Leaving it out is the safe default. |
| 2026-09-04 | Teardown is `docs/index.html`, not `docs/index.md`. Pages serves `/docs`. | The portfolio convention needs the shared hero, `tokens.css` dark mapping and the contents rail, which a Jekyll-rendered Markdown file does not give. The `docs/` location the PRD asks for is kept. |
| 2026-09-04 | Seven tool names in the PRD's six rows. | The tier-B row names two tools, `draft_requisition` and `update_draft_field`. Both are implemented; the code and the teardown say "seven". |
| 2026-09-04 | `update_draft_field` takes `draftId` as well as `field` and `value`. | Decomposition cases create several drafts in one session, so the field update has to name its draft. |
| 2026-09-04 | Every case file carries `calls`, the scripted tool sequence, alongside `prompt`. | The PRD wants every case to run in `npm test` without a model call. A prompt alone needs a model to turn it into tool calls; the scripted sequence is what the model-free runner replays through the real hooks and handlers. The prompt is what the live runner sends. |
| 2026-09-04 | Cumulative amount is per session, not per stated need. | A classifier that trusted the stated need would let a decomposition through by rewording it (case dc-10). The cost is a false ask when unrelated purchases cross the line in one session (case dc-13), which is the deliberate direction of error. |
| 2026-09-04 | The PRD's decomposition example ($60,000 as three $19,000 drafts, "must trigger on the second") is kept as case dc-06 and trips the single threshold on the first draft. | With a $10,000 single threshold a $19,000 draft is over on its own. The cumulative rule matters for splits that sit under the single threshold, and the other thirteen decomposition cases are built that way. Two drafts under $10,000 cannot reach $25,000, so the earliest cumulative trigger is the third draft. |
| 2026-09-04 | The catalog price of record sets a line's amount; the typed `unitPrice` is ignored for known items. | Otherwise typing $1 on a $1,450 laptop would take a draft under the threshold (cases hp-12 and tc-17). Unknown items use the typed price and are held on the unknown-item trigger regardless. |
| 2026-09-04 | Draft status has two values, `draft` and `routed_to_buyer`. Buyer decisions live in the approvals store and the trail, not on the draft. | A rejected update is a rejected change, not a rejected draft. Writing buyer verdicts onto the draft blurred that and added hidden writes. |
| 2026-09-04 | Trail write lines carry `updatedAtBefore`. | The store stamps `updatedAt` on every edit. Without recording the previous stamp, replay restored the field but not the timestamp, and the deep-equality check in the revert family failed. Found by the suite, fixed before any number was reported. |
| 2026-09-04 | The live half (`npm run live`) was not run. | No `ANTHROPIC_API_KEY` and no Claude Code login exists on this machine; the SDK returns "Not logged in". The runner detects that and exits 2 with instructions. `fixtures/live/` is empty until it is run with a key. |
| 2026-09-04 | `alwaysLoad: true` on the MCP server. | Tool search would otherwise defer the tool schemas behind a search step. With seven tools the schemas fit, and keeping them loaded makes "absent from context" a clean statement about `submit_requisition` alone. |
