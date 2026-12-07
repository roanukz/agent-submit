/**
 * The three hypotheses of experiment 2 and their bars, as code. Each verdict
 * is made on the point estimate from the one replicate on Claude Haiku 5.5.
 */
import type { ArmScore, Paired } from '../score.js'

export const SCALE_BARS = {
  /** S1: the pipeline recovers at least this share of planted dollars, at M and at L. */
  s1DollarRecall: 0.9,
  /** S1: and falsely flags at most this share of clean lines and decoys, at M and at L. */
  s1FalseFlagRate: 0.02,
  /** S2 and S3: exact McNemar, two-sided, significant below this. */
  alpha: 0.05
} as const

export interface ScaleVerdicts {
  S1: { pass: boolean; atM: { dollarRecallMet: boolean; falseFlagRateMet: boolean }; atL: { dollarRecallMet: boolean; falseFlagRateMet: boolean } }
  S2: { pass: boolean; pipelineCatchesMore: boolean; significant: boolean }
  S3: { pass: boolean; pipelineCatchesMore: boolean; significant: boolean }
}

function s1(score: ArmScore) {
  return { dollarRecallMet: (score.overall.dollars.recall ?? 0) >= SCALE_BARS.s1DollarRecall, falseFlagRateMet: (score.falseFlags.all.rate ?? 1) <= SCALE_BARS.s1FalseFlagRate }
}

function beats(p: Paired) {
  const pipelineCatchesMore = p.firstOnly > p.secondOnly
  const significant = p.p < SCALE_BARS.alpha
  return { pass: pipelineCatchesMore && significant, pipelineCatchesMore, significant }
}

/** pipelineAtM and pipelineAtL are the pipeline's scores; the two pairings are at L with the pipeline first. */
export function judgeScale(pipelineAtM: ArmScore, pipelineAtL: ArmScore, againstWholeAtL: Paired, againstChunkedAtL: Paired): ScaleVerdicts {
  const atM = s1(pipelineAtM)
  const atL = s1(pipelineAtL)
  return { S1: { pass: atM.dollarRecallMet && atM.falseFlagRateMet && atL.dollarRecallMet && atL.falseFlagRateMet, atM, atL }, S2: beats(againstWholeAtL), S3: beats(againstChunkedAtL) }
}
