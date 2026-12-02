import { describe, it, expect } from 'vitest'
import {
  rankMatch,
  foldTransliteration,
  foldCompoundText,
  boundedLevenshtein,
  fuzzyTokenMatch,
} from '../utils/searchEngine.js'

describe('Search Engine Transliteration & Bounded Fuzzy Fallback', () => {
  it('folds common Indic-to-Latin transliteration variations', () => {
    expect(foldTransliteration('Aaj')).toBe('aj')
    expect(foldTransliteration('Deepak')).toBe('dipak')
    expect(foldTransliteration('Noor')).toBe('nur')
    expect(foldTransliteration('Phir')).toBe('fir')
    expect(foldTransliteration('Khushi')).toBe('kusi')
    expect(foldTransliteration('Ghazal')).toBe('gazal')
    expect(foldCompoundText('Tum Hi Ho')).toBe('tumhiho')
  })

  it('matches transliterated and compound Romanized queries via rankMatch', () => {
    expect(rankMatch('kesaria', 'Kesariya', { artist: 'Arijit Singh' })).not.toBeNull()
    expect(rankMatch('tumhiho', 'Tum Hi Ho', { artist: 'Arijit Singh' })).not.toBeNull()
    expect(rankMatch('sreya', 'Shreya Ghoshal')).not.toBeNull()
    expect(rankMatch('fir le aya dil', 'Phir Le Aya Dil')).not.toBeNull()
  })

  it('supports bounded Levenshtein typo tolerance while rejecting unrelated anagrams', () => {
    expect(boundedLevenshtein('blinding', 'blnding', 2)).toBe(1)
    expect(fuzzyTokenMatch('blnding', 'blinding')).toBe(true)
    expect(rankMatch('blnding', 'Blinding Lights')).not.toBeNull()

    // Anagrams remain rejected
    expect(rankMatch('ghilt', 'Lights')).toBeNull()
    expect(rankMatch('headradio', 'Radiohead')).toBeNull()
  })
})
