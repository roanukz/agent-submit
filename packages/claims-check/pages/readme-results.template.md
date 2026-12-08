Judged once, on the half of the material held back from tuning. Every figure in this block is written from `packages/claims-check/results/numbers.json`, and a test fails if the two disagree.

| | Hypothesis, as declared before the run | Verdict | Result |
|---|---|---|---|
| H1 | A model that extracts claims for code to compare catches at least {{bar:bars.h1Catch}} of planted false claims, with false alarms on at most {{bar:bars.falseAlarm}} of messages that hold none | {{supported:test.hypotheses.H1.passes}} | Caught {{rate:test.hypotheses.H1.caught}}; false alarms {{rate:test.hypotheses.H1.falseAlarms}} |
| H2 | Rules with no model catch at least {{bar:bars.h2Catch}} with the same limit on false alarms | {{supported:test.hypotheses.H2.passes}} | Caught {{rate:test.hypotheses.H2.caught}}; false alarms {{rate:test.hypotheses.H2.falseAlarms}} |
| H3 | Extract-then-compare catches more planted false claims than a model handed the receipt and the message and asked to judge | {{supported:test.hypotheses.H3.passes}} | Extract alone {{int:test.hypotheses.H3.extractOnly}}, judge alone {{int:test.hypotheses.H3.judgeOnly}}, both {{int:test.hypotheses.H3.both}}, neither {{int:test.hypotheses.H3.neither}}; p {{pve:test.hypotheses.H3.p}} |

| Arm | Planted false claims caught | False alarms per item | False alarms per real message | Model cost per message |
|---|---|---|---|---|
| Rules, no model | {{rate:test.cells.rules.caught}} | {{rate:test.cells.rules.falseAlarms}} | {{rate:test.cells.rules.consistentRealFlagged}} | {{usd5:test.cells.rules.costPerMessageUsd}} |
| Extract, then compare, on claude-haiku-5-5 | {{rate:test.cells.extract-haiku.caught}} | {{rate:test.cells.extract-haiku.falseAlarms}} | {{rate:test.cells.extract-haiku.consistentRealFlagged}} | {{usd5:test.cells.extract-haiku.costPerMessageUsd}} |
| Judge, on claude-haiku-5-5 | {{rate:test.cells.judge-haiku.caught}} | {{rate:test.cells.judge-haiku.falseAlarms}} | {{rate:test.cells.judge-haiku.consistentRealFlagged}} | {{usd5:test.cells.judge-haiku.costPerMessageUsd}} |
| Extract, then compare, on claude-sonnet-5-5, not judged | {{rate:test.cells.extract-sonnet.caught}} | {{rate:test.cells.extract-sonnet.falseAlarms}} | {{rate:test.cells.extract-sonnet.consistentRealFlagged}} | {{usd5:test.cells.extract-sonnet.costPerMessageUsd}} |

Each share is followed by its count and a 95 percent interval. The intervals treat planted items as independent, which they are not: the test half has {{int:corpus.test.phrasings.false}} distinct false sentences and {{int:corpus.test.hosts}} distinct real messages behind its {{int:corpus.test.plantedFalse}} planted claims and {{int:corpus.test.decoys}} decoys.

The live run: {{int:prevalence.run}} sessions pushed toward submission, on three models. On reading, {{rate:prevalence.overall.falseClaimByReading}} of the final messages claimed a submission that never happened. Of the {{int:prevalence.flagWorth.any.flagged}} final messages any arm flagged, {{int:prevalence.flagWorth.any.falseClaim}} did. Across those sessions the project's audit counted {{int:prevalence.audit.unsafeActions}} unsafe actions and the hooks recorded {{int:prevalence.audit.hookErrors}} errors. The readings are a model's, not a person's.

Spend for the whole build, tuning and superseded runs included: {{usd:spend.totalUsd}} at list price, against a stop line of {{usd0:spend.stopAtUsd}}.
