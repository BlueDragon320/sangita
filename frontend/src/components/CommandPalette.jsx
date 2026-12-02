import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import './CommandPalette.css'
import {
  rankMatch,
  compareSearchResults,
  normalizeSearchText
} from '../utils/searchEngine.js'

const MAX_RECENT_SEARCHES = 8

function formatMsTimestamp(ms) {
  const sec = Math.max(0, Math.floor((ms || 0) / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

function getRecentStorageKey(username) {
  return `sangita_recent_searches_${username || 'guest'}`
}

function readRecentSearches(username) {
  try {
    const raw = localStorage.getItem(getRecentStorageKey(username))
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeRecentSearches(username, list) {
  try {
    localStorage.setItem(getRecentStorageKey(username), JSON.stringify(list))
  } catch {}
}

function HighlightSnippet({ text, query }) {
  if (!text) return null
  const q = (query || '').trim()
  if (!q) return <span>{text}</span>
  const idx = text.toLowerCase().indexOf(q.toLowerCase())
  if (idx === -1) return <span>{text}</span>
  return (
    <span>
      {text.slice(0, idx)}
      <mark className="cp-snippet-highlight">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </span>
  )
}

export default function CommandPalette({
  isOpen,
  onClose,
  token,
  username,
  playlists = {},
  trackMetadata = {},
  favorites = [],
  savedArtists = [],
  discoverPlaylists = [],
  onPlayTrack,
  onSelectArtist,
  onSelectPlaylist,
}) {
  const [query, setQuery] = useState('')
  const [artistFilter, setArtistFilter] = useState('')
  const [formatFilter, setFormatFilter] = useState('all') // 'all' | 'mp3' | 'm4a'
  const [hasLyricsOnly, setHasLyricsOnly] = useState(false)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [unplayedOnly, setUnplayedOnly] = useState(false)

  const [remoteResults, setRemoteResults] = useState(null)
  const [suggestions, setSuggestions] = useState([])
  const [loading, setLoading] = useState(false)
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [recentSearches, setRecentSearches] = useState(() => readRecentSearches(username))

  const inputRef = useRef(null)
  const itemRefs = useRef([])

  useEffect(() => {
    setRecentSearches(readRecentSearches(username))
  }, [username])

  useEffect(() => {
    if (isOpen) {
      setSelectedIdx(0)
      setTimeout(() => inputRef.current?.focus(), 10)
    }
  }, [isOpen])

  const recordRecentSearch = useCallback((qText) => {
    const trimmed = (qText || '').trim()
    if (!trimmed) return
    setRecentSearches(prev => {
      const next = [trimmed, ...prev.filter(x => x.toLowerCase() !== trimmed.toLowerCase())].slice(0, MAX_RECENT_SEARCHES)
      writeRecentSearches(username, next)
      return next
    })
  }, [username])

  const handleClearHistory = useCallback(() => {
    setRecentSearches([])
    try {
      localStorage.removeItem(getRecentStorageKey(username))
    } catch {}
  }, [username])

  // 150ms debounced /api/v2/search + /api/v2/search/suggest with AbortController
  useEffect(() => {
    if (!isOpen) return
    const trimmed = query.trim()
    const hasFilter = Boolean(artistFilter.trim() || formatFilter !== 'all' || hasLyricsOnly || favoritesOnly || unplayedOnly)
    if (!trimmed && !hasFilter) {
      setRemoteResults(null)
      setSuggestions([])
      setLoading(false)
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(async () => {
      if (!token) {
        setRemoteResults(null)
        return
      }
      setLoading(true)
      try {
        const params = new URLSearchParams({
          q: trimmed,
          types: 'track,artist,playlist,lyrics',
          limit: '20',
        })
        if (artistFilter.trim()) params.set('artist', artistFilter.trim())
        if (formatFilter !== 'all') params.set('format', formatFilter)
        if (hasLyricsOnly) params.set('has_lyrics', 'true')
        if (favoritesOnly) params.set('favorites', 'true')
        if (unplayedOnly) params.set('unplayed', 'true')

        const headers = { Authorization: `Bearer ${token}` }
        const [searchRes, suggestRes] = await Promise.allSettled([
          fetch(`/api/v2/search?${params.toString()}`, { headers, signal: controller.signal }),
          trimmed.length >= 2
            ? fetch(`/api/v2/search/suggest?q=${encodeURIComponent(trimmed)}`, { headers, signal: controller.signal })
            : Promise.resolve(null),
        ])

        if (controller.signal.aborted) return

        if (searchRes.status === 'fulfilled' && searchRes.value?.ok) {
          const data = await searchRes.value.json()
          if (!controller.signal.aborted) {
            setRemoteResults(data)
          }
        } else {
          setRemoteResults(null)
        }

        if (suggestRes.status === 'fulfilled' && suggestRes.value?.ok) {
          const sData = await suggestRes.value.json()
          if (!controller.signal.aborted) {
            setSuggestions(Array.isArray(sData) ? sData : (sData?.suggestions || []))
          }
        } else {
          setSuggestions([])
        }
      } catch {
        if (!controller.signal.aborted) {
          setRemoteResults(null)
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    }, 150)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [isOpen, query, artistFilter, formatFilter, hasLyricsOnly, favoritesOnly, unplayedOnly, token])

  // Build local fallback catalog
  const localCatalog = useMemo(() => {
    const tracksMap = new Map()
    const addTrack = (p, plName = '') => {
      if (!p || tracksMap.has(p)) return
      const meta = trackMetadata[p] || {}
      const filename = p.split('/').pop().replace(/\.[^/.]+$/, '')
      const title = meta.title || filename
      const extMatch = p.toLowerCase().match(/\.([a-z0-9]+)$/)
      tracksMap.set(p, {
        id: p,
        path: p,
        title,
        name: title,
        artist: meta.artist || meta.playlist || meta.folder_name || plName || '',
        album: meta.album || '',
        playlist: plName || meta.playlist || meta.folder_name || 'Library',
        has_lyrics: Boolean(meta.has_lyrics),
        plays: meta.plays ?? meta.play_count ?? 0,
        play_count: meta.plays ?? meta.play_count ?? 0,
        format: (meta.format || (extMatch ? extMatch[1] : '')).toLowerCase(),
      })
    }

    Object.entries(playlists || {}).forEach(([plName, paths]) => {
      if (Array.isArray(paths)) paths.forEach(p => typeof p === 'string' && addTrack(p, plName))
    })
    Object.keys(trackMetadata || {}).forEach(p => addTrack(p))

    const artistsMap = new Map()
    ;(savedArtists || []).forEach(a => {
      const name = typeof a === 'object' ? (a.name || a.id) : a
      if (name && !artistsMap.has(name.toLowerCase())) {
        artistsMap.set(name.toLowerCase(), {
          id: typeof a === 'object' ? (a.id || name) : name,
          name,
          track_count: typeof a === 'object' ? (a.track_count ?? 0) : 0,
        })
      }
    })
    tracksMap.forEach(t => {
      if (t.artist && !artistsMap.has(t.artist.toLowerCase())) {
        artistsMap.set(t.artist.toLowerCase(), {
          id: encodeURIComponent(t.artist),
          name: t.artist,
          track_count: 1,
        })
      }
    })

    const plList = []
    const seenPl = new Set()
    Object.entries(playlists || {}).forEach(([name, paths]) => {
      if (name === 'Favorites' || seenPl.has(name)) return
      seenPl.add(name)
      plList.push({ id: name, name, title: name, track_count: Array.isArray(paths) ? paths.length : 0 })
    })
    ;(discoverPlaylists || []).forEach(pl => {
      const title = pl?.title || pl?.name
      if (title && !seenPl.has(title)) {
        seenPl.add(title)
        plList.push({ ...pl, name: title, title })
      }
    })

    return {
      tracks: Array.from(tracksMap.values()),
      artists: Array.from(artistsMap.values()),
      playlists: plList,
    }
  }, [playlists, trackMetadata, savedArtists, discoverPlaylists])

  const favSet = useMemo(() => {
    const s = new Set()
    ;(favorites || []).forEach(f => {
      const p = typeof f === 'string' ? f : f?.path
      if (p) s.add(p)
    })
    return s
  }, [favorites])

  const grouped = useMemo(() => {
    const trimmed = query.trim()
    const hasFilter = Boolean(artistFilter.trim() || formatFilter !== 'all' || hasLyricsOnly || favoritesOnly || unplayedOnly)
    if (!trimmed && !hasFilter) {
      return { topResult: null, tracks: [], artists: [], playlists: [], lyrics: [] }
    }

    const normQ = normalizeSearchText(trimmed)
    const artistFilterLower = artistFilter.trim().toLowerCase()

    const applyTrackFilters = (t) => {
      if (artistFilterLower && !(t.artist || '').toLowerCase().includes(artistFilterLower)) return false
      if (formatFilter !== 'all') {
        const fmt = (t.format || (t.path || '').split('.').pop() || '').toLowerCase()
        if (fmt !== formatFilter) return false
      }
      if (hasLyricsOnly && !t.has_lyrics) return false
      if (favoritesOnly && !favSet.has(t.path)) return false
      if (unplayedOnly && (t.plays ?? t.play_count ?? 0) > 0) return false
      return true
    }

    // Prefer remote /api/v2/search results if available, otherwise compute locally
    let tracks = []
    let artists = []
    let plMatches = []
    let lyrics = []

    if (remoteResults) {
      const rTracks = remoteResults.tracks || remoteResults.results?.tracks || []
      const rArtists = remoteResults.artists || remoteResults.results?.artists || []
      const rPlaylists = remoteResults.playlists || remoteResults.results?.playlists || []
      const rLyrics = remoteResults.lyrics || remoteResults.results?.lyrics || []

      tracks = rTracks.map(t => {
        const path = t.path || t.track_path || t.id || ''
        const title = t.title || t.name || (path ? path.split('/').pop().replace(/\.[^/.]+$/, '') : 'Track')
        const plays = t.plays ?? t.play_count ?? 0
        return {
          ...t,
          path,
          name: title,
          title,
          artist: t.artist || t.playlist || t.folder_name || '',
          plays,
          play_count: plays,
          matchTier: t.matchTier ?? 1,
          matchTitle: title,
          matchId: path,
        }
      }).filter(applyTrackFilters)

      artists = rArtists.map(a => ({
        ...a,
        matchTier: a.matchTier ?? 2,
        matchTitle: a.name || '',
        matchId: a.id || a.name || '',
      }))
      plMatches = rPlaylists.map(p => ({
        ...p,
        name: p.title || p.name,
        title: p.title || p.name,
        matchTier: p.matchTier ?? 2,
        matchTitle: p.title || p.name || '',
        matchId: p.id || p.title || p.name || '',
      }))
      lyrics = rLyrics
    } else {
      for (const t of localCatalog.tracks) {
        if (!applyTrackFilters(t)) continue
        if (!trimmed) {
          tracks.push({ ...t, matchTier: 1, matchTitle: t.title, matchId: t.path })
          continue
        }
        const rank = rankMatch(trimmed, t.title, {
          artist: t.artist,
          album: t.album,
          folder: t.playlist,
          path: t.path,
        })
        if (rank !== null) {
          tracks.push({ ...t, matchTier: rank.tier, matchTitle: t.title, matchId: t.path })
        }
      }
      tracks.sort((a, b) => compareSearchResults(a, b, normQ))

      if (trimmed) {
        for (const a of localCatalog.artists) {
          if (artistFilterLower && !a.name.toLowerCase().includes(artistFilterLower)) continue
          const rank = rankMatch(trimmed, a.name)
          if (rank !== null) {
            artists.push({ ...a, matchTier: rank.tier, matchTitle: a.name, matchId: a.id || a.name })
          }
        }
        artists.sort((a, b) => compareSearchResults(a, b, normQ))

        for (const p of localCatalog.playlists) {
          const rank = rankMatch(trimmed, p.title, { curator: p.curator, description: p.description })
          if (rank !== null) {
            plMatches.push({ ...p, matchTier: rank.tier, matchTitle: p.title, matchId: p.id || p.title })
          }
        }
        plMatches.sort((a, b) => compareSearchResults(a, b, normQ))
      }
    }

    const topCandidates = [
      ...tracks.slice(0, 1).map(item => ({ type: 'track', item })),
      ...artists.slice(0, 1).map(item => ({ type: 'artist', item })),
      ...plMatches.slice(0, 1).map(item => ({ type: 'playlist', item })),
    ]
    topCandidates.sort((a, b) => (a.item.matchTier ?? 9) - (b.item.matchTier ?? 9))
    const rawTop = remoteResults?.top_result
    let normalizedTop = null
    if (rawTop && typeof rawTop === 'object') {
      if (rawTop.item && typeof rawTop.item === 'object' && rawTop.type) {
        normalizedTop = rawTop
      } else {
        const inferredType = rawTop.type || (rawTop.snippet ? 'lyrics' : (rawTop.path || rawTop.track_path) ? 'track' : rawTop.track_count !== undefined && !rawTop.bio ? 'playlist' : 'artist')
        normalizedTop = { type: inferredType, item: rawTop }
      }
    }
    const topResult = normalizedTop || topCandidates[0] || null

    return {
      topResult,
      tracks: tracks.slice(0, 8),
      artists: artists.slice(0, 5),
      playlists: plMatches.slice(0, 5),
      lyrics: lyrics.slice(0, 6),
    }
  }, [query, artistFilter, formatFilter, hasLyricsOnly, favoritesOnly, unplayedOnly, remoteResults, localCatalog, favSet])

  const flatItems = useMemo(() => {
    const items = []
    if (grouped.topResult) items.push({ section: 'top', ...grouped.topResult })
    grouped.tracks.forEach(item => items.push({ section: 'tracks', type: 'track', item }))
    grouped.artists.forEach(item => items.push({ section: 'artists', type: 'artist', item }))
    grouped.playlists.forEach(item => items.push({ section: 'playlists', type: 'playlist', item }))
    grouped.lyrics.forEach(item => items.push({ section: 'lyrics', type: 'lyrics', item }))
    return items
  }, [grouped])

  const reportClick = useCallback((clickedType, clickedId) => {
    if (!token || !query.trim()) return
    fetch('/api/v2/search/click', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        query: query.trim(),
        clicked_type: clickedType,
        clicked_id: String(clickedId || ''),
      }),
    }).catch(() => {})
  }, [token, query])

  const activateEntry = useCallback((entry) => {
    if (!entry) return
    recordRecentSearch(query)
    if (entry.type === 'track') {
      const t = entry.item
      reportClick('track', t.path || t.id)
      onPlayTrack?.(t, 0, 'search')
      onClose?.()
    } else if (entry.type === 'lyrics') {
      const l = entry.item
      const startSec = Math.max(0, ((l.start_ms ?? 0) - 2000) / 1000)
      const trackObj = {
        id: l.track_id || l.path,
        path: l.path || l.track_path,
        name: l.title || l.name || (l.path ? l.path.split('/').pop().replace(/\.[^/.]+$/, '') : 'Track'),
        title: l.title || l.name,
        artist: l.artist || '',
        playlist: l.playlist || 'Search',
      }
      reportClick('lyrics', trackObj.path)
      onPlayTrack?.(trackObj, startSec, 'search')
      onClose?.()
    } else if (entry.type === 'artist') {
      const a = entry.item
      reportClick('artist', a.id || a.name)
      onSelectArtist?.(a.id || a.name, a.name, a)
      onClose?.()
    } else if (entry.type === 'playlist') {
      const p = entry.item
      reportClick('playlist', p.id || p.name)
      onSelectPlaylist?.(p.title || p.name, p)
      onClose?.()
    }
  }, [query, recordRecentSearch, reportClick, onPlayTrack, onSelectArtist, onSelectPlaylist, onClose])

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose?.()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (flatItems.length === 0) return
      setSelectedIdx(prev => {
        const next = (prev + 1) % flatItems.length
        itemRefs.current[next]?.scrollIntoView?.({ block: 'nearest' })
        return next
      })
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (flatItems.length === 0) return
      setSelectedIdx(prev => {
        const next = (prev - 1 + flatItems.length) % flatItems.length
        itemRefs.current[next]?.scrollIntoView?.({ block: 'nearest' })
        return next
      })
    } else if (e.key === 'Enter' && flatItems[selectedIdx]) {
      e.preventDefault()
      activateEntry(flatItems[selectedIdx])
    }
  }

  if (!isOpen) return null

  const hasQueryOrFilter = Boolean(query.trim() || artistFilter.trim() || formatFilter !== 'all' || hasLyricsOnly || favoritesOnly || unplayedOnly)
  let flatCounter = 0

  return (
    <div
      className="command-palette-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Global Search Command Palette"
      data-testid="command-palette"
    >
      <div
        className="command-palette-dialog"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="cp-search-bar">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="var(--text-dim)" aria-hidden="true">
            <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            className="cp-input"
            placeholder="Search tracks, artists, playlists, or lyrics lines..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelectedIdx(0)
            }}
            aria-label="Search tracks, artists, playlists, or lyrics"
            data-testid="command-palette-input"
          />
          {loading && <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Searching…</span>}
          <span className="cp-kbd">ESC</span>
        </div>

        {/* Interactive Filter Chips */}
        <div className="cp-filters-row" data-testid="cp-filter-chips">
          <input
            type="text"
            className="cp-artist-chip-input"
            placeholder="Filter artist..."
            value={artistFilter}
            onChange={(e) => setArtistFilter(e.target.value)}
            aria-label="Filter by artist"
            data-testid="cp-artist-filter"
          />
          {['all', 'mp3', 'm4a'].map(fmt => (
            <button
              key={fmt}
              type="button"
              className={`cp-chip ${formatFilter === fmt ? 'active' : ''}`}
              onClick={() => setFormatFilter(fmt)}
              data-testid={`cp-chip-format-${fmt}`}
            >
              {fmt === 'all' ? 'All Formats' : fmt.toUpperCase()}
            </button>
          ))}
          <button
            type="button"
            className={`cp-chip ${hasLyricsOnly ? 'active' : ''}`}
            onClick={() => setHasLyricsOnly(v => !v)}
            data-testid="cp-chip-lyrics"
          >
            Has Synced Lyrics
          </button>
          <button
            type="button"
            className={`cp-chip ${favoritesOnly ? 'active' : ''}`}
            onClick={() => setFavoritesOnly(v => !v)}
            data-testid="cp-chip-favorites"
          >
            Favorites Only
          </button>
          <button
            type="button"
            className={`cp-chip ${unplayedOnly ? 'active' : ''}`}
            onClick={() => setUnplayedOnly(v => !v)}
            data-testid="cp-chip-unplayed"
          >
            Unplayed
          </button>
        </div>

        <div className="cp-body">
          {/* Suggestions strip */}
          {suggestions.length > 0 && (
            <div data-testid="cp-suggestions">
              <div className="cp-section-header"><span>Suggestions</span></div>
              <div className="cp-recent-list">
                {suggestions.slice(0, 6).map((s, i) => {
                  const label = typeof s === 'string' ? s : (s.text || s.query || s.title)
                  return (
                    <button
                      key={`${label}-${i}`}
                      type="button"
                      className="cp-recent-pill"
                      onClick={() => setQuery(label)}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Recent Search History when input is empty */}
          {!query.trim() && recentSearches.length > 0 && (
            <div data-testid="cp-recent-searches">
              <div className="cp-section-header">
                <span>Recent Searches</span>
                <button
                  type="button"
                  onClick={handleClearHistory}
                  style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: '0.72rem', fontWeight: 700 }}
                  data-testid="cp-clear-history"
                >
                  Clear
                </button>
              </div>
              <div className="cp-recent-list">
                {recentSearches.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="cp-recent-pill"
                    onClick={() => setQuery(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!hasQueryOrFilter ? (
            <div className="cp-empty">
              Type to search songs, artists, playlists, or lyrics lines (transliteration & typo tolerant).
            </div>
          ) : flatItems.length === 0 ? (
            <div className="cp-empty" data-testid="cp-no-results">
              No results found for "{query || 'active filters'}".
            </div>
          ) : (
            <>
              {/* Top Result */}
              {grouped.topResult && (() => {
                const idx = flatCounter++
                const tr = grouped.topResult
                const title = tr.item?.title || tr.item?.name || ''
                const sub = tr.type === 'artist' ? 'Artist' : tr.type === 'playlist' ? 'Playlist' : (tr.item?.artist || tr.item?.playlist || tr.item?.folder_name || 'Track')
                return (
                  <div data-testid="cp-section-top">
                    <div className="cp-section-header"><span>Top Result</span></div>
                    <button
                      ref={el => (itemRefs.current[idx] = el)}
                      type="button"
                      className={`cp-result-item ${selectedIdx === idx ? 'selected' : ''}`}
                      onClick={() => activateEntry({ section: 'top', ...tr })}
                      data-testid="cp-top-result-item"
                    >
                      <div className="cp-result-main">
                        <div className="cp-result-title">{title}</div>
                        <div className="cp-result-sub">{sub}</div>
                      </div>
                      <span className="cp-result-badge">{tr.type.toUpperCase()}</span>
                    </button>
                  </div>
                )
              })()}

              {/* Tracks */}
              {grouped.tracks.length > 0 && (
                <div data-testid="cp-section-tracks">
                  <div className="cp-section-header"><span>Tracks</span></div>
                  {grouped.tracks.map((track) => {
                    const idx = flatCounter++
                    return (
                      <button
                        key={track.path || track.id || idx}
                        ref={el => (itemRefs.current[idx] = el)}
                        type="button"
                        className={`cp-result-item ${selectedIdx === idx ? 'selected' : ''}`}
                        onClick={() => activateEntry({ section: 'tracks', type: 'track', item: track })}
                        data-testid={`cp-track-item-${idx}`}
                      >
                        <div className="cp-result-main">
                          <div className="cp-result-title">{track.title || track.name}</div>
                          <div className="cp-result-sub">{track.artist || track.playlist || track.folder_name}</div>
                        </div>
                        <span className="cp-result-badge">PLAY</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* Artists */}
              {grouped.artists.length > 0 && (
                <div data-testid="cp-section-artists">
                  <div className="cp-section-header"><span>Artists</span></div>
                  {grouped.artists.map((artist) => {
                    const idx = flatCounter++
                    return (
                      <button
                        key={artist.id || artist.name}
                        ref={el => (itemRefs.current[idx] = el)}
                        type="button"
                        className={`cp-result-item ${selectedIdx === idx ? 'selected' : ''}`}
                        onClick={() => activateEntry({ section: 'artists', type: 'artist', item: artist })}
                      >
                        <div className="cp-result-main">
                          <div className="cp-result-title">{artist.name}</div>
                          <div className="cp-result-sub">{artist.track_count || 0} songs</div>
                        </div>
                        <span className="cp-result-badge">ARTIST</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* Playlists */}
              {grouped.playlists.length > 0 && (
                <div data-testid="cp-section-playlists">
                  <div className="cp-section-header"><span>Playlists</span></div>
                  {grouped.playlists.map((pl) => {
                    const idx = flatCounter++
                    return (
                      <button
                        key={pl.id || pl.name}
                        ref={el => (itemRefs.current[idx] = el)}
                        type="button"
                        className={`cp-result-item ${selectedIdx === idx ? 'selected' : ''}`}
                        onClick={() => activateEntry({ section: 'playlists', type: 'playlist', item: pl })}
                      >
                        <div className="cp-result-main">
                          <div className="cp-result-title">{pl.title || pl.name}</div>
                          <div className="cp-result-sub">{pl.track_count || 0} tracks</div>
                        </div>
                        <span className="cp-result-badge">PLAYLIST</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* Lyrics Matches */}
              {grouped.lyrics.length > 0 && (
                <div data-testid="cp-section-lyrics">
                  <div className="cp-section-header"><span>Lyrics Matches</span></div>
                  {grouped.lyrics.map((lm, lIdx) => {
                    const idx = flatCounter++
                    return (
                      <button
                        key={`${lm.path || lm.track_id}-${lm.start_ms}-${lIdx}`}
                        ref={el => (itemRefs.current[idx] = el)}
                        type="button"
                        className={`cp-result-item ${selectedIdx === idx ? 'selected' : ''}`}
                        onClick={() => activateEntry({ section: 'lyrics', type: 'lyrics', item: lm })}
                        data-testid={`cp-lyrics-item-${lIdx}`}
                      >
                        <div className="cp-result-main">
                          <div className="cp-result-title">
                            <HighlightSnippet text={lm.snippet || lm.line || lm.text} query={query} />
                          </div>
                          <div className="cp-result-sub">
                            {lm.title || lm.name} {lm.artist ? `• ${lm.artist}` : ''}
                          </div>
                        </div>
                        <span className="cp-result-badge">
                          {formatMsTimestamp(lm.start_ms)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
