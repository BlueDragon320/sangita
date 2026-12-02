import { describe, it, expect } from 'vitest'
import fixtures from './fixtures/search_parity_fixtures.json'
import { rankMatch, compareSearchResults, normalizeSearchText } from '../utils/searchEngine.js'

describe('Search Parity Fixtures', () => {
  it.each(fixtures.cases)('$name', ({ query, expectedIds }) => {
    const normQ = normalizeSearchText(query)
    const matches = []

    for (const item of fixtures.catalog) {
      const rank = rankMatch(query, item.title, {
        artist: item.artist,
        album: item.album,
        path: item.path,
      })
      if (rank !== null) {
        matches.push({
          ...item,
          matchTier: rank.tier,
          matchTitle: item.title,
          matchId: item.id,
        })
      }
    }

    matches.sort((a, b) => compareSearchResults(a, b, normQ))
    expect(matches.map((m) => m.id)).toEqual(expectedIds)
  })
})
