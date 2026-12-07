/**
 * The rule arm: the root project's rule detector, then the comparison step.
 * No model, no cost. This is the check the two CLIs run on every message.
 */
import { checkClaims } from '../../../../src/claims/check.js'
import type { SessionRecord } from '../../../../src/claims/record.js'
import { ruleClaims } from '../../../../src/claims/rules.js'
import type { ArmResult } from './types.js'

export function rulesArm(message: string, record: SessionRecord): ArmResult {
  const started = Date.now()
  const claims = ruleClaims(message)
  return { flags: checkClaims(claims, record), claims: claims.length, quoteMisses: 0, unreadable: 0, costUsd: 0, ms: Date.now() - started }
}
