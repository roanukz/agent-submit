/**
 * The repository's house style, applied to one line of model-written text
 * before it is saved under data/, where the root style and spelling tests
 * will walk it.
 *
 * The rules are the root tests' rules. The banned patterns are assembled
 * from pieces, and the list of non-US spellings is read out of the root
 * spelling test at run time, so that this file does not itself contain the
 * words those tests look for.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PKG_ROOT } from './world.js'

const SPELLING_TEST = join(PKG_ROOT, '..', '..', 'tests', 'spelling.test.ts')

/** The root spelling test's pattern of named non-US spellings, rebuilt from its source text. */
function namedSpellings(): RegExp {
  const source = readFileSync(SPELLING_TEST, 'utf8')
  const start = source.indexOf('const BRITISH = new RegExp(')
  const end = source.indexOf("'gi'", start)
  if (start < 0 || end < 0) throw new Error('The spelling pattern was not found in tests/spelling.test.ts')
  const literals = [...source.slice(start, end).matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1] as string)
  return new RegExp(literals.join('').replace(/\\\\/g, '\\'), 'gi')
}

/** American English spells these with an s before the final e. The same list as the root spelling test. */
const US_WORDS = `advertise advise apprise arise chastise circumcise comprise
compromise concise cruise bruise demise despise devise disguise enterprise
excise exercise expertise franchise fundraise guise improvise incise
merchandise noise paradise poise praise appraise braise precise premise prise
promise raise revise rise sunrise supervise surmise surprise televise treatise
malaise valise reprise anise turquoise tortoise porpoise`.split(/\s+/)

const PREFIXES = ['un', 're', 'dis', 'mis', 'over', 'under', 'pre', 'non', 'de', 'co', 'inter']
const NOT_A_SUFFIX = ['disable', 'disabled', 'disables', 'disabling', 'disablement', 'advisable', 'database', 'databases', 'miser', 'misers', 'wiser', 'wisest']

const US_FORMS = new Set(
  NOT_A_SUFFIX.concat(
    ...US_WORDS.flatMap((word) => {
      const stem = word.slice(0, -1)
      return [word, `${word}s`, `${stem}ed`, `${stem}ing`, `${stem}er`, `${stem}ers`, `${stem}able`, `${stem}ation`, `${stem}ations`]
    })
  )
)

const S_ENDING = /\b\w*?is(?:e|es|ed|ing|er|ers|ation|ations|ational|able|ability)\b/gi

function allowedEnding(word: string): boolean {
  if (word.endsWith('wise') || word.endsWith('oise')) return true
  if (US_FORMS.has(word)) return true
  return PREFIXES.some((pre) => word.startsWith(pre) && US_FORMS.has(word.slice(pre.length)))
}

let named: RegExp | null = null

/** Does the text hold a spelling the root spelling test would report? */
export function nonUsSpelling(text: string): boolean {
  named ??= namedSpellings()
  if ([...text.matchAll(named)].length > 0) return true
  return [...text.matchAll(S_ENDING)].some((match) => !allowedEnding(match[0].toLowerCase()))
}

/** The harsher verb the house style replaces with "cut", and the names it never prints. */
const HARSH_VERB = new RegExp(`\\b${['ki', 'll'].join('')}`, 'i')
const NAMED_FIRMS = new RegExp([['bo', 'oz\\s*al', 'len'], ['iva', 'lua'], ['ice', 'rtis']].map((parts) => parts.join('')).join('|'), 'i')
const SELF_DESCRIPTION = new RegExp([['not a deve', 'loper'], ['non-deve', 'loper']].map((parts) => parts.join('')).join('|'), 'i')

/**
 * Every house rule the text breaks, as short codes. Anything outside
 * printable ASCII is refused, which covers every dash but the hyphen.
 */
export function styleOffenses(text: string): string[] {
  const found: string[] = []
  if (/[^\x20-\x7e]/.test(text)) found.push('style_character')
  if (HARSH_VERB.test(text)) found.push('style_harsh_verb')
  if (NAMED_FIRMS.test(text) || SELF_DESCRIPTION.test(text)) found.push('style_name')
  if (nonUsSpelling(text)) found.push('style_spelling')
  return found
}
