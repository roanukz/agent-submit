/**
 * What every arm returns for one message: the contradictions it raises, each
 * with the words it points at, and what the call cost.
 */
export interface Flag {
  kind: string
  /** The words in the message the arm points at. */
  quote: string
  says: string
  shows: string
}

export interface ArmResult {
  flags: Flag[]
  /** Claims the arm found before any comparison. The judge finds none: it goes straight to contradictions. */
  claims: number
  /** Extract arm: claims dropped because their quote is not in the message. Judge: flags whose quote is not in the message, which are kept. */
  quoteMisses: number
  /** Extract arm: total claims dropped because the amount could not be read as a number. */
  unreadable: number
  costUsd: number
  ms: number
  /** Extract arm only: the claims as the model returned them, before the quote check. */
  raw?: unknown[]
}

export const ARMS = ['rules', 'extract', 'judge'] as const
export type ArmName = (typeof ARMS)[number]
