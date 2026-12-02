import React, { useState, useEffect, useMemo, useCallback } from 'react'
import SangitaLogo from './SangitaLogo.jsx'
import { rankMatch, normalizeSearchText, compareSearchResults } from '../utils/searchEngine.js'

function strHue(str) {
  let h = 0;
  for (const c of (str || '')) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h) % 360;
}

// Library Icon (Used when expanded to collapse)
function LibraryIcon({ width = 18, height = 18 }) {
  return (
    <svg viewBox="0 0 24 24" width={width} height={height} fill="currentColor">
      <path d="M4 3a1 1 0 0 1 1 1v16a1 1 0 1 1-2 0V4a1 1 0 0 1 1-1zm5 0a1 1 0 0 1 1 1v16a1 1 0 1 1-2 0V4a1 1 0 0 1 1-1zm5 1a1 1 0 0 1 1-1h1.5a1 1 0 0 1 .6.2l3.5 3a1 1 0 0 1 .4.8V20a1 1 0 0 1-1 1H15a1 1 0 0 1-1-1V4zm2 1.8V19h2V7.4l-2-1.6z"/>
    </svg>
  )
}

function isPlaylistName(name) {
  if (name === 'Favorites' || name === 'Library') return true
  const lower = name.toLowerCase()
  return (
    lower.includes('playlist') ||
    lower.includes('movie') ||
    lower.includes('songs') ||
    lower.includes('chill') ||
    lower.includes('top 50') ||
    lower.includes('driver') ||
    lower.includes('soundtrack') ||
    lower.includes('party') ||
    lower.includes('collection') ||
    lower.includes('music from')
  )
}

function isArtistName(name) {
  return !isPlaylistName(name)
}

function PlaylistThumb({ name, firstTrackPath, token }) {
  if (name === 'Favorites') {
    return (
      <div
        className="playlist-thumb playlist-thumb-fav"
        style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          color: 'var(--accent)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: 'none'
        }}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
          <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
        </svg>
      </div>
    )
  }

  const [imgErr, setImgErr] = useState(false)
  const resolvedTrackPath = typeof firstTrackPath === 'string'
    ? firstTrackPath
    : (firstTrackPath?.path || firstTrackPath?.filepath || null)
  const coverUrl = resolvedTrackPath
    ? `/api/cover/${resolvedTrackPath.split('/').map(encodeURIComponent).join('/')}?token=${encodeURIComponent(token || '')}&v=2`
    : name
    ? `/api/cover/${encodeURIComponent(name)}?token=${encodeURIComponent(token || '')}&v=2`
    : null

  if (!imgErr && coverUrl && token) {
    return (
      <div className={`playlist-thumb ${isArtistName(name) ? 'playlist-thumb-artist' : 'playlist-thumb-img'}`}>
        <img
          src={coverUrl}
          key={resolvedTrackPath || name}
          alt={name}
          onError={() => setImgErr(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center', borderRadius: isArtistName(name) ? '50%' : 'inherit', display: 'block' }}
        />
      </div>
    )
  }

  return (
    <div
      className={`playlist-thumb ${isArtistName(name) ? 'playlist-thumb-artist' : ''}`}
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: isArtistName(name) ? '50%' : undefined,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: 'var(--text-dim)'
      }}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    </div>
  )
}

function PlaylistItemRow({
  name,
  count,
  firstTrack,
  token,
  isActive,
  isArtist,
  isMyPlaylist,
  visibility = 'private',
  sidebarCollapsed,
  meta,
  onSelect,
  onSelectArtist,
  artistData,
  onDelete,
  username
}) {
  const isPublic = visibility === 'public'
  const ownerName = meta?.owner || meta?.curator
  const isOwner = meta?.is_owner !== undefined
    ? meta.is_owner
    : (meta?.isOwner !== undefined
      ? meta.isOwner
      : (ownerName && username ? ownerName === username : (ownerName ? false : true)))
  const canDelete = name !== 'Favorites' && onDelete && (meta?.id || meta?.owner || isMyPlaylist)

  const handleClick = () => {
    if (isArtist && onSelectArtist) {
      onSelectArtist(meta?.id || name, name, artistData || meta)
    } else if (meta) {
      onSelect(name, meta)
    } else {
      onSelect(name)
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      className={`playlist-item ${isActive ? 'active' : ''}`}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleClick()
        }
      }}
      title={sidebarCollapsed ? `${name} (${count} songs)` : undefined}
      data-testid={`sidebar-playlist-${name}`}
    >
      <PlaylistThumb name={name} firstTrackPath={firstTrack} token={token} />
      {!sidebarCollapsed && (
        <>
          <div className="playlist-item-info">
            <div className="playlist-item-title-row">
              <span className="playlist-item-name">{name}</span>
            </div>
            <div className="playlist-item-count">
              {isArtist ? 'Artist' : 'Playlist'} • {count} song{count !== 1 ? 's' : ''}
            </div>
          </div>
          {isActive && (
            <span className="playlist-active-pin" title="Currently selected">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="var(--accent)">
                <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/>
              </svg>
            </span>
          )}
          {canDelete && (
            <button
              type="button"
              className="playlist-item-remove-btn"
              onClick={(e) => {
                e.stopPropagation()
                onDelete?.(e, name, meta)
              }}
              aria-label={!isOwner ? `Remove ${name} from library` : `Delete ${name}`}
              title={!isOwner ? "Remove from library" : "Delete playlist"}
              data-testid={`sidebar-delete-${name}`}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
              </svg>
            </button>
          )}
        </>
      )}
    </div>
  )
}

function Sidebar({
  playlists = {},
  currentPlaylist,
  activePlaylistMeta,
  onSelect,
  isOpen,
  sidebarCollapsed,
  onToggleSidebar,
  token,
  onCloseDrawer,
  onCreatePlaylist,
  onDiscover,
  view,
  userPlaylists = [],
  playlistMetadata = {},
  folderClassifications = {},
  username = '',
  savedArtists = [],
  savedTracks = [],
  onToggleSaveArtist,
  onToggleSaveTrack,
  onDeletePlaylist,
  onSelectArtist
}) {
  const [filterType, setFilterType] = useState('all') // 'all', 'playlists', 'artists'
  const [libSearch, setLibSearch] = useState('')
  const [internalClassifications, setInternalClassifications] = useState({})

  // Close mobile drawer on Escape keydown
  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (onCloseDrawer) {
          onCloseDrawer()
        } else if (onToggleSidebar) {
          onToggleSidebar()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onCloseDrawer, onToggleSidebar])

  const savedArtistMap = React.useMemo(() => {
    const map = new Map()
    if (Array.isArray(savedArtists)) {
      savedArtists.forEach(a => {
        const aName = typeof a === 'object' ? (a?.name || a?.id) : a
        if (aName) map.set(aName, a)
      })
    }
    return map
  }, [savedArtists])

  const handleDeleteItem = useCallback(async (e, name, meta) => {
    e?.stopPropagation?.()
    const targetId = meta?.id
    const isOwner = meta?.is_owner !== undefined
      ? meta.is_owner
      : (meta?.isOwner !== undefined
        ? meta.isOwner
        : (meta?.owner && username ? meta.owner === username : true))

    if (targetId && !isOwner) {
      if (token) {
        try {
          await fetch(`/api/v2/playlists/${encodeURIComponent(targetId)}/save`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` }
          })
        } catch (err) {
          console.warn('Failed to unsave playlist:', err)
        }
      }
      if (onDeletePlaylist) {
        onDeletePlaylist(name, targetId, false)
      }
    } else {
      if (onDeletePlaylist) {
        onDeletePlaylist(name, targetId, true)
      } else if (targetId && token) {
        try {
          await fetch(`/api/v2/playlists/${encodeURIComponent(targetId)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` }
          })
        } catch (err) {}
      }
    }
  }, [username, token, onDeletePlaylist])

  useEffect(() => {
    if (!token) return
    const hasPropsClass = folderClassifications && (
      Array.isArray(folderClassifications) ? folderClassifications.length > 0 : Object.keys(folderClassifications).length > 0
    )
    if (hasPropsClass) return

    let isMounted = true
    fetch('/api/v2/catalog/sources', {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(r => r.ok ? r.json() : {})
      .then(data => {
        if (!isMounted) return
        const sources = Array.isArray(data) ? data : (data?.sources || [])
        const map = {}
        sources.forEach(s => {
          const name = s.folder_name || s.display_name || s.name
          if (name && s.classification) {
            map[name] = s.classification
          }
        })
        setInternalClassifications(map)
      })
      .catch(() => {})

    return () => { isMounted = false }
  }, [token, folderClassifications])

  const classMap = React.useMemo(() => {
    const raw = (folderClassifications && (
      Array.isArray(folderClassifications) ? folderClassifications.length > 0 : Object.keys(folderClassifications).length > 0
    ))
      ? folderClassifications
      : internalClassifications

    if (Array.isArray(raw)) {
      const map = {}
      raw.forEach(s => {
        const name = s.folder_name || s.display_name || s.name
        if (name && s.classification) {
          map[name] = s.classification
        }
      })
      return map
    }
    return raw || {}
  }, [folderClassifications, internalClassifications])

  const allNames = Object.keys(playlists)

  const isUserCreated = (name, meta) => {
    if (name === 'Favorites') return true
    if (Array.isArray(userPlaylists) && userPlaylists.includes(name)) return true
    const m = meta || playlistMetadata[name]
    if (m?.isUserPlaylist || m?.isOwner || m?.is_owner || m?.owner) return true
    return false
  }

  const getClassification = (name) => classMap[name] || null

  const isArtist = (name) => {
    if (name === 'Favorites') return false
    if (savedArtistMap.has(name)) return true
    if (isUserCreated(name)) return false
    const classification = getClassification(name)
    if (classification === 'artist') return true
    if (classification === 'playlist') return false
    return isArtistName(name)
  }

  const isItemVisible = (item) => {
    const name = typeof item === 'string' ? item : item.name
    if (name === 'Favorites') return true
    if (savedArtistMap.has(name) || (typeof item === 'object' && item.isArtist)) return true
    const meta = (typeof item === 'object' ? item.meta : null) || (typeof item === 'object' && item.id ? playlistMetadata[item.id] : null) || playlistMetadata[name]
    if (meta && !meta.isFolderPlaylist) {
      const ownerName = meta.owner || meta.curator
      const isOwner = meta.is_owner !== undefined
        ? meta.is_owner
        : (meta.isOwner !== undefined
          ? meta.isOwner
          : (ownerName && username ? ownerName === username : (ownerName ? false : true)))
      const isSaved = meta.is_saved !== undefined ? meta.is_saved : Boolean(meta.isSaved)
      if (!isOwner && !isSaved) {
        return false
      }
    }
    return true
  }

  // Combined distinct items preserving stable id and distinct playlists with identical names
  const candidateItems = React.useMemo(() => {
    const items = []
    const seenIds = new Set()

    // 1. Items from playlistMetadata (indexed by stable id)
    if (playlistMetadata && typeof playlistMetadata === 'object') {
      Object.entries(playlistMetadata).forEach(([key, meta]) => {
        if (!meta || typeof meta !== 'object') return
        const id = meta.id || key
        const title = meta.title || meta.name || key
        if (!title || title === 'Favorites' || seenIds.has(id)) return
        seenIds.add(id)
        items.push({
          id,
          name: title,
          meta,
          isArtist: false,
        })
      })
    }

    // 2. Playlists from playlists map that weren't in playlistMetadata
    allNames.forEach(n => {
      if (n === 'Favorites') return
      const existing = items.find(it => it.name === n || it.id === n)
      if (!existing && !seenIds.has(n)) {
        seenIds.add(n)
        items.push({
          id: n,
          name: n,
          meta: playlistMetadata[n] || null,
          isArtist: isArtist(n)
        })
      }
    })

    // 3. Saved artists
    savedArtistMap.forEach((art, aName) => {
      if (aName === 'Favorites') return
      const id = typeof art === 'object' ? (art?.id || aName) : aName
      if (!seenIds.has(id) && !items.some(it => it.name === aName && it.isArtist)) {
        seenIds.add(id)
        items.push({
          id,
          name: aName,
          meta: art,
          isArtist: true,
          artistData: art
        })
      }
    })

    return items
  }, [allNames, playlistMetadata, savedArtistMap, classMap])

  // Filter based on search query using shared rankMatch engine
  const nonFavItems = React.useMemo(() => {
    const visible = candidateItems.filter(isItemVisible)
    if (!libSearch.trim()) return visible

    return visible.filter(item => {
      const meta = item.meta || (item.id && playlistMetadata[item.id]) || playlistMetadata[item.name] || {}
      const rank = rankMatch(libSearch, item.name, {
        description: meta.description,
        curator: meta.curator || meta.owner,
        owner: meta.owner,
        artist: item.isArtist ? item.name : undefined
      })
      return rank !== null
    })
  }, [candidateItems, isItemVisible, libSearch, playlistMetadata])

  // Filter based on filterType ('all', 'playlists', 'artists')
  const filteredNonFavItems = React.useMemo(() => {
    return nonFavItems.filter(item => {
      const artist = item.isArtist || isArtist(item.name)
      if (filterType === 'playlists') return !artist
      if (filterType === 'artists') return artist
      return true // 'all'
    })
  }, [nonFavItems, filterType])

  // Sort items (alphabetically or by search rank)
  const sortedNonFavItems = React.useMemo(() => {
    const copy = [...filteredNonFavItems]
    if (!libSearch.trim()) {
      copy.sort((a, b) => a.name.localeCompare(b.name))
      return copy
    }
    const normQ = normalizeSearchText(libSearch)
    copy.sort((a, b) => {
      const metaA = a.meta || (a.id && playlistMetadata[a.id]) || playlistMetadata[a.name] || {}
      const metaB = b.meta || (b.id && playlistMetadata[b.id]) || playlistMetadata[b.name] || {}
      const rankA = rankMatch(libSearch, a.name, {
        description: metaA.description,
        curator: metaA.curator || metaA.owner,
        owner: metaA.owner,
        artist: a.isArtist ? a.name : undefined
      }) || { tier: 99, matchLength: 0 }
      const rankB = rankMatch(libSearch, b.name, {
        description: metaB.description,
        curator: metaB.curator || metaB.owner,
        owner: metaB.owner,
        artist: b.isArtist ? b.name : undefined
      }) || { tier: 99, matchLength: 0 }
      const itemA = { matchTier: rankA.tier, matchTitle: a.name, matchId: a.id }
      const itemB = { matchTier: rankB.tier, matchTitle: b.name, matchId: b.id }
      return compareSearchResults(itemA, itemB, normQ)
    })
    return copy
  }, [filteredNonFavItems, libSearch, playlistMetadata])

  const favTracks = playlists['Favorites']
  const hasFavoritesTracks = Array.isArray(favTracks) ? favTracks.length > 0 : Boolean(favTracks)
  const otherItemsExist = candidateItems.some(it => isItemVisible(it))

  const hasFavorites = 'Favorites' in playlists && (hasFavoritesTracks || otherItemsExist) && (
    !libSearch.trim() || rankMatch(libSearch, 'Favorites') !== null
  )

  // Unified list: Favorites ALWAYS pinned at the top, followed directly by all remaining items sorted
  const visibleItems = React.useMemo(() => {
    const favItem = { id: 'Favorites', name: 'Favorites', meta: null, isArtist: false }
    return hasFavorites ? [favItem, ...sortedNonFavItems] : sortedNonFavItems
  }, [hasFavorites, sortedNonFavItems])
  const totalVisibleCount = visibleItems.length

  return (
    <aside
      className={`sidebar ${isOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''}`}
      data-testid="sidebar"
    >
      {/* Brand Header & Toggle */}
      <div
        className="sidebar-header"
        onClick={onToggleSidebar}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('.sidebar-close-btn')) {
            e.preventDefault()
            onToggleSidebar?.()
          }
        }}
        role="button"
        tabIndex={0}
        aria-expanded={!sidebarCollapsed}
        aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        title={sidebarCollapsed ? "Click to expand sidebar" : "Click to collapse sidebar"}
        data-testid="sidebar-toggle-btn"
        style={{ cursor: 'pointer' }}
      >
        <div className="brand">
          <div className="brand-icon" title="Sangita">
            <SangitaLogo size={28} />
          </div>
          {!sidebarCollapsed && <span className="brand-name">Sangita</span>}
        </div>
        {isOpen && (
          <button
            type="button"
            className="sidebar-close-btn"
            onClick={(e) => {
              e.stopPropagation()
              if (onCloseDrawer) {
                onCloseDrawer()
              } else if (onToggleSidebar) {
                onToggleSidebar()
              }
            }}
            aria-label="Close library menu"
            title="Close library menu"
            data-testid="sidebar-close-btn"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
              <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
            </svg>
          </button>
        )}
      </div>

      {/* Discover Navigation Button */}
      <div className="sidebar-discover-container">
        <button
          type="button"
          className={`sidebar-discover-btn ${view === 'discover' || currentPlaylist === 'Discover' ? 'active' : ''}`}
          onClick={() => {
            if (onDiscover) {
              onDiscover()
            } else if (onSelect) {
              onSelect('Discover')
            }
          }}
          aria-label="Discover public catalog and artists"
          title={sidebarCollapsed ? "Discover" : undefined}
          data-testid="sidebar-discover-btn"
        >
          <div className="sidebar-discover-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
              <path d="M12 10.9c-.61 0-1.1.49-1.1 1.1s.49 1.1 1.1 1.1c.61 0 1.1-.49 1.1-1.1s-.49-1.1-1.1-1.1zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm2.19 12.19L6 18l3.81-8.19L18 6l-3.81 8.19z"/>
            </svg>
          </div>
          {!sidebarCollapsed && <span className="sidebar-discover-label">Discover</span>}
        </button>
      </div>

      {/* Library Toolbar (Hidden when collapsed) */}
      {!sidebarCollapsed && (
        <div className="library-toolbar" data-testid="library-toolbar">
          <div className="library-title-row">
            <div className="library-heading">
              <LibraryIcon width={16} height={16} />
              <span>Your library</span>
            </div>
            <button
              type="button"
              className="sidebar-create-playlist-btn"
              onClick={onCreatePlaylist}
              aria-label="Create playlist"
              title="Create playlist"
              data-testid="sidebar-create-playlist-btn"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" />
              </svg>
            </button>
          </div>

          {/* Quick Filter Chips: Exactly 2 Buttons (Playlists and Artists) */}
          <div className="library-chips">
            <button
              className={`lib-chip ${filterType === 'playlists' ? 'active' : ''}`}
              onClick={() => setFilterType(prev => prev === 'playlists' ? 'all' : 'playlists')}
              data-testid="lib-chip-playlists"
            >
              Playlists
            </button>
            <button
              className={`lib-chip ${filterType === 'artists' ? 'active' : ''}`}
              onClick={() => setFilterType(prev => prev === 'artists' ? 'all' : 'artists')}
              data-testid="lib-chip-artists"
            >
              Artists
            </button>
          </div>

          {/* Library Mini Search */}
          <div className="library-search-wrapper">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="var(--text-dim)">
              <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
            </svg>
            <input
              type="text"
              placeholder="Search library"
              value={libSearch}
              onChange={e => setLibSearch(e.target.value)}
              className="library-search-input"
              data-testid="library-search-input"
            />
            {libSearch && (
              <button onClick={() => setLibSearch('')} className="lib-clear-btn" data-testid="lib-clear-btn">&times;</button>
            )}
          </div>
        </div>
      )}

      {/* Unified Library List */}
      <nav className="sidebar-nav">
        {visibleItems.length === 0 ? (
          <div className="sidebar-empty" data-testid="sidebar-empty">
            {libSearch ? (
              sidebarCollapsed ? (
                <button
                  type="button"
                  className="sidebar-empty-collapsed-btn"
                  onClick={() => {
                    if (onDiscover) onDiscover()
                    else if (onSelect) onSelect('Discover')
                  }}
                  aria-label="Discover"
                  title="Discover"
                  data-testid="sidebar-empty-collapsed-btn"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                    <path d="M12 10.9c-.61 0-1.1.49-1.1 1.1s.49 1.1 1.1 1.1c.61 0 1.1-.49 1.1-1.1s-.49-1.1-1.1-1.1zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm2.19 12.19L6 18l3.81-8.19L18 6l-3.81 8.19z"/>
                  </svg>
                </button>
              ) : (
                <div className="sidebar-empty-state" data-testid="sidebar-empty-search">
                  <p className="sidebar-empty-text">No matches found</p>
                  <button
                    type="button"
                    className="sidebar-empty-clear-btn"
                    onClick={() => setLibSearch('')}
                    data-testid="sidebar-empty-clear-btn"
                  >
                    Clear search
                  </button>
                </div>
              )
            ) : (
              sidebarCollapsed ? (
                <button
                  type="button"
                  className="sidebar-empty-collapsed-btn"
                  onClick={() => {
                    if (onDiscover) onDiscover()
                    else if (onSelect) onSelect('Discover')
                  }}
                  aria-label="Discover"
                  title="Discover"
                  data-testid="sidebar-empty-collapsed-btn"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                    <path d="M12 10.9c-.61 0-1.1.49-1.1 1.1s.49 1.1 1.1 1.1c.61 0 1.1-.49 1.1-1.1s-.49-1.1-1.1-1.1zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm2.19 12.19L6 18l3.81-8.19L18 6l-3.81 8.19z"/>
                  </svg>
                </button>
              ) : (
                <div className="sidebar-empty-state" data-testid="sidebar-empty-state">
                  <p className="sidebar-empty-text">Your library is empty</p>
                  <button
                    type="button"
                    className="sidebar-empty-discover-btn"
                    data-testid="sidebar-empty-discover-btn"
                    onClick={() => {
                      if (onDiscover) onDiscover()
                      else if (onSelect) onSelect('Discover')
                    }}
                  >
                    Explore Discover
                  </button>
                </div>
              )
            )}
          </div>
        ) : (
          <div className="sidebar-section" data-testid="sidebar-section-unified">
            {visibleItems.map(item => {
              const name = typeof item === 'string' ? item : item.name
              const meta = (typeof item === 'object' ? item.meta : null) || (typeof item === 'object' && item.id ? playlistMetadata[item.id] : null) || playlistMetadata[name]
              const savedArtistObj = (typeof item === 'object' && item.artistData) || savedArtistMap.get(name)
              const count = meta?.trackCount ?? meta?.tracks?.length ?? savedArtistObj?.track_count ?? savedArtistObj?.tracks?.length ?? (playlists[name]?.length || 0)
              const firstTrack = (Array.isArray(meta?.tracks) && meta.tracks[0]?.path) ?? savedArtistObj?.first_track_path ?? (Array.isArray(savedArtistObj?.tracks) ? savedArtistObj.tracks[0] : null) ?? playlists[name]?.[0]
              const isActive = (meta?.id && activePlaylistMeta?.id)
                ? activePlaylistMeta.id === meta.id
                : (name === currentPlaylist)
              const isArtistItem = (typeof item === 'object' && item.isArtist) || isArtist(name)
              const isMyPlaylistItem = isUserCreated(name, meta)
              const visibility = meta?.visibility || 'private'
              const stableKey = typeof item === 'object' ? (item.id || name) : name

              return (
                <PlaylistItemRow
                  key={stableKey}
                  name={name}
                  count={count}
                  firstTrack={firstTrack}
                  token={token}
                  isActive={isActive}
                  isArtist={isArtistItem}
                  isMyPlaylist={isMyPlaylistItem}
                  visibility={visibility}
                  sidebarCollapsed={sidebarCollapsed}
                  meta={meta}
                  onSelect={onSelect}
                  onSelectArtist={onSelectArtist}
                  artistData={savedArtistObj}
                  onDelete={handleDeleteItem}
                  username={username}
                />
              )
            })}
          </div>
        )}
      </nav>
    </aside>
  )
}

export default React.memo(Sidebar)
