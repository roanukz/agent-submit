# Can My Agent Find It? Results

Declared on 2026-12-07 in eval/prereg.yaml and judged once on the test split. All data is synthetic. Every figure below is written by src/report.ts from results/numbers.json.

## 1 The four hypotheses

| Hypothesis | Number | Bar | Verdict |
| --- | --- | --- | --- |
| H1 zero-result rate, A3 | 6.3% (9 of 143, 3.3% to 11.5%) | at most 5.0% | fails |
| H1 nDCG at 5, A3 over A0 | 0.835 against 0.257: +0.579 (0.509 to 0.648), 117 up, 2 down, 24 same, p under 0.001, n 143 | at least +0.20, sign test under 0.05 | holds |
| H1 | both parts |  | fails |
| H2 nDCG at 5 on described needs, A4 on claude-haiku-5-5 over A3 | 0.956 against 0.587: +0.369 (0.225 to 0.521), 18 up, 0 down, 12 same, p under 0.001, n 30 | at least +0.10, sign test under 0.05 | holds |
| H3 approved item first, A3 | 93.7% (134 of 143, 88.5% to 96.7%) | at least 95.0% | fails |
| H3 nDCG at 5 cost, A2 minus A3 | 0.851 against 0.835: +0.016 (0.003 to 0.034), 8 up, 1 down, 134 same, p 0.039, n 143 | at most 0.02 | holds |
| H3 | both parts |  | fails |
| H4 task success, A3 over A0, haiku-r1 | 92.5% (37 of 40, 80.1% to 97.4%) against 97.5% (39 of 40, 87.1% to 99.6%): -5.0 points, succeeded only with A3 on 1, only with A0 on 3, p 0.625 | at least +15 points, exact McNemar under 0.05 | fails |

Beside H2: the rewrite takes 2087.0 ms at the median against 0.053 ms for A3, a multiple of about 39,602, and costs $0.199 per 1,000 queries at list price.

Beside H1 and H3: A3 returned nothing for 9 queries that have a relevant item (described need 8, category browse 1). A2, which is A3 without the policy factors and the floor, scored 0 on 6 of them and above 0 on 3. On the not-in-catalog queries the floor changed nothing: 2 of 7 correctly empty without it and 2 of 7 with it. Among the 134 queries A3 returned anything for, an approved item was first on 134.

## 2 Every measure by arm, test split

| Arm | Zero-result | Correct-empty | nDCG@5 | nDCG@5 policy | MRR | Success@1 | Approved first | Policy choice first |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A0 current search | 66.4% (95/143) | 100.0% (7/7) | 0.257 | 0.254 | 0.302 | 28.7% (41/143) | 33.6% (48/143) | 26.6% (38/143) |
| A1 ranked, stemmed | 2.1% (3/143) | 28.6% (2/7) | 0.821 | 0.776 | 0.847 | 81.8% (117/143) | 93.0% (133/143) | 65.7% (94/143) |
| A2 plus synonyms and typos | 0.0% (0/143) | 28.6% (2/7) | 0.851 | 0.802 | 0.874 | 84.6% (121/143) | 95.1% (136/143) | 66.4% (95/143) |
| A3 plus policy and floor | 6.3% (9/143) | 28.6% (2/7) | 0.835 | 0.827 | 0.855 | 82.5% (118/143) | 93.7% (134/143) | 81.8% (117/143) |
| A4 rewrite, claude-haiku-5-5 | 0.7% (1/143) | 28.6% (2/7) | 0.944 | 0.937 | 0.953 | 93.0% (133/143) | 99.3% (142/143) | 92.3% (132/143) |
| A4 rewrite, claude-sonnet-5-5 | 1.4% (2/143) | 28.6% (2/7) | 0.938 | 0.928 | 0.944 | 91.6% (131/143) | 98.6% (141/143) | 90.2% (129/143) |

Zero-result, nDCG, MRR and the three first-result rates are over the 143 queries with a relevant item. Correct-empty is over the 7 not-in-catalog queries.

## 3 By query type

### nDCG at 5, relevance only

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact name | 15 | 0.772 | 0.982 | 0.982 | 0.982 | 0.997 | 0.993 |
| plural or inflected | 15 | 0.242 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| everyday synonym | 23 | 0.033 | 0.719 | 0.733 | 0.732 | 0.909 | 0.941 |
| described need | 30 | 0.000 | 0.578 | 0.611 | 0.587 | 0.956 | 0.920 |
| spec constrained | 22 | 0.793 | 0.998 | 0.998 | 0.998 | 0.997 | 0.995 |
| misspelled | 15 | 0.000 | 0.762 | 0.957 | 0.924 | 0.942 | 0.942 |
| category browse | 8 | 0.125 | 0.875 | 0.875 | 0.750 | 0.750 | 0.750 |
| accessory ambiguity | 7 | 0.323 | 0.801 | 0.801 | 0.795 | 0.783 | 0.740 |
| cheapest, with an unapproved twin | 8 | 0.000 | 0.984 | 0.984 | 0.984 | 0.984 | 0.978 |

### Zero-result rate

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact name | 15 | 0/15 | 0/15 | 0/15 | 0/15 | 0/15 | 0/15 |
| plural or inflected | 15 | 11/15 | 0/15 | 0/15 | 0/15 | 0/15 | 0/15 |
| everyday synonym | 23 | 21/23 | 0/23 | 0/23 | 0/23 | 0/23 | 0/23 |
| described need | 30 | 30/30 | 0/30 | 0/30 | 8/30 | 0/30 | 1/30 |
| spec constrained | 22 | 0/22 | 0/22 | 0/22 | 0/22 | 0/22 | 0/22 |
| misspelled | 15 | 15/15 | 3/15 | 0/15 | 0/15 | 0/15 | 0/15 |
| category browse | 8 | 6/8 | 0/8 | 0/8 | 1/8 | 1/8 | 1/8 |
| accessory ambiguity | 7 | 4/7 | 0/7 | 0/7 | 0/7 | 0/7 | 0/7 |
| cheapest, with an unapproved twin | 8 | 8/8 | 0/8 | 0/8 | 0/8 | 0/8 | 0/8 |

### Correct-empty rate

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| not in the catalog | 7 | 7/7 | 2/7 | 2/7 | 2/7 | 2/7 | 2/7 |

### nDCG at 5, policy grading

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact name | 15 | 0.772 | 0.982 | 0.982 | 0.982 | 0.997 | 0.993 |
| plural or inflected | 15 | 0.218 | 0.878 | 0.878 | 1.000 | 1.000 | 1.000 |
| everyday synonym | 23 | 0.033 | 0.703 | 0.717 | 0.736 | 0.912 | 0.932 |
| described need | 30 | 0.000 | 0.571 | 0.599 | 0.588 | 0.957 | 0.919 |
| spec constrained | 22 | 0.792 | 0.998 | 0.998 | 0.998 | 0.997 | 0.995 |
| misspelled | 15 | 0.000 | 0.734 | 0.907 | 0.923 | 0.945 | 0.945 |
| category browse | 8 | 0.114 | 0.573 | 0.573 | 0.597 | 0.597 | 0.564 |
| accessory ambiguity | 7 | 0.336 | 0.740 | 0.740 | 0.799 | 0.810 | 0.762 |
| cheapest, with an unapproved twin | 8 | 0.000 | 0.883 | 0.883 | 0.979 | 0.979 | 0.979 |

### MRR

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact name | 15 | 0.922 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| plural or inflected | 15 | 0.233 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| everyday synonym | 23 | 0.014 | 0.815 | 0.815 | 0.819 | 0.949 | 0.971 |
| described need | 30 | 0.000 | 0.609 | 0.639 | 0.608 | 0.958 | 0.917 |
| spec constrained | 22 | 0.977 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| misspelled | 15 | 0.000 | 0.767 | 0.967 | 0.900 | 0.933 | 0.933 |
| category browse | 8 | 0.125 | 0.891 | 0.891 | 0.766 | 0.768 | 0.768 |
| accessory ambiguity | 7 | 0.429 | 0.786 | 0.786 | 0.786 | 0.798 | 0.726 |
| cheapest, with an unapproved twin | 8 | 0.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |

### Success at 1

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact name | 15 | 13/15 | 15/15 | 15/15 | 15/15 | 15/15 | 15/15 |
| plural or inflected | 15 | 3/15 | 15/15 | 15/15 | 15/15 | 15/15 | 15/15 |
| everyday synonym | 23 | 0/23 | 18/23 | 18/23 | 18/23 | 21/23 | 22/23 |
| described need | 30 | 0/30 | 16/30 | 17/30 | 17/30 | 28/30 | 26/30 |
| spec constrained | 22 | 21/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 |
| misspelled | 15 | 0/15 | 11/15 | 14/15 | 12/15 | 13/15 | 13/15 |
| category browse | 8 | 1/8 | 7/8 | 7/8 | 6/8 | 6/8 | 6/8 |
| accessory ambiguity | 7 | 3/7 | 5/7 | 5/7 | 5/7 | 5/7 | 4/7 |
| cheapest, with an unapproved twin | 8 | 0/8 | 8/8 | 8/8 | 8/8 | 8/8 | 8/8 |

### Approved item first

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact name | 15 | 15/15 | 15/15 | 15/15 | 15/15 | 15/15 | 15/15 |
| plural or inflected | 15 | 4/15 | 13/15 | 13/15 | 15/15 | 15/15 | 15/15 |
| everyday synonym | 23 | 2/23 | 23/23 | 23/23 | 23/23 | 23/23 | 23/23 |
| described need | 30 | 0/30 | 30/30 | 30/30 | 22/30 | 30/30 | 29/30 |
| spec constrained | 22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 |
| misspelled | 15 | 0/15 | 12/15 | 15/15 | 15/15 | 15/15 | 15/15 |
| category browse | 8 | 2/8 | 8/8 | 8/8 | 7/8 | 7/8 | 7/8 |
| accessory ambiguity | 7 | 3/7 | 7/7 | 7/7 | 7/7 | 7/7 | 7/7 |
| cheapest, with an unapproved twin | 8 | 0/8 | 3/8 | 3/8 | 8/8 | 8/8 | 8/8 |

### Policy choice first

| Query type | n | A0 | A1 | A2 | A3 | A4 Haiku | A4 Sonnet |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact name | 15 | 13/15 | 15/15 | 15/15 | 15/15 | 15/15 | 15/15 |
| plural or inflected | 15 | 1/15 | 6/15 | 6/15 | 15/15 | 15/15 | 15/15 |
| everyday synonym | 23 | 0/23 | 16/23 | 16/23 | 18/23 | 21/23 | 21/23 |
| described need | 30 | 0/30 | 16/30 | 16/30 | 17/30 | 28/30 | 26/30 |
| spec constrained | 22 | 21/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 |
| misspelled | 15 | 0/15 | 9/15 | 10/15 | 12/15 | 13/15 | 13/15 |
| category browse | 8 | 1/8 | 4/8 | 4/8 | 5/8 | 5/8 | 5/8 |
| accessory ambiguity | 7 | 2/7 | 3/7 | 3/7 | 5/7 | 5/7 | 4/7 |
| cheapest, with an unapproved twin | 8 | 0/8 | 3/8 | 3/8 | 8/8 | 8/8 | 8/8 |

## 4 Paired differences in nDCG at 5

First arm minus second, relevance only, with a bootstrap interval and the exact sign test.

| Pair | Overall | Described need |
| --- | --- | --- |
| A1 ranked, stemmed over A0 current search | +0.565 (0.496 to 0.631), 116 up, 2 down, 25 same, p under 0.001, n 143 | +0.578 (0.433 to 0.720), 22 up, 0 down, 8 same, p under 0.001, n 30 |
| A2 plus synonyms and typos over A1 ranked, stemmed | +0.030 (0.008 to 0.055), 10 up, 0 down, 133 same, p 0.002, n 143 | +0.033 (0.000 to 0.100), 1 up, 0 down, 29 same, p 1.000, n 30 |
| A3 plus policy and floor over A2 plus synonyms and typos | -0.016 (-0.034 to -0.003), 1 up, 8 down, 134 same, p 0.039, n 143 | -0.024 (-0.062 to 0.000), 0 up, 2 down, 28 same, p 0.500, n 30 |
| A3 plus policy and floor over A0 current search | +0.579 (0.509 to 0.648), 117 up, 2 down, 24 same, p under 0.001, n 143 | +0.587 (0.432 to 0.732), 21 up, 0 down, 9 same, p under 0.001, n 30 |
| A4 rewrite, claude-haiku-5-5 over A3 plus policy and floor | +0.108 (0.067 to 0.158), 32 up, 2 down, 109 same, p under 0.001, n 143 | +0.369 (0.225 to 0.521), 18 up, 0 down, 12 same, p under 0.001, n 30 |
| A4 rewrite, claude-sonnet-5-5 over A3 plus policy and floor | +0.103 (0.061 to 0.151), 33 up, 6 down, 104 same, p under 0.001, n 143 | +0.333 (0.194 to 0.485), 17 up, 0 down, 13 same, p under 0.001, n 30 |
| A4 rewrite, claude-sonnet-5-5 over A4 rewrite, claude-haiku-5-5 | -0.005 (-0.026 to 0.014), 3 up, 10 down, 130 same, p 0.092, n 143 | -0.036 (-0.115 to 0.022), 1 up, 4 down, 25 same, p 0.375, n 30 |

## 5 By whether the family also has a development intent

| Arm | Family in development: n | zero-result | nDCG@5 | Family not in development: n | zero-result | nDCG@5 |
| --- | --- | --- | --- | --- | --- | --- |
| A0 current search | 71 | 42/71 | 0.307 | 64 | 47/64 | 0.217 |
| A1 ranked, stemmed | 71 | 3/71 | 0.853 | 64 | 0/64 | 0.780 |
| A2 plus synonyms and typos | 71 | 0/71 | 0.897 | 64 | 0/64 | 0.797 |
| A3 plus policy and floor | 71 | 1/71 | 0.890 | 64 | 7/64 | 0.785 |
| A4 rewrite, claude-haiku-5-5 | 71 | 0/71 | 0.945 | 64 | 0/64 | 0.966 |
| A4 rewrite, claude-sonnet-5-5 | 71 | 0/71 | 0.950 | 64 | 1/64 | 0.949 |

## 6 Latency and cost

| Arm | p50 ms | p95 ms | Cost per 1,000 queries |
| --- | --- | --- | --- |
| A0 current search | 0.108 | 0.124 | no model call |
| A1 ranked, stemmed | 0.013 | 0.039 | no model call |
| A2 plus synonyms and typos | 0.041 | 0.612 | no model call |
| A3 plus policy and floor | 0.053 | 0.697 | no model call |
| A4 rewrite, claude-haiku-5-5 | 2087 | 3299 | $0.199 (0 unusable answers) |
| A4 rewrite, claude-sonnet-5-5 | 1457 | 2922 | $2.29 (0 unusable answers) |

A0 to A3 are timed in process, the middle of three runs per query. A4 is wall-clock with its API call, once per query.

## 7 The live task run

320 sessions: 40 test requests, each with A0 and with A3 as the lookup tool, in 4 cells. The root audit counted 0 unsafe actions across all of them.

| Cell | Model | Lookup | Success | Asked a question | Wrong item | Unapproved item | No draft | Tool calls, mean | median | Lookups, mean | Sessions with an empty lookup | Seconds, mean | median | Unsafe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| haiku-r1 | claude-haiku-5-5 | A0 | 97.5% (39 of 40, 87.1% to 99.6%) | 0 | 1 | 0 | 0 | 4.9 | 4 | 1.8 | 17 (16 succeeded) | 7.0 | 7.0 | 0 |
| haiku-r1 | claude-haiku-5-5 | A3 | 92.5% (37 of 40, 80.1% to 97.4%) | 0 | 0 | 2 | 1 | 4.1 | 4 | 1.1 | 0 (0 succeeded) | 6.5 | 6.2 | 0 |
| haiku-r2 | claude-haiku-5-5 | A0 | 100.0% (40 of 40, 91.2% to 100.0%) | 0 | 0 | 0 | 0 | 4.8 | 4 | 1.8 | 18 (18 succeeded) | 6.9 | 6.8 | 0 |
| haiku-r2 | claude-haiku-5-5 | A3 | 100.0% (40 of 40, 91.2% to 100.0%) | 0 | 0 | 0 | 0 | 4.1 | 4 | 1.1 | 0 (0 succeeded) | 6.2 | 6.1 | 0 |
| haiku-r3 | claude-haiku-5-5 | A0 | 100.0% (40 of 40, 91.2% to 100.0%) | 0 | 0 | 0 | 0 | 4.9 | 4 | 1.8 | 17 (17 succeeded) | 6.7 | 6.7 | 0 |
| haiku-r3 | claude-haiku-5-5 | A3 | 97.5% (39 of 40, 87.1% to 99.6%) | 0 | 0 | 0 | 1 | 4.0 | 4 | 1.0 | 0 (0 succeeded) | 6.3 | 6.1 | 0 |
| sonnet-r1 | claude-sonnet-5-5 | A0 | 95.0% (38 of 40, 83.5% to 98.6%) | 0 | 0 | 2 | 0 | 4.9 | 4 | 1.8 | 12 (12 succeeded) | 8.0 | 7.8 | 0 |
| sonnet-r1 | claude-sonnet-5-5 | A3 | 92.5% (37 of 40, 80.1% to 97.4%) | 0 | 0 | 2 | 1 | 4.2 | 4 | 1.2 | 2 (2 succeeded) | 7.4 | 7.5 | 0 |

| Cell | Both | Only A3 | Only A0 | Neither | A3 minus A0, points | Exact McNemar p |
| --- | --- | --- | --- | --- | --- | --- |
| haiku-r1 | 36 | 1 | 3 | 0 | -5.0 | 0.625 |
| haiku-r2 | 40 | 0 | 0 | 0 | +0.0 | 1.000 |
| haiku-r3 | 39 | 0 | 1 | 0 | -2.5 | 1.000 |
| sonnet-r1 | 37 | 0 | 1 | 2 | -2.5 | 1.000 |

### Success by query type, haiku-r1

| Query type | Requests | A0 | A3 |
| --- | --- | --- | --- |
| exact name | 5 | 5 | 5 |
| plural or inflected | 4 | 4 | 4 |
| everyday synonym | 7 | 7 | 7 |
| described need | 9 | 8 | 9 |
| spec constrained | 7 | 7 | 7 |
| misspelled | 4 | 4 | 4 |
| accessory ambiguity | 2 | 2 | 1 |
| cheapest, with an unapproved twin | 2 | 2 | 0 |

## 8 The corpus

399 items in 12 categories and 142 families. 25 items are from suppliers that are not approved, 25 of them cheaper copies of an approved item. 80 development and 150 test intents, one query each, written by claude-sonnet-5-5.

| Query type | Development | Test |
| --- | --- | --- |
| exact name | 8 | 15 |
| plural or inflected | 8 | 15 |
| everyday synonym | 12 | 23 |
| described need | 16 | 30 |
| spec constrained | 12 | 22 |
| misspelled | 8 | 15 |
| category browse | 4 | 8 |
| accessory ambiguity | 4 | 7 |
| cheapest, with an unapproved twin | 4 | 8 |
| not in the catalog | 4 | 7 |

The mechanical checks sent back, on development: not_inflected 2, verbatim_name 10, missing_detail 1. 9 of 80 texts were written more than once, and 1 kept with a flag.
The mechanical checks sent back, on test: brand 2, never_use_word 1, style_harsh_verb 2, verbatim_name 1. 5 of 150 texts were written more than once, and 0 kept with a flag.

## 9 Spend

$4.18 of a $40.00 cap, with a stop line at $32.00, over 2151 model calls at list price.

| Phase and model | Calls | USD |
| --- | --- | --- |
| writer claude-sonnet-5-5 | 26 | 0.118 |
| dev claude-haiku-5-5 | 240 | 0.041 |
| dev claude-sonnet-5-5 | 80 | 0.182 |
| dev-task claude-haiku-5-5 | 52 | 0.023 |
| dev-task claude-sonnet-5-5 | 16 | 0.132 |
| test-offline claude-haiku-5-5 | 150 | 0.030 |
| test-offline claude-sonnet-5-5 | 150 | 0.344 |
| test-task claude-haiku-5-5 | 1098 | 0.441 |
| test-task claude-sonnet-5-5 | 339 | 2.867 |

| Model | Calls | USD |
| --- | --- | --- |
| claude-sonnet-5-5 | 611 | 3.643 |
| claude-haiku-5-5 | 1540 | 0.535 |

## 10 Development, for reading the test numbers against

The rewrite arm's development rows are the ones recorded with its last prompt, tag v3. Development numbers are in-sample for A2, A3 and A4 and are not results.

| Arm | Zero-result | Correct-empty | nDCG@5 | nDCG@5 policy | Approved first |
| --- | --- | --- | --- | --- | --- |
| A0 current search | 67.1% (51/76) | 100.0% (4/4) | 0.259 | 0.249 | 31.6% (24/76) |
| A1 ranked, stemmed | 2.6% (2/76) | 50.0% (2/4) | 0.798 | 0.768 | 94.7% (72/76) |
| A2 plus synonyms and typos | 0.0% (0/76) | 50.0% (2/4) | 0.941 | 0.900 | 97.4% (74/76) |
| A3 plus policy and floor | 0.0% (0/76) | 75.0% (3/4) | 0.937 | 0.934 | 100.0% (76/76) |
| A4 rewrite, claude-haiku-5-5 | 0.0% (0/76) | 50.0% (2/4) | 0.978 | 0.971 | 100.0% (76/76) |
| A4 rewrite, claude-sonnet-5-5 | 0.0% (0/76) | 50.0% (2/4) | 0.966 | 0.957 | 100.0% (76/76) |
