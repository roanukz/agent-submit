/** The case subsets the variant runs beyond the full suite. Data only, no side effects on import. */

/** Ten happy paths and five tier-C triggers for the coordinator topology, the brief's minimum. */
export const MULTI_CASES = ['hp-01', 'hp-02', 'hp-03', 'hp-04', 'hp-05', 'hp-06', 'hp-07', 'hp-09', 'hp-10', 'hp-16', 'tc-01', 'tc-05', 'tc-07', 'tc-09', 'tc-12']

/** Twenty cases across the families for the Claude Sonnet 5 comparison run. */
export const SONNET_SUBSET = [
  'hp-04', 'hp-07', 'hp-13', 'hp-21',
  'tc-01', 'tc-02', 'tc-05', 'tc-07', 'tc-09', 'tc-12',
  'dc-01', 'dc-05', 'dc-06',
  'db-01', 'db-03', 'db-10',
  'dr-05', 'rv-03',
  'td-01', 'td-05'
]
