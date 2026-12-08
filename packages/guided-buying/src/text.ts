/**
 * Text tools for search: normalize, tokenize, stem and edit distance.
 *
 * Pure functions with no imports, so the same rules read the catalog and the
 * query. The stemmer is the first steps of the Porter stemmer, which is enough
 * to make a plural or an inflected form meet its catalog word: "laptops" and
 * "laptop", "filing" and "file", "batteries" and "battery".
 */

/**
 * Words that carry no product meaning in a search. "by" joins dimensions, as
 * in 4 by 6. A word that asks for the lowest price is here too: it says how
 * to choose among the matches, and the policy ranking makes that choice.
 */
export const STOPWORDS: ReadonlySet<string> = new Set(
  `a an the of for to with and or in on at by my our your we i me us it is are be that this these those
need needs needed want wants wanted looking look find get order buy purchase please can could would some any
something thing things stuff new one ones also so from into about than as up do does have has there here
when while every each all cheap cheaper cheapest inexpensive affordable least expensive lowest price priced`.split(/\s+/)
)

/** Units as people type them, mapped to the one spelling the index uses. */
const UNITS: Record<string, string> = {
  in: 'inch', inch: 'inch', inches: 'inch',
  ft: 'ft', foot: 'ft', feet: 'ft',
  gb: 'gb', tb: 'tb',
  w: 'w', watt: 'w', watts: 'w',
  v: 'v', volt: 'v', volts: 'v',
  oz: 'oz', ounce: 'oz', ounces: 'oz',
  lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
  gal: 'gallon', gallon: 'gallon', gallons: 'gallon',
  ml: 'ml', l: 'liter', liter: 'liter', liters: 'liter',
  qt: 'qt', quart: 'qt', quarts: 'qt',
  pk: 'pack', pack: 'pack', packs: 'pack',
  ct: 'count', count: 'count',
  va: 'va'
}

/** Unit spellings that are also a common word or a single letter. They are read as units only straight after a number. */
const AFTER_NUMBER_ONLY: ReadonlySet<string> = new Set(['in', 'l', 'w', 'v'])

/** Units that may be typed against a number with no space: 27in, 512gb, 20v. */
const GLUED = /^(\d+(?:\.\d+)?)(in|inch|inches|ft|gb|tb|w|v|oz|lb|lbs|gal|ml|l|qt|pk|ct|va)$/

/**
 * Lower-case the text and reduce it to letters, digits and single spaces.
 * A double quote after a digit is read as inches, a comma inside a number is
 * dropped, a decimal point inside a number is kept, and "12x12" reads as
 * "12 by 12".
 */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(\d)\s*"/g, '$1 inch ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\s*x\s*(?=\d)/g, '$1 by ')
    .replace(/&/g, ' and ')
    .replace(/(\d)\.(?=\d)/g, '$1\u0000')
    .replace(/[^a-z0-9\u0000]+/g, ' ')
    .replace(/\u0000/g, '.')
    .trim()
}

/** The words of a text after normalizing, with glued units split off and every unit in one spelling. */
export function tokenize(text: string): string[] {
  const out: string[] = []
  for (const raw of normalize(text).split(' ')) {
    if (raw === '') continue
    const glued = raw.match(GLUED)
    if (glued) {
      out.push(glued[1] as string, UNITS[glued[2] as string] as string)
      continue
    }
    const afterNumber = /^\d+(?:\.\d+)?$/.test(out.at(-1) ?? '')
    out.push(AFTER_NUMBER_ONLY.has(raw) && !afterNumber ? raw : UNITS[raw] ?? raw)
  }
  return out
}

/** Plurals the rules below would get wrong. */
const IRREGULAR: Record<string, string> = {
  shelves: 'shelf',
  bookshelves: 'bookshelf',
  knives: 'knife',
  mice: 'mouse',
  people: 'person',
  lenses: 'lens',
  lens: 'lens',
  scissors: 'scissors',
  glasses: 'glass',
  series: 'series',
  canvas: 'canvas',
  gas: 'gas',
  bus: 'bus',
  plus: 'plus'
}

const VOWELS = 'aeiou'

/** Is the letter at position i a consonant? A y counts as one only after a vowel or at the start. */
function consonant(word: string, i: number): boolean {
  const ch = word[i] as string
  if (VOWELS.includes(ch)) return false
  if (ch === 'y') return i === 0 ? true : !consonant(word, i - 1)
  return true
}

/** The number of vowel-then-consonant runs in a stem, the measure the Porter rules test. */
function measure(stem: string): number {
  let runs = 0
  let inVowel = false
  for (let i = 0; i < stem.length; i++) {
    const isConsonant = consonant(stem, i)
    if (!isConsonant) inVowel = true
    else if (inVowel) {
      runs++
      inVowel = false
    }
  }
  return runs
}

function hasVowel(stem: string): boolean {
  for (let i = 0; i < stem.length; i++) if (!consonant(stem, i)) return true
  return false
}

function endsDoubleConsonant(stem: string): boolean {
  const n = stem.length
  return n >= 2 && stem[n - 1] === stem[n - 2] && consonant(stem, n - 1)
}

/** Does the stem end consonant, vowel, consonant, where the last is not w, x or y? */
function endsCvc(stem: string): boolean {
  const n = stem.length
  if (n < 3) return false
  if (!consonant(stem, n - 3) || consonant(stem, n - 2) || !consonant(stem, n - 1)) return false
  return !'wxy'.includes(stem[n - 1] as string)
}

/** Plural endings. */
function stepPlural(word: string): string {
  if (word.endsWith('sses')) return word.slice(0, -2)
  if (word.endsWith('ies')) return word.length <= 4 ? word.slice(0, -1) : `${word.slice(0, -3)}i`
  if (/(x|ch|sh)es$/.test(word)) return word.slice(0, -2)
  if (word.endsWith('ss') || word.endsWith('us') || word.endsWith('is')) return word
  if (word.endsWith('s')) return word.slice(0, -1)
  return word
}

/** The endings -eed, -ed and -ing, with the repairs that put a dropped e or a single consonant back. */
function stepPast(word: string): string {
  if (word.endsWith('eed')) return measure(word.slice(0, -3)) > 0 ? word.slice(0, -1) : word
  const ending = word.endsWith('ing') ? 'ing' : word.endsWith('ed') ? 'ed' : null
  if (ending === null) return word
  const stem = word.slice(0, -ending.length)
  if (!hasVowel(stem)) return word
  if (/(at|bl|iz)$/.test(stem)) return `${stem}e`
  if (endsDoubleConsonant(stem) && !/[lsz]$/.test(stem)) return stem.slice(0, -1)
  if (measure(stem) === 1 && endsCvc(stem)) return `${stem}e`
  return stem
}

/** A final y becomes i when the stem has a vowel, so "battery" meets "batteries". */
function stepY(word: string): string {
  return word.endsWith('y') && hasVowel(word.slice(0, -1)) ? `${word.slice(0, -1)}i` : word
}

/** A final e goes unless the stem is short and ends consonant, vowel, consonant: "charge" loses it, "file" keeps it. */
function stepFinalE(word: string): string {
  if (!word.endsWith('e')) return word
  const stem = word.slice(0, -1)
  const m = measure(stem)
  return m > 1 || (m === 1 && !endsCvc(stem)) ? stem : word
}

/** Reduce a word to its stem. Words of three letters or fewer, and anything with a digit, are left alone. */
export function stem(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word
  const irregular = IRREGULAR[word]
  if (irregular !== undefined) return stepFinalE(stepY(irregular))
  return stepFinalE(stepY(stepPast(stepPlural(word))))
}

/** The search terms of a text: tokens with stopwords removed, each stemmed. */
export function terms(text: string): string[] {
  return tokenize(text)
    .filter((token) => !STOPWORDS.has(token))
    .map(stem)
}

/**
 * Edit distance where a swap of two neighboring letters counts as one edit,
 * alongside an insertion, a deletion and a substitution. Returns max + 1 as
 * soon as the distance is known to pass max.
 */
export function editDistance(a: string, b: string, max: number = 2): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let before: number[] = []
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let value = Math.min((previous[j] as number) + 1, (current[j - 1] as number) + 1, (previous[j - 1] as number) + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, (before[j - 2] as number) + 1)
      current.push(value)
      if (value < best) best = value
    }
    if (best > max) return max + 1
    before = previous
    previous = current
  }
  const distance = previous[b.length] as number
  return distance > max ? max + 1 : distance
}
