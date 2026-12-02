import React, { useState, useEffect, useRef } from 'react'
import { SongThumb } from './DiscoverCards.jsx'

function formatDuration(sec) {
  if (!sec || isNaN(sec) || sec <= 0) return ''
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

export default function DiscoverSongRow({
  song,
  token,
  onPlayTracks,
  onToggleSaveTrack,
  onAddToPlaylist,
  onToggleFavorite,
  favorites = [],
  savedTracks = [],
  onDownloadTrack
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const moreBtnRef = useRef(null)

  const isFav = Array.isArray(favorites) && favorites.some(f => (typeof f === 'string' ? f : f?.path) === song.path)
  const isSaved = Array.isArray(savedTracks) && savedTracks.some(t => (typeof t === 'string' ? t : t?.path) === song.path)

  const handlePlay = (e) => {
    if (e) e.stopPropagation()
    if (onPlayTracks) {
      onPlayTracks([song], 0, false)
    }
  }

  useEffect(() => {
    if (!isMenuOpen) return
    const handleClickOutside = (e) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target) &&
        moreBtnRef.current &&
        !moreBtnRef.current.contains(e.target)
      ) {
        setIsMenuOpen(false)
      }
    }
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setIsMenuOpen(false)
        moreBtnRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isMenuOpen])

  const handleDownload = (e) => {
    e.stopPropagation()
    setIsMenuOpen(false)
    if (onDownloadTrack) {
      onDownloadTrack(song)
    } else {
      try {
        const a = document.createElement('a')
        a.href = `/api/stream/${encodeURIComponent(song.path)}?token=${encodeURIComponent(token || '')}`
        a.download = song.title || song.name || 'track'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
      } catch {}
    }
  }

  return (
    <div
      className="discover-song-row"
      role="button"
      tabIndex={0}
      onClick={handlePlay}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handlePlay(e)
        }
      }}
      data-testid={`discover-song-row-${song.id || song.path}`}
      aria-label={`Play ${song.title || song.name} by ${song.artist}`}
    >
      <div className="discover-song-main">
        <div className="discover-song-cover-container">
          <SongThumb track={song} token={token} />
          <button
            type="button"
            className="discover-song-play-btn"
            onClick={handlePlay}
            aria-label={`Play ${song.title || song.name}`}
            title={`Play ${song.title || song.name}`}
            data-testid="song-play-btn"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </button>
        </div>

        <div className="discover-song-meta">
          <span className="discover-song-title" title={song.title || song.name} data-testid="song-title">
            {song.title || song.name}
          </span>
          <span className="discover-song-artist" title={song.artist} data-testid="song-artist">
            {song.artist}
          </span>
        </div>
      </div>

      {song.album && (
        <div className="discover-song-album" title={song.album} data-testid="song-album">
          {song.album}
        </div>
      )}

      {song.duration > 0 && (
        <div className="discover-song-duration" data-testid="song-duration">
          {formatDuration(song.duration)}
        </div>
      )}

      <div className="discover-song-actions" onClick={(e) => e.stopPropagation()}>
        {onToggleFavorite && (
          <button
            type="button"
            className={`discover-song-action-btn ${isFav ? 'active' : ''}`}
            onClick={(e) => {
              e.stopPropagation()
              onToggleFavorite(song)
            }}
            aria-label={isFav ? 'Remove from favorites' : 'Add to favorites'}
            title={isFav ? 'Remove from favorites' : 'Add to favorites'}
            data-testid="song-fav-btn"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill={isFav ? 'var(--red, #EF4444)' : 'none'} stroke={isFav ? 'var(--red, #EF4444)' : 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
            </svg>
          </button>
        )}

        <button
          type="button"
          ref={moreBtnRef}
          className="discover-song-more-btn"
          onClick={(e) => {
            e.stopPropagation()
            setIsMenuOpen(prev => !prev)
          }}
          aria-label={`More actions for ${song.title || song.name}`}
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
          data-testid="song-more-btn"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <circle cx="12" cy="5" r="2" />
            <circle cx="12" cy="12" r="2" />
            <circle cx="12" cy="19" r="2" />
          </svg>
        </button>

        {isMenuOpen && (
          <div
            ref={menuRef}
            className="discover-song-menu"
            role="menu"
            aria-label={`Actions for ${song.title || song.name}`}
            data-testid="song-action-menu"
          >
            <button
              type="button"
              role="menuitem"
              className="discover-song-menu-item"
              onClick={handlePlay}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
              <span>Play</span>
            </button>

            {onAddToPlaylist && (
              <button
                type="button"
                role="menuitem"
                className="discover-song-menu-item"
                onClick={(e) => {
                  e.stopPropagation()
                  setIsMenuOpen(false)
                  onAddToPlaylist(song)
                }}
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                  <path d="M14 10H2v2h12v-2zm0-4H2v2h12V6zm4 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM2 16h8v-2H2v2z" />
                </svg>
                <span>Add to Playlist</span>
              </button>
            )}

            {onToggleSaveTrack && (
              <button
                type="button"
                role="menuitem"
                className="discover-song-menu-item"
                onClick={(e) => {
                  e.stopPropagation()
                  setIsMenuOpen(false)
                  onToggleSaveTrack(song, !isSaved)
                }}
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill={isSaved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
                  <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                </svg>
                <span>{isSaved ? 'Remove from Library' : 'Save to Library'}</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              className="discover-song-menu-item"
              onClick={handleDownload}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" />
              </svg>
              <span>Download</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
