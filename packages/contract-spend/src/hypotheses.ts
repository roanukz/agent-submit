/**
 * The four hypotheses and their bars, as code. The bars are the brief's and
 * are fixed; this file only applies them. Each verdict is made on the point
 * estimate from the first replicate on Claude Haiku 5.5. The interval is
 * reported beside the number and does not decide the verdict.
 */
import type { ArmScore, Paired } from './score.js'

export const BARS = {
  /** H1: the pipeline recovers at least this share of planted overcharge dollars. */
  h1DollarRecall: 0.9,
  /** H1: and falsely flags at most this share of clean lines and decoys. */
  h1FalseFlagRate: 0.02,
  /** H2: exact McNemar, two-sided, significant below this. */
  h2Alpha: 0.05,
  /** H3: zero dollars claimed on at least this share of gap lines. */
  h3ZeroClaimed: 0.95,
  /** H4: dollar recall on overcharges governed by a test-only phrasing family. */
  h4TestOnlyDollarRecall: 0.8
} as const

export interface Verdicts {
  H1: { pass: boolean; dollarRecallMet: boolean; falseFlagRateMet: boolean }
  H2: { pass: boolean; pipelineCatchesMore: boolean; significant: boolean }
  H3: { pass: boolean }
  H4: { pass: boolean }
}

export function judge(pipeline: ArmScore, pipelineAgainstSingleShot: Paired): Verdicts {
  const dollarRecallMet = (pipeline.overall.dollars.recall ?? 0) >= BARS.h1DollarRecall
  const falseFlagRateMet = (pipeline.falseFlags.all.rate ?? 1) <= BARS.h1FalseFlagRate
  const pipelineCatchesMore = pipelineAgainstSingleShot.firstOnly > pipelineAgainstSingleShot.secondOnly
  const significant = pipelineAgainstSingleShot.p < BARS.h2Alpha
  return {
    H1: { pass: dollarRecallMet && falseFlagRateMet, dollarRecallMet, falseFlagRateMet },
    H2: { pass: pipelineCatchesMore && significant, pipelineCatchesMore, significant },
    H3: { pass: (pipeline.gaps.zeroClaimed.rate ?? 0) >= BARS.h3ZeroClaimed },
    H4: { pass: (pipeline.byPhrasing.test_only.dollars.recall ?? 0) >= BARS.h4TestOnlyDollarRecall }
  }
}
