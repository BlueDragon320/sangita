import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import './DiscoverView.css'
import {
  matchIndividualLetters,
  rankMatch,
  compareSearchResults,
  normalizeSearchText
} from '../utils/searchEngine.js'
import DiscoverSongRow from './discover/DiscoverSongRow.jsx'
import {
  ArtistAvatar,
  PlaylistThumb,
  DiscoverArtistCard,
  DiscoverPlaylistCard,
  isPlaylistName,
  isArtistName
} from './discover/DiscoverCards.jsx'

export { matchIndividualLetters, ArtistAvatar, PlaylistThumb, isPlaylistName, isArtistName }

const SONGS_VIRTUALIZATION_THRESHOLD = 50

export default function DiscoverView({
  token,
  playlists = {},
  trackMetadata = {},
  onSelectArtist,
  onSelectPlaylist,
  onPlayTracks,
  username,
  onSavePlaylist,
  onSaveArtist,
  onToggleSave,
  onAddToMyPlaylists,
  savedArtists: propSavedArtists = [],
  savedTracks: propSavedTracks = [],
  onToggleSaveArtist,
  onToggleSaveTrack,
  favorites = [],
  onToggleFavorite,
  onAddToPlaylist,
  onDownloadTrack,
  onToast,
  onLogout
}) {
  const [searchFilter, setSearchFilter] = useState('')
  const [formatFilter, setFormatFilter] = useState('all') // 'all' | 'mp3' | 'm4a'
  const [hasLyricsOnly, setHasLyricsOnly] = useState(false)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [unplayedOnly, setUnplayedOnly] = useState(false)
  const [v2SearchSongs, setV2SearchSongs] = useState(null)

  const [v2Artists, setV2Artists] = useState([])
  const [v2Playlists, setV2Playlists] = useState([])
  const [savedPlaylists, setSavedPlaylists] = useState(new Set())
  const [savedArtists, setSavedArtists] = useState(new Set())
  const [loading, setLoading] = useState(true)

  const activeTokenRef = useRef(token)
  activeTokenRef.current = token
  const abortControllerRef = useRef(null)
  const songsScrollRef = useRef(null)

  // Fetch from /api/v2/artists and /api/v2/playlists?discover=true
  useEffect(() => {
    let isMounted = true
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }
    const controller = new AbortController()
    abortControllerRef.current = controller
    const reqToken = token
    const signal = controller.signal

    setV2Artists([])
    setV2Playlists([])
    setSavedPlaylists(new Set())
    setSavedArtists(new Set())

    async function loadData() {
      setLoading(true)
      try {
        const headers = reqToken ? { Authorization: `Bearer ${reqToken}` } : {}

        const [artRes, plRes] = await Promise.allSettled([
          fetch('/api/v2/artists', { headers, signal }),
          fetch('/api/v2/playlists?discover=true', { headers, signal })
        ])

        if (!isMounted || signal.aborted || activeTokenRef.current !== reqToken) return

        const artUnauthorized = artRes.status === 'fulfilled' && (artRes.value.status === 401 || artRes.value.status === 403)
        const plUnauthorized = plRes.status === 'fulfilled' && (plRes.value.status === 401 || plRes.value.status === 403)
        if (artUnauthorized || plUnauthorized) {
          if (activeTokenRef.current === reqToken && !signal.aborted) {
            onLogout?.()
          }
          return
        }

        if (artRes.status === 'fulfilled' && artRes.value.ok) {
          try {
            const data = await artRes.value.json()
            if (!isMounted || signal.aborted || activeTokenRef.current !== reqToken) return
            if (Array.isArray(data)) {
              setV2Artists(data)
            } else if (Array.isArray(data?.artists)) {
              setV2Artists(data.artists)
            }
          } catch {}
        }

        if (plRes.status === 'fulfilled' && plRes.value.ok) {
          try {
            const data = await plRes.value.json()
            if (!isMounted || signal.aborted || activeTokenRef.current !== reqToken) return
            if (Array.isArray(data)) {
              setV2Playlists(data)
            } else if (Array.isArray(data?.playlists)) {
              setV2Playlists(data.playlists)
            }
          } catch {}
        }
      } catch (err) {
        if (err?.name === 'AbortError') return
        if (!isMounted || signal.aborted || activeTokenRef.current !== reqToken) return
        if (err?.status === 401 || err?.status === 403) {
          onLogout?.()
          return
        }
        console.warn('[DiscoverView] Fetch error:', err)
      } finally {
        if (isMounted && !signal.aborted && activeTokenRef.current === reqToken) {
          setLoading(false)
        }
      }
    }

    loadData()
    return () => {
      isMounted = false
      controller.abort()
    }
  }, [token, onLogout])

  useEffect(() => {
    if (Array.isArray(propSavedArtists) && propSavedArtists.length > 0) {
      setSavedArtists(prev => {
        const next = new Set(prev)
        propSavedArtists.forEach(a => {
          const key = typeof a === 'object' ? (a?.id || a?.name) : a
          if (key) {
            next.add(key)
            if (typeof a === 'object') {
              if (a.id) next.add(a.id)
              if (a.name) next.add(a.name)
            }
          }
        })
        return next
      })
    }
  }, [propSavedArtists])

  // Optional /api/v2/search enhancement (150ms debounced, graceful fallback to local ranking)
  useEffect(() => {
    const trimmed = searchFilter.trim()
    if (!trimmed && formatFilter === 'all' && !hasLyricsOnly && !favoritesOnly && !unplayedOnly) {
      setV2SearchSongs(null)
      return
    }
    if (!token || !trimmed) {
      setV2SearchSongs(null)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: trimmed, types: 'track', limit: '50' })
        if (formatFilter !== 'all') params.set('format', formatFilter)
        if (hasLyricsOnly) params.set('has_lyrics', 'true')
        if (favoritesOnly) params.set('favorites', 'true')
        if (unplayedOnly) params.set('unplayed', 'true')
        const res = await fetch(`/api/v2/search?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal
        })
        if (!res.ok) return
        const data = await res.json()
        const serverTracks = data?.tracks || data?.results?.tracks
        if (Array.isArray(serverTracks) && serverTracks.length > 0 && !controller.signal.aborted) {
          setV2SearchSongs(serverTracks)
        }
      } catch {
        // Ignore network/abort errors; local ranking remains active
      }
    }, 150)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [searchFilter, formatFilter, hasLyricsOnly, favoritesOnly, unplayedOnly, token])

  // Derive discoverable artists
  const discoverableArtists = useMemo(() => {
    if (v2Artists.length > 0) {
      return v2Artists.map((a, idx) => ({
        id: a.id || `artist-${idx}`,
        name: a.name || 'Unknown Artist',
        track_count: a.track_count ?? (Array.isArray(a.tracks) ? a.tracks.length : 0),
        first_track_path: a.first_track_path || (Array.isArray(a.tracks) ? (typeof a.tracks[0] === 'string' ? a.tracks[0] : a.tracks[0]?.path) : null),
        image_url: a.image_url || a.artwork,
        tracks: a.tracks || []
      }))
    }

    const artistsMap = new Map()
    Object.entries(playlists).forEach(([folderName, paths]) => {
      if (folderName === 'Favorites' || folderName === 'Library') return
      if (isArtistName(folderName)) {
        if (!artistsMap.has(folderName)) {
          artistsMap.set(folderName, {
            id: encodeURIComponent(folderName),
            name: folderName,
            track_count: paths.length,
            first_track_path: paths[0],
            tracks: paths
          })
        }
      }
    })

    Object.entries(trackMetadata).forEach(([path, meta]) => {
      if (meta?.artist && meta.artist.trim()) {
        const artName = meta.artist.trim()
        if (!artistsMap.has(artName)) {
          artistsMap.set(artName, {
            id: encodeURIComponent(artName),
            name: artName,
            track_count: 1,
            first_track_path: path,
            tracks: [path]
          })
        } else {
          const entry = artistsMap.get(artName)
          if (!entry.tracks.includes(path)) {
            entry.tracks.push(path)
            entry.track_count = entry.tracks.length
          }
        }
      }
    })

    return Array.from(artistsMap.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [v2Artists, playlists, trackMetadata])

  const normalizePlaylistCard = (p, idx, prefix) => ({
    ...p,
    id: p.id || `${prefix}-${idx}`,
    title: p.title || p.name || 'Untitled Playlist',
    name: p.title || p.name || 'Untitled Playlist',
    owner: p.owner || p.curator || p.username || 'admin',
    curator: p.curator || p.owner || p.username || 'admin',
    visibility: p.visibility || (p.is_public ? 'public' : 'private'),
    description: (p.description && !p.description.startsWith('Folder playlist for ')) ? p.description : '',
    is_saved: Boolean(p.is_saved),
    track_count: p.track_count ?? (Array.isArray(p.tracks) ? p.tracks.length : 0),
    first_track_path: p.first_track_path || (Array.isArray(p.tracks) ? (typeof p.tracks[0] === 'string' ? p.tracks[0] : (p.tracks[0]?.track_path || p.tracks[0]?.path)) : null),
    tracks: p.tracks || []
  })

  const sharedPlaylists = useMemo(() => {
    const sharedFromV2 = v2Playlists.filter(p => !p.is_folder_playlist && (p.is_shared === true || p.is_granted === true))
    return sharedFromV2.map((p, idx) => normalizePlaylistCard(p, idx, 'shared-pl'))
  }, [v2Playlists])

  const publicPlaylists = useMemo(() => {
    const publicFromV2 = v2Playlists.filter(p => !p.is_folder_playlist && (p.is_public === true || p.visibility === 'public') && !p.is_shared && !p.is_granted)
    return publicFromV2.map((p, idx) => normalizePlaylistCard(p, idx, 'public-pl'))
  }, [v2Playlists])

  const folderPlaylists = useMemo(() => {
    const foldersFromV2 = v2Playlists.filter(p => p.is_folder_playlist || p.type === 'folder' || p.is_folder)
    if (foldersFromV2.length > 0) {
      return foldersFromV2.map((p, idx) => ({
        id: p.id || `folder-pl-${idx}`,
        name: p.title || p.name,
        track_count: p.track_count ?? (Array.isArray(p.tracks) ? p.tracks.length : 0),
        first_track_path: p.first_track_path || (Array.isArray(p.tracks) ? (typeof p.tracks[0] === 'string' ? p.tracks[0] : (p.tracks[0]?.track_path || p.tracks[0]?.path)) : null),
        tracks: p.tracks || []
      }))
    }

    const list = []
    Object.entries(playlists).forEach(([name, paths]) => {
      if (name === 'Favorites') return
      if (isPlaylistName(name)) {
        list.push({
          id: encodeURIComponent(name),
          name,
          track_count: paths.length,
          first_track_path: paths[0],
          tracks: paths
        })
      }
    })

    return list.sort((a, b) => a.name.localeCompare(b.name))
  }, [v2Playlists, playlists])

  const discoverableSongs = useMemo(() => {
    const songsMap = new Map()

    const addOrMerge = (track, defaultPlaylist = '', defaultArtist = '') => {
      if (!track) return
      let path = ''
      let id = ''
      let title = ''
      let artist = ''
      let album = ''
      let duration
      let playlist = defaultPlaylist
      let hasLyrics = false
      let playCount = 0

      if (typeof track === 'string') {
        path = track
        id = track
      } else if (typeof track === 'object') {
        path = track.path || track.track_path || track.id || ''
        id = track.id || track.path || track.track_path || ''
        title = track.title || track.name || ''
        artist = track.artist || track.playlist || track.folder_name || ''
        album = track.album || ''
        duration = track.duration ?? track.total_seconds
        hasLyrics = Boolean(track.has_lyrics)
        playCount = track.plays ?? track.play_count ?? 0
        if (track.playlist) playlist = track.playlist
      }

      if (!path && !id) return
      const key = path || id

      const filename = path
        ? path.split('/').pop().replace(/\.[^/.]+$/, '')
        : (id || 'Unknown Track')

      const meta = trackMetadata[key] || trackMetadata[path] || {}
      const finalTitle = title || meta.title || meta.name || filename
      const finalArtist = artist || meta.artist || meta.playlist || meta.folder_name || defaultArtist || (isArtistName(defaultPlaylist) ? defaultPlaylist : '') || 'Unknown Artist'
      const finalAlbum = album || meta.album || ''
      const finalDuration = duration ?? meta.duration ?? meta.total_seconds
      const finalHasLyrics = hasLyrics || Boolean(meta.has_lyrics)
      const finalPlayCount = playCount || (meta.plays ?? meta.play_count ?? 0)
      const extMatch = (path || '').toLowerCase().match(/\.([a-z0-9]+)$/)
      const format = (meta.format || (extMatch ? extMatch[1] : '')).toLowerCase()

      if (!songsMap.has(key)) {
        songsMap.set(key, {
          id: id || path,
          path: path || id,
          title: finalTitle,
          name: finalTitle,
          artist: finalArtist,
          album: finalAlbum,
          duration: finalDuration,
          playlist: playlist || meta.playlist || '',
          has_lyrics: finalHasLyrics,
          plays: finalPlayCount,
          play_count: finalPlayCount,
          format,
        })
      } else {
        const existing = songsMap.get(key)
        if ((!existing.artist || existing.artist === 'Unknown Artist') && finalArtist && finalArtist !== 'Unknown Artist') {
          existing.artist = finalArtist
        }
        if (!existing.album && finalAlbum) existing.album = finalAlbum
        if (existing.duration == null && finalDuration != null) existing.duration = finalDuration
        if (!existing.playlist && playlist) existing.playlist = playlist
        if (finalHasLyrics) existing.has_lyrics = true
      }
    }

    if (trackMetadata && typeof trackMetadata === 'object') {
      Object.entries(trackMetadata).forEach(([path, meta]) => {
        addOrMerge({ path, ...meta })
      })
    }

    if (playlists && typeof playlists === 'object') {
      Object.entries(playlists).forEach(([plName, tracks]) => {
        if (Array.isArray(tracks)) {
          tracks.forEach(track => addOrMerge(track, plName))
        }
      })
    }

    if (Array.isArray(v2Artists)) {
      v2Artists.forEach(artistItem => {
        if (artistItem && Array.isArray(artistItem.tracks)) {
          artistItem.tracks.forEach(track => addOrMerge(track, '', artistItem.name))
        }
      })
    }

    if (Array.isArray(v2Playlists)) {
      v2Playlists.forEach(playlistItem => {
        if (playlistItem && Array.isArray(playlistItem.tracks)) {
          playlistItem.tracks.forEach(track => addOrMerge(track, playlistItem.title || playlistItem.name || ''))
        }
      })
    }

    if (Array.isArray(v2SearchSongs)) {
      v2SearchSongs.forEach(track => addOrMerge(track))
    }

    return Array.from(songsMap.values())
  }, [trackMetadata, playlists, v2Artists, v2Playlists, v2SearchSongs])

  const q = searchFilter.trim().toLowerCase()
  const hasActiveFilterChip = formatFilter !== 'all' || hasLyricsOnly || favoritesOnly || unplayedOnly

  const filteredArtists = useMemo(() => {
    if (!q) return discoverableArtists
    const hasArtistKeyword = /\b(artist|artists|singer|band)\b/i.test(searchFilter)
    const normQ = normalizeSearchText(searchFilter)
    const matches = []
    for (const a of discoverableArtists) {
      const rank = rankMatch(searchFilter, a.name, { keyword: hasArtistKeyword ? 'artist' : null })
      if (rank !== null) {
        matches.push({
          ...a,
          matchTier: rank.tier,
          matchTitle: a.name,
          matchId: a.id || a.name
        })
      }
    }
    matches.sort((a, b) => compareSearchResults(a, b, normQ))
    return matches
  }, [discoverableArtists, searchFilter, q])

  const filterPlaylistGroup = useCallback((list) => {
    if (!q) return list
    const hasPlaylistKeyword = /\b(playlist|playlists)\b/i.test(searchFilter)
    const normQ = normalizeSearchText(searchFilter)
    const matches = []
    for (const p of list) {
      const title = p.title || p.name || ''
      const rank = rankMatch(searchFilter, title, {
        curator: p.curator,
        description: p.description,
        keyword: hasPlaylistKeyword ? 'playlist' : null
      })
      if (rank !== null) {
        matches.push({
          ...p,
          matchTier: rank.tier,
          matchTitle: title,
          matchId: p.id || title
        })
      }
    }
    matches.sort((a, b) => compareSearchResults(a, b, normQ))
    return matches
  }, [searchFilter, q])

  const filteredSharedPlaylists = useMemo(() => filterPlaylistGroup(sharedPlaylists), [sharedPlaylists, filterPlaylistGroup])
  const filteredPublicPlaylists = useMemo(() => filterPlaylistGroup(publicPlaylists), [publicPlaylists, filterPlaylistGroup])
  const filteredFolderPlaylists = useMemo(() => filterPlaylistGroup(folderPlaylists), [folderPlaylists, filterPlaylistGroup])

  const favPathSet = useMemo(() => {
    const s = new Set()
    ;(favorites || []).forEach(f => {
      const p = typeof f === 'string' ? f : f?.path
      if (p) s.add(p)
    })
    return s
  }, [favorites])

  const filteredSongs = useMemo(() => {
    if (!q && !hasActiveFilterChip) return []
    const hasSongKeyword = /\b(song|songs|track|tracks)\b/i.test(searchFilter)
    const normQ = normalizeSearchText(searchFilter)
    const matches = []
    for (const song of discoverableSongs) {
      if (formatFilter !== 'all') {
        const ext = song.format || (song.path || '').split('.').pop()?.toLowerCase()
        if (ext !== formatFilter) continue
      }
      if (hasLyricsOnly && !song.has_lyrics) continue
      if (favoritesOnly && !favPathSet.has(song.path)) continue
      if (unplayedOnly && (song.plays ?? song.play_count ?? 0) > 0) continue

      const title = song.title || song.name || ''
      if (!q) {
        matches.push({
          ...song,
          matchTier: 1,
          matchTitle: title,
          matchId: song.path || song.id
        })
        continue
      }

      const rank = rankMatch(searchFilter, title, {
        artist: song.artist,
        album: song.album,
        path: song.path,
        keyword: hasSongKeyword ? 'song' : null
      })
      if (rank !== null) {
        matches.push({
          ...song,
          matchTier: rank.tier,
          matchTitle: title,
          matchId: song.path || song.id
        })
      }
    }
    matches.sort((a, b) => compareSearchResults(a, b, normQ))
    return matches
  }, [discoverableSongs, searchFilter, q, hasActiveFilterChip, formatFilter, hasLyricsOnly, favoritesOnly, unplayedOnly, favPathSet])

  const shouldVirtualizeSongs = filteredSongs.length >= SONGS_VIRTUALIZATION_THRESHOLD
  const songsVirtualizer = useVirtualizer({
    count: shouldVirtualizeSongs ? filteredSongs.length : 0,
    getScrollElement: () => songsScrollRef.current,
    estimateSize: () => 62,
    overscan: 8,
    initialRect: { width: 800, height: 500 },
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement
      if (!el) return
      const emit = () => {
        const rect = el.getBoundingClientRect()
        cb(rect.height > 0 ? { width: rect.width, height: rect.height } : { width: 800, height: 500 })
      }
      emit()
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(emit)
        ro.observe(el)
        return () => ro.disconnect()
      }
    },
  })

  const mapTracks = useCallback((playlistName, rawTracks = []) => {
    return rawTracks.map((item, idx) => {
      if (typeof item === 'object' && item.path) {
        return item
      }
      const p = String(item)
      const name = p.split('/').pop().replace(/\.[^/.]+$/, '')
      return {
        id: `${playlistName}-${idx}`,
        path: p,
        name,
        playlist: playlistName,
        artist: trackMetadata[p]?.artist || playlistName
      }
    })
  }, [trackMetadata])

  const handlePlayArtist = useCallback((e, artist) => {
    e.stopPropagation()
    const tracksToPlay = mapTracks(artist.name, artist.tracks)
    if (onPlayTracks) {
      onPlayTracks(tracksToPlay, 0, false, 'artist')
    }
  }, [mapTracks, onPlayTracks])

  const handlePlayPlaylist = useCallback((e, pl) => {
    e.stopPropagation()
    const tracksToPlay = mapTracks(pl.name, pl.tracks)
    if (onPlayTracks) {
      onPlayTracks(tracksToPlay, 0, false, 'playlist')
    }
  }, [mapTracks, onPlayTracks])

  const handleSavePlaylist = useCallback(async (e, pl) => {
    e.stopPropagation()
    const reqToken = token
    const reqSignal = abortControllerRef.current?.signal
    const plKey = pl.id || pl.name
    const isCurrentlySaved = Boolean(pl.is_saved || savedPlaylists.has(plKey))
    const nextSaved = !isCurrentlySaved

    if (pl.id) {
      try {
        const method = nextSaved ? 'POST' : 'DELETE'
        const res = await fetch(`/api/v2/playlists/${encodeURIComponent(pl.id)}/save`, {
          method,
          headers: reqToken ? { Authorization: `Bearer ${reqToken}` } : {},
          signal: reqSignal
        })
        if (activeTokenRef.current !== reqToken || reqSignal?.aborted) return
        if (res.status === 401 || res.status === 403) {
          if (activeTokenRef.current === reqToken && !reqSignal?.aborted) {
            onLogout?.()
          }
          return
        }
        if (!res.ok) {
          console.warn('Failed to toggle playlist save:', res.status, res.statusText)
          return
        }
      } catch (err) {
        if (err?.name === 'AbortError') return
        if (activeTokenRef.current !== reqToken || reqSignal?.aborted) return
        if (err?.status === 401 || err?.status === 403) {
          onLogout?.()
          return
        }
        console.warn('Failed to toggle playlist save:', err)
        return
      }
    }

    if (activeTokenRef.current !== reqToken || reqSignal?.aborted) return

    setSavedPlaylists(prev => {
      const next = new Set(prev)
      if (nextSaved) next.add(plKey)
      else next.delete(plKey)
      return next
    })

    setV2Playlists(prev => prev.map(p => {
      if (pl.id ? p.id === pl.id : (!p.id && p.name === pl.name)) {
        return { ...p, is_saved: nextSaved }
      }
      return p
    }))

    const handler = onSavePlaylist || onToggleSave
    if (handler) {
      handler(pl, nextSaved)
    }
  }, [token, savedPlaylists, onSavePlaylist, onToggleSave, onLogout])

  const handleSaveArtist = useCallback(async (e, artist) => {
    e.stopPropagation()
    const reqToken = token
    const reqSignal = abortControllerRef.current?.signal
    const artistKey = artist.id || artist.name
    const isCurrentlySaved = Boolean(artist.is_saved || savedArtists.has(artistKey))
    const nextSaved = !isCurrentlySaved

    if (artist.id) {
      try {
        const method = nextSaved ? 'POST' : 'DELETE'
        const response = await fetch(`/api/v2/artists/${encodeURIComponent(artist.id)}/save`, {
          method,
          headers: reqToken ? { Authorization: `Bearer ${reqToken}` } : {},
          signal: reqSignal
        })
        if (activeTokenRef.current !== reqToken || reqSignal?.aborted) return
        if (response.status === 401 || response.status === 403) {
          if (activeTokenRef.current === reqToken && !reqSignal?.aborted) {
            onLogout?.()
          }
          return
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
      } catch (err) {
        if (err?.name === 'AbortError') return
        if (activeTokenRef.current !== reqToken || reqSignal?.aborted) return
        if (err?.status === 401 || err?.status === 403) {
          onLogout?.()
          return
        }
        console.warn('Failed to toggle artist save:', err)
        return
      }
    } else {
      return
    }

    if (activeTokenRef.current !== reqToken || reqSignal?.aborted) return

    setSavedArtists(prev => {
      const next = new Set(prev)
      if (nextSaved) next.add(artistKey)
      else next.delete(artistKey)
      return next
    })

    setV2Artists(prev => prev.map(a => {
      if (artist.id ? a.id === artist.id : (!a.id && a.name === artist.name)) {
        return { ...a, is_saved: nextSaved }
      }
      return a
    }))

    const handler = onToggleSaveArtist || onSaveArtist || onSavePlaylist || onToggleSave
    if (handler) {
      handler(artist, nextSaved)
    }
  }, [token, savedArtists, onToggleSaveArtist, onSaveArtist, onSavePlaylist, onToggleSave, onLogout])

  const clearAllFilters = () => {
    setSearchFilter('')
    setFormatFilter('all')
    setHasLyricsOnly(false)
    setFavoritesOnly(false)
    setUnplayedOnly(false)
  }

  return (
    <div className="discover-view" data-testid="discover-view">
      {/* Header & Quick Search */}
      <div className="discover-header">
        <div className="discover-header-top">
          <h1 className="discover-title">Discover</h1>
          <p className="discover-subtitle">
            Explore accessible artists, folder collections, and public playlists
          </p>
        </div>

        <div className="discover-search-bar">
          <span className="discover-search-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
              <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
            </svg>
          </span>
          <input
            type="text"
            placeholder="Search Discover"
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            className="discover-search-input"
            aria-label="Filter discoverable artists and playlists"
            data-testid="discover-search-input"
          />
          {searchFilter && (
            <button
              type="button"
              className="discover-search-clear"
              onClick={() => setSearchFilter('')}
              aria-label="Clear discover filter"
              data-testid="discover-search-clear"
            >
              &times;
            </button>
          )}
        </div>

        {/* Interactive Filter Chips */}
        <div className="discover-filter-chips" role="group" aria-label="Catalog filters" data-testid="discover-filter-chips">
          {['all', 'mp3', 'm4a'].map((fmt) => (
            <button
              key={fmt}
              type="button"
              className={`discover-filter-chip ${formatFilter === fmt ? 'active' : ''}`}
              onClick={() => setFormatFilter(fmt)}
              data-testid={`discover-chip-format-${fmt}`}
              aria-pressed={formatFilter === fmt}
            >
              {fmt === 'all' ? 'All Formats' : fmt.toUpperCase()}
            </button>
          ))}
          <button
            type="button"
            className={`discover-filter-chip ${hasLyricsOnly ? 'active' : ''}`}
            onClick={() => setHasLyricsOnly(v => !v)}
            data-testid="discover-chip-lyrics"
            aria-pressed={hasLyricsOnly}
          >
            Has Synced Lyrics
          </button>
          <button
            type="button"
            className={`discover-filter-chip ${favoritesOnly ? 'active' : ''}`}
            onClick={() => setFavoritesOnly(v => !v)}
            data-testid="discover-chip-favorites"
            aria-pressed={favoritesOnly}
          >
            Favorites Only
          </button>
          <button
            type="button"
            className={`discover-filter-chip ${unplayedOnly ? 'active' : ''}`}
            onClick={() => setUnplayedOnly(v => !v)}
            data-testid="discover-chip-unplayed"
            aria-pressed={unplayedOnly}
          >
            Unplayed
          </button>
        </div>
      </div>

      {/* Empty Search Result Consolidator or Catalog Sections */}
      {q && (filteredArtists.length + filteredSharedPlaylists.length + filteredPublicPlaylists.length + filteredFolderPlaylists.length + filteredSongs.length === 0) ? (
        <div className="discover-empty-state discover-empty-search" data-testid="discover-empty-search" data-testid-alt="discover-artists-empty">
          <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <p className="discover-empty-title">
            No matches found for "{searchFilter}"
          </p>
          <p className="discover-empty-desc">
            Check your search query or clear the filter to browse the catalog.
          </p>
          <button
            type="button"
            className="discover-clear-search-cta"
            onClick={clearAllFilters}
            data-testid="discover-empty-clear-btn"
          >
            Clear search
          </button>
        </div>
      ) : (
        <>
          {/* SECTION 1: ARTISTS */}
          {(!q || filteredArtists.length > 0) && (
            <section className="discover-section" data-testid="discover-artists-section">
              <div className="discover-section-header">
                <h2 className="discover-section-title" data-testid="discover-artists-heading">Artists</h2>
                <span className="discover-section-count">
                  {filteredArtists.length} {filteredArtists.length === 1 ? 'artist' : 'artists'}
                </span>
              </div>

              {filteredArtists.length === 0 ? (
                <div className="discover-empty-state" data-testid="discover-artists-empty">
                  <svg viewBox="0 0 24 24" width="40" height="40" fill="currentColor">
                    <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
                  </svg>
                  <p className="discover-empty-title">
                    No artists available in your catalog
                  </p>
                  <p className="discover-empty-desc">
                    Organize your music folders into artist directories to browse them here.
                  </p>
                </div>
              ) : (
                <div className="discover-artists-grid" data-testid="artists-grid">
                  {filteredArtists.map((artist) => (
                    <DiscoverArtistCard
                      key={artist.id || artist.name}
                      artist={artist}
                      token={token}
                      isSaved={Boolean(artist.is_saved || savedArtists.has(artist.id || artist.name))}
                      onSelectArtist={onSelectArtist}
                      onPlayArtist={handlePlayArtist}
                      onSaveArtist={handleSaveArtist}
                      hasPlayHandler={Boolean(onPlayTracks)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* SECTION: SHARED WITH YOU */}
          {sharedPlaylists.length > 0 && (!q || filteredSharedPlaylists.length > 0) && (
            <section className="discover-section" data-testid="discover-shared-playlists-section">
              <div className="discover-section-header">
                <h2 className="discover-section-title" data-testid="discover-shared-playlists-heading">Shared with You</h2>
                <span className="discover-section-count">
                  {filteredSharedPlaylists.length} {filteredSharedPlaylists.length === 1 ? 'playlist' : 'playlists'}
                </span>
              </div>

              {filteredSharedPlaylists.length === 0 ? (
                <div className="discover-empty-state" data-testid="discover-shared-playlists-empty">
                  <p className="discover-empty-title">
                    {q ? `No shared playlists matching "${searchFilter}"` : 'No shared playlists yet'}
                  </p>
                </div>
              ) : (
                <div className="discover-playlists-grid" data-testid="shared-playlists-grid">
                  {filteredSharedPlaylists.map((pl) => (
                    <DiscoverPlaylistCard
                      key={pl.id || pl.name}
                      playlist={pl}
                      kind="shared"
                      token={token}
                      isSaved={Boolean(pl.is_saved || savedPlaylists.has(pl.id || pl.name))}
                      onSelectPlaylist={onSelectPlaylist}
                      onPlayPlaylist={handlePlayPlaylist}
                      onSavePlaylist={handleSavePlaylist}
                      hasPlayHandler={Boolean(onPlayTracks)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* SECTION 2: PUBLIC PLAYLISTS */}
          {(!q || filteredPublicPlaylists.length > 0) && (
            <section className="discover-section" data-testid="discover-public-playlists-section">
              <div className="discover-section-header">
                <h2 className="discover-section-title" data-testid="discover-public-playlists-heading">Public Playlists</h2>
                <span className="discover-section-count">
                  {filteredPublicPlaylists.length} {filteredPublicPlaylists.length === 1 ? 'playlist' : 'playlists'}
                </span>
              </div>

              {filteredPublicPlaylists.length === 0 ? (
                <div className="discover-empty-state" data-testid="discover-public-playlists-empty">
                  <svg viewBox="0 0 24 24" width="40" height="40" fill="currentColor">
                    <path d="M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zM17 6v8.18c-.31-.11-.65-.18-1-.18-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3V8h3V6h-5z" />
                  </svg>
                  <p className="discover-empty-title">
                    {q ? `No public playlists matching "${searchFilter}"` : 'No public playlists yet'}
                  </p>
                  <p className="discover-empty-desc">
                    {q ? 'Try a different search keyword.' : 'Playlists marked as public by other users will appear here.'}
                  </p>
                </div>
              ) : (
                <div className="discover-playlists-grid" data-testid="public-playlists-grid">
                  {filteredPublicPlaylists.map((pl) => (
                    <DiscoverPlaylistCard
                      key={pl.id || pl.name}
                      playlist={pl}
                      kind="public"
                      token={token}
                      isSaved={Boolean(pl.is_saved || savedPlaylists.has(pl.id || pl.name))}
                      onSelectPlaylist={onSelectPlaylist}
                      onPlayPlaylist={handlePlayPlaylist}
                      onSavePlaylist={handleSavePlaylist}
                      hasPlayHandler={Boolean(onPlayTracks)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* SECTION 3: FOLDER PLAYLISTS */}
          {(!q || filteredFolderPlaylists.length > 0) && (
            <section className="discover-section" data-testid="discover-folder-playlists-section">
              <div className="discover-section-header">
                <h2 className="discover-section-title" data-testid="discover-folder-playlists-heading">Folder Playlists</h2>
                <span className="discover-section-count">
                  {filteredFolderPlaylists.length} {filteredFolderPlaylists.length === 1 ? 'collection' : 'collections'}
                </span>
              </div>

              {filteredFolderPlaylists.length === 0 ? (
                <div className="discover-empty-state" data-testid="discover-folder-playlists-empty">
                  <svg viewBox="0 0 24 24" width="40" height="40" fill="currentColor">
                    <path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z" />
                  </svg>
                  <p className="discover-empty-title">
                    {q ? `No folder playlists matching "${searchFilter}"` : 'No folder collections found'}
                  </p>
                  <p className="discover-empty-desc">
                    {q ? 'Try clearing your search query.' : 'Admin-managed music folders classified as playlists will appear here.'}
                  </p>
                </div>
              ) : (
                <div className="discover-playlists-grid" data-testid="folder-playlists-grid">
                  {filteredFolderPlaylists.map((pl) => (
                    <DiscoverPlaylistCard
                      key={pl.id || pl.name}
                      playlist={pl}
                      kind="folder"
                      token={token}
                      isSaved={Boolean(pl.is_saved || savedPlaylists.has(pl.id || pl.name))}
                      onSelectPlaylist={onSelectPlaylist}
                      onPlayPlaylist={handlePlayPlaylist}
                      onSavePlaylist={handleSavePlaylist}
                      hasPlayHandler={Boolean(onPlayTracks)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* SECTION: SONGS (when search query or filter chip is active and songs match) */}
          {(q || hasActiveFilterChip) && filteredSongs.length > 0 && (
            <section className="discover-section discover-songs-section" data-testid="discover-songs-section">
              <div className="discover-section-header">
                <h2 className="discover-section-title" data-testid="discover-songs-heading">Songs</h2>
                <span className="discover-section-count" data-testid="discover-songs-count">
                  {filteredSongs.length} {filteredSongs.length === 1 ? 'song' : 'songs'}
                </span>
              </div>

              {shouldVirtualizeSongs ? (
                <div
                  ref={songsScrollRef}
                  className="discover-songs-list discover-songs-virtualized"
                  data-testid="discover-songs-list"
                  role="list"
                  style={{ maxHeight: '60vh', overflowY: 'auto', position: 'relative' }}
                >
                  <div style={{ height: `${songsVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
                    {songsVirtualizer.getVirtualItems().map((vRow) => {
                      const idx = vRow.index
                      const song = filteredSongs[idx]
                      return (
                        <div
                          key={song.id || song.path || idx}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            transform: `translateY(${vRow.start}px)`
                          }}
                        >
                          <DiscoverSongRow
                            song={song}
                            idx={idx}
                            token={token}
                            onPlayTracks={onPlayTracks}
                            onToggleSaveTrack={onToggleSaveTrack}
                            onAddToPlaylist={onAddToPlaylist}
                            onToggleFavorite={onToggleFavorite}
                            favorites={favorites}
                            savedTracks={propSavedTracks}
                            onDownloadTrack={onDownloadTrack}
                          />
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : (
                <div className="discover-songs-list" data-testid="discover-songs-list" role="list">
                  {filteredSongs.map((song, idx) => (
                    <DiscoverSongRow
                      key={song.id || song.path || idx}
                      song={song}
                      idx={idx}
                      token={token}
                      onPlayTracks={onPlayTracks}
                      onToggleSaveTrack={onToggleSaveTrack}
                      onAddToPlaylist={onAddToPlaylist}
                      onToggleFavorite={onToggleFavorite}
                      favorites={favorites}
                      savedTracks={propSavedTracks}
                      onDownloadTrack={onDownloadTrack}
                    />
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}
