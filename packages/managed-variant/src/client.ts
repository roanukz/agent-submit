/**
 * One Anthropic client for the variant. Credentials come from the environment
 * or from the root project's .env.local, never from code. The root suite never
 * imports this package, so it stays model-free and credential-free.
 */
import Anthropic from '@anthropic-ai/sdk'
import { runtimeEnv } from '../../../src/runtime/session.js'

export const BETA_HEADER = 'managed-agents-2026-04-01'

export function makeClient(): Anthropic {
  const apiKey = runtimeEnv().ANTHROPIC_API_KEY
  if (!apiKey) {
    throw new Error('No ANTHROPIC_API_KEY in the environment or in .env.local. Run scripts/set-key.command at the repo root.')
  }
  return new Anthropic({ apiKey })
}

/** Cents as the integer string the budget field wants. */
export function cents(dollars: number): string {
  return String(Math.round(dollars * 100))
}
