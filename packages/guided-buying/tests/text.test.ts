import { describe, expect, it } from 'vitest'
import { editDistance, normalize, stem, terms, tokenize } from '../src/text.js'

describe('text tools', () => {
  it('stems a plural or an inflected form to the same stem as its catalog word', () => {
    const pairs: [string, string][] = [
      ['laptops', 'laptop'],
      ['displays', 'display'],
      ['batteries', 'battery'],
      ['boxes', 'box'],
      ['brushes', 'brush'],
      ['glasses', 'glass'],
      ['shelves', 'shelf'],
      ['mice', 'mouse'],
      ['filing', 'file'],
      ['charging', 'charge'],
      ['wired', 'wire'],
      ['folding', 'fold'],
      ['shipping', 'ship'],
      ['supplies', 'supply'],
      ['cables', 'cable'],
      ['tissues', 'tissue'],
      ['sizes', 'size']
    ]
    for (const [a, b] of pairs) expect(stem(a), `${a} and ${b}`).toBe(stem(b))
  })

  it('leaves short words, words with digits and words that only look plural alone', () => {
    expect(stem('usb')).toBe('usb')
    expect(stem('4k')).toBe('4k')
    expect(stem('1080p')).toBe('1080p')
    expect(stem('wireless')).toBe('wireless')
    expect(stem('lens')).toBe('lens')
    expect(stem('scissors')).toBe('scissors')
  })

  it('reads sizes and units the way people type them', () => {
    expect(tokenize('27in monitor')).toEqual(['27', 'inch', 'monitor'])
    expect(tokenize('27" Monitor')).toEqual(['27', 'inch', 'monitor'])
    expect(tokenize('12x12x12 box')).toEqual(['12', 'by', '12', 'by', '12', 'box'])
    expect(tokenize('Beakers, 1,000 mL')).toEqual(['beakers', '1000', 'ml'])
    expect(tokenize('1.7 cubic foot')).toEqual(['1.7', 'cubic', 'ft'])
    expect(tokenize('8 feet')).toEqual(['8', 'ft'])
    expect(tokenize('4K 512gb 20v')).toEqual(['4k', '512', 'gb', '20', 'v'])
    expect(normalize('Sit-stand desk, 60 inch')).toBe('sit stand desk 60 inch')
  })

  it('drops stopwords and stems what is left', () => {
    expect(terms('I need some laptops for the new hires')).toEqual(['laptop', 'hire'])
    expect(terms('Labels, 4 by 6')).toEqual(['label', '4', '6'])
  })

  it('counts a swap of two neighboring letters as one edit', () => {
    expect(editDistance('laptop', 'laptop')).toBe(0)
    expect(editDistance('laptpo', 'laptop')).toBe(1)
    expect(editDistance('moniter', 'monitor')).toBe(1)
    expect(editDistance('lapto', 'laptop')).toBe(1)
    expect(editDistance('keybaord', 'keyboard')).toBe(1)
    expect(editDistance('chair', 'table', 2)).toBe(3)
  })
})
