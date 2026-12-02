/**
 * Sangita Unified Search & Ranking Engine
 * Implements the 6-tier ranking specification across Web and Android,
 * plus multilingual transliteration folding and bounded Levenshtein typo fallback.
 */

/**
 * Normalizes text for search matching:
 * 1. NFD decomposition to split Latin diacritics into combining marks.
 * 2. Strip ONLY Latin combining diacritics (U+0300..U+036F), then re-compose with NFC.
 *    CRITICAL: Preserves Indic/Kannada vowel signs and viramas (U+0900..U+0D7F / U+0C80..U+0CFF).
 * 3. Normalize punctuation to spaces.
 * 4. Collapse whitespace and convert to lowercase.
 */
export function normalizeSearchText(text) {
  if (text == null) return '';
  const s = String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
  return s
    .replace(/[-_.,!?'"()[\]{}/\\:;]/g, ' ') // Punctuation to space
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Splits normalized text into whitespace-delimited tokens.
 */
export function tokenizeSearchText(text) {
  const norm = normalizeSearchText(text);
  return norm ? norm.split(' ').filter(Boolean) : [];
}

/**
 * Applies Indic-to-Latin phonetic transliteration folding on normalized text:
 * - aa -> a, ee -> i, oo -> u
 * - ph -> f, kh -> k, gh -> g, sh -> s
 * - iya -> ia (handles kesariya <-> kesaria)
 */
export function foldTransliteration(text) {
  const norm = normalizeSearchText(text);
  if (!norm) return '';
  return norm
    .replace(/aa/g, 'a')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/sh/g, 's')
    .replace(/iya\b/g, 'ia');
}

/**
 * Strips all whitespace from transliteration-folded text for compound matching
 * (e.g., "tum hi ho" <-> "tumhiho").
 */
export function foldCompoundText(text) {
  return foldTransliteration(text).replace(/\s+/g, '');
}

/**
 * Computes bounded Levenshtein distance between two strings, returning Infinity
 * if the edit distance exceeds maxDist.
 */
export function boundedLevenshtein(a, b, maxDist = 2) {
  if (a === b) return 0;
  if (!a || !b) return Math.max(a.length, b.length) <= maxDist ? Math.max(a.length, b.length) : Infinity;
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return Infinity;

  let prev = new Array(lenB + 1);
  let curr = new Array(lenB + 1);
  for (let j = 0; j <= lenB; j++) prev[j] = j;

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return Infinity;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB] <= maxDist ? prev[lenB] : Infinity;
}

/**
 * Checks if a query token fuzzy-matches a target token within bounded edit distance:
 * - Requires token length >= 4
 * - maxDist = 1 for 4..6 char tokens, 2 for 7+ char tokens
 */
export function fuzzyTokenMatch(qToken, tToken) {
  if (!qToken || !tToken || qToken.length < 4 || tToken.length < 4) return false;
  const maxDist = qToken.length >= 7 ? 2 : 1;
  return boundedLevenshtein(qToken, tToken, maxDist) <= maxDist;
}

/**
 * Check if query tokens match target tokens in strictly ordered sequence as prefixes or exact matches.
 */
function matchOrderedTokens(queryTokens, targetTokens) {
  if (queryTokens.length === 0) return true;
  if (targetTokens.length === 0) return false;

  let targetIdx = 0;
  for (let qIdx = 0; qIdx < queryTokens.length; qIdx++) {
    const qToken = queryTokens[qIdx];
    let matched = false;
    while (targetIdx < targetTokens.length) {
      const tToken = targetTokens[targetIdx];
      targetIdx++;
      if (tToken.startsWith(qToken)) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return true;
}

function matchTransliterationOrFuzzy(normQuery, queryTokens, normPrimary, primaryTokens, normArtist, artistTokens, otherFields) {
  const foldedQuery = foldTransliteration(normQuery);
  const foldedQueryCompound = foldedQuery.replace(/\s+/g, '');
  const foldedQueryTokens = foldedQuery ? foldedQuery.split(' ').filter(Boolean) : [];

  const checkFolded = (text) => {
    if (!text) return false;
    const folded = foldTransliteration(text);
    if (!folded) return false;
    if (folded === foldedQuery || folded.startsWith(foldedQuery)) return true;
    const tokens = folded.split(' ').filter(Boolean);
    if (tokens.some(t => t.startsWith(foldedQuery))) return true;
    if (foldedQueryTokens.length > 1 && matchOrderedTokens(foldedQueryTokens, tokens)) return true;
    if (foldedQueryCompound.length >= 4 && folded.replace(/\s+/g, '').includes(foldedQueryCompound)) return true;
    return false;
  };

  if (checkFolded(normPrimary)) {
    return { tier: 6, matchLength: normPrimary.length, matchType: 'transliteration' };
  }
  if (checkFolded(normArtist)) {
    return { tier: 6, matchLength: normArtist.length, matchType: 'transliteration' };
  }
  for (const f of otherFields) {
    if (checkFolded(f)) {
      return { tier: 6, matchLength: String(f).length, matchType: 'transliteration' };
    }
  }

  // Bounded Levenshtein fuzzy fallback for queries >= 4 characters
  if (normQuery.length >= 4 && queryTokens.length > 0) {
    const candidateTokens = [
      ...primaryTokens,
      ...artistTokens,
      ...otherFields.flatMap(f => tokenizeSearchText(f))
    ];
    const foldedCandidates = candidateTokens.map(t => foldTransliteration(t));
    const allTokensFuzzyMatched = queryTokens.every((qt, idx) => {
      if (qt.length < 4) {
        return candidateTokens.some(tt => tt.startsWith(qt));
      }
      const fqt = foldedQueryTokens[idx] || qt;
      return candidateTokens.some((tt, tIdx) =>
        tt.startsWith(qt) ||
        fuzzyTokenMatch(qt, tt) ||
        fuzzyTokenMatch(fqt, foldedCandidates[tIdx])
      );
    });
    if (allTokensFuzzyMatched) {
      return { tier: 6, matchLength: normPrimary.length, matchType: 'fuzzy' };
    }
    // Single compound word vs multi-word title (e.g. "tumhiho" vs "tum hi ho")
    if (queryTokens.length === 1 && normPrimary) {
      const compoundPrimary = foldCompoundText(normPrimary);
      if (fuzzyTokenMatch(foldedQueryCompound, compoundPrimary)) {
        return { tier: 6, matchLength: normPrimary.length, matchType: 'fuzzy' };
      }
    }
  }

  return null;
}

/**
 * Evaluates match tier for a query against a primary text (e.g. title)
 * and optional secondary metadata fields (artist, album, description, curator, etc.).
 *
 * Ranking Tiers:
 * Tier 1: Exact match on primary text (normalized query === normalized title)
 * Tier 2: Word prefix match on primary text (a word in title starts with query, or query starts with title)
 * Tier 3: Ordered token match on primary text (all query tokens match words in title in sequential order)
 * Tier 4: Contiguous substring match on primary text
 * Tier 5: Secondary match: Artist (exact, prefix, or ordered tokens on artist, or artist + title token combination)
 * Tier 6: Secondary match: Other metadata (album, description, curator, folder), plus transliteration & bounded fuzzy fallback
 * Returns { tier: number, matchLength: number } or null if no match.
 */
export function rankMatch(query, primaryText, secondaryFields = {}) {
  const normQuery = normalizeSearchText(query);
  if (!normQuery) {
    return { tier: 0, matchLength: 0 };
  }

  const queryTokens = tokenizeSearchText(normQuery);
  const normPrimary = secondaryFields.normPrimary !== undefined ? secondaryFields.normPrimary : normalizeSearchText(primaryText);
  const primaryTokens = secondaryFields.primaryTokens || tokenizeSearchText(normPrimary);

  // 1. Tier 1: Exact Match on Primary Title
  if (normPrimary && normPrimary === normQuery) {
    return { tier: 1, matchLength: normPrimary.length };
  }

  // 2. Tier 2: Word Prefix Match on Primary Title
  if (normPrimary) {
    if (normPrimary.startsWith(normQuery)) {
      return { tier: 2, matchLength: normPrimary.length };
    }
    if (primaryTokens.some(token => token.startsWith(normQuery))) {
      return { tier: 2, matchLength: normPrimary.length };
    }
  }

  // 3. Tier 3: Ordered Token Match on Primary Title
  if (queryTokens.length > 1 && primaryTokens.length >= queryTokens.length) {
    if (matchOrderedTokens(queryTokens, primaryTokens)) {
      return { tier: 3, matchLength: normPrimary.length };
    }
  }

  // 4. Tier 4: Contiguous Substring Match on Primary Title
  if (normPrimary && normPrimary.includes(normQuery)) {
    return { tier: 4, matchLength: normPrimary.length };
  }

  // Normalize secondary metadata
  const artistText = secondaryFields.artist || '';
  const normArtist = secondaryFields.normArtist !== undefined ? secondaryFields.normArtist : normalizeSearchText(artistText);
  const artistTokens = secondaryFields.artistTokens || tokenizeSearchText(normArtist);

  // 5. Tier 5: Secondary Match: Artist
  if (normArtist) {
    if (normArtist === normQuery || normArtist.startsWith(normQuery) || artistTokens.some(t => t.startsWith(normQuery))) {
      return { tier: 5, matchLength: normArtist.length };
    }
    if (normArtist.includes(normQuery)) {
      return { tier: 5, matchLength: normArtist.length };
    }
    // Cross-match: query tokens split between artist and title in order
    if (queryTokens.length > 1) {
      const combinedTokens = [...artistTokens, ...primaryTokens];
      const combinedAlt = [...primaryTokens, ...artistTokens];
      if (matchOrderedTokens(queryTokens, combinedTokens) || matchOrderedTokens(queryTokens, combinedAlt)) {
        return { tier: 5, matchLength: normArtist.length + normPrimary.length };
      }
    }
  }

  // 6. Tier 6: Secondary Match: Other metadata (album, description, curator, folder)
  const otherFields = [
    secondaryFields.album,
    secondaryFields.description,
    secondaryFields.curator,
    secondaryFields.owner,
    secondaryFields.folder,
    secondaryFields.path
  ].filter(Boolean);

  for (const field of otherFields) {
    const normField = normalizeSearchText(field);
    if (!normField) continue;
    const fieldTokens = tokenizeSearchText(normField);

    if (normField === normQuery || normField.startsWith(normQuery) || fieldTokens.some(t => t.startsWith(normQuery))) {
      return { tier: 6, matchLength: normField.length };
    }
    if (normField.includes(normQuery)) {
      return { tier: 6, matchLength: normField.length };
    }
    if (queryTokens.length > 1 && matchOrderedTokens(queryTokens, fieldTokens)) {
      return { tier: 6, matchLength: normField.length };
    }
  }

  // Multi-field token match (every query token appears as a word prefix in one of the fields)
  if (queryTokens.length > 0) {
    const allTokens = [...primaryTokens, ...artistTokens];
    for (const f of otherFields) {
      allTokens.push(...tokenizeSearchText(f));
    }
    const allQueryTokensMatched = queryTokens.every(qToken =>
      allTokens.some(tToken => tToken.startsWith(qToken) || tToken.includes(qToken))
    );
    if (allQueryTokensMatched) {
      return { tier: 6, matchLength: normPrimary.length };
    }
  }

  // 7. Transliteration folding & bounded Levenshtein typo fallback
  return matchTransliterationOrFuzzy(
    normQuery,
    queryTokens,
    normPrimary,
    primaryTokens,
    normArtist,
    artistTokens,
    otherFields
  );
}

/**
 * Deterministic tie-breaker comparator for ranked search results.
 */
export function compareSearchResults(a, b, normQuery) {
  // 1. Lower tier wins (1 is best, 6 is lowest)
  if (a.matchTier !== b.matchTier) {
    return a.matchTier - b.matchTier;
  }
  // 2. Length difference to query length (shorter distance wins)
  const qLen = normQuery ? normQuery.length : 0;
  const normA = normalizeSearchText(a.matchTitle);
  const normB = normalizeSearchText(b.matchTitle);
  const aDist = Math.abs(normA.length - qLen);
  const bDist = Math.abs(normB.length - qLen);
  if (aDist !== bDist) {
    return aDist - bDist;
  }
  // 3. Deterministic lexicographical UTF-16 code-unit order of normalized title
  if (normA !== normB) {
    return normA < normB ? -1 : 1;
  }
  // 4. Deterministic lexicographical UTF-16 code-unit ID tie-breaker
  const idA = String(a.matchId || '');
  const idB = String(b.matchId || '');
  if (idA !== idB) {
    return idA < idB ? -1 : 1;
  }
  return 0;
}

/**
 * Backward-compatible helper replacement for matchIndividualLetters.
 * Strictly adheres to the ranking specification and rejects arbitrary anagrams.
 */
export function matchIndividualLetters(query, ...fields) {
  if (!query || typeof query !== 'string') return true;
  const q = query.trim();
  if (!q) return true;

  const validFields = fields.filter(f => f != null && f !== false && f !== 'song' && f !== 'artist' && f !== 'playlist');
  if (validFields.length === 0) return false;

  const primary = validFields[0];
  const secondary = {
    artist: validFields[1] || '',
    album: validFields[2] || '',
    description: validFields[3] || '',
    curator: validFields[4] || '',
    owner: validFields[5] || ''
  };

  const result = rankMatch(q, primary, secondary);
  if (result !== null) return true;

  // Also check if any other field satisfies ranking as primary
  for (let i = 1; i < validFields.length; i++) {
    const altResult = rankMatch(q, validFields[i], { secondary: primary });
    if (altResult !== null) return true;
  }

  return false;
}
