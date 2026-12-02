import React, { useState } from 'react'

export function strHue(str) {
  let h = 0
  for (const c of (str || '')) h = (h * 31 + c.charCodeAt(0)) | 0
  return Math.abs(h) % 360
}

export function isPlaylistName(name) {
  if (name === 'Favorites' || name === 'Library') return true
  const lower = (name || '').toLowerCase()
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

export function isArtistName(name) {
  return !isPlaylistName(name)
}

export function ArtistAvatar({ artist, token }) {
  const [imgErr, setImgErr] = useState(false)
  const coverUrl = artist?.image_url || (artist?.first_track_path
    ? `/api/cover/${artist.first_track_path.split('/').map(encodeURIComponent).join('/')}?token=${encodeURIComponent(token || '')}&v=2`
    : artist?.name
    ? `/api/cover/${encodeURIComponent(artist.name)}?token=${encodeURIComponent(token || '')}&v=2`
    : null)

  const hue = strHue(artist?.name || 'Artist')

  if (!imgErr && coverUrl && token) {
    return (
      <div className="discover-artist-avatar-wrap">
        <img
          src={coverUrl}
          alt={artist?.name || 'Artist'}
          onError={() => setImgErr(true)}
          className="discover-artist-avatar-img"
          data-testid="artist-avatar"
        />
      </div>
    )
  }

  return (
    <div
      className="discover-artist-avatar-wrap"
      style={{
        background: `linear-gradient(135deg, hsl(${hue}, 60%, 35%), hsl(${(hue + 45) % 360}, 55%, 20%))`
      }}
      data-testid="artist-avatar"
    >
      <div className="discover-artist-avatar-fallback">
        {(artist?.name || 'A').slice(0, 1).toUpperCase()}
      </div>
    </div>
  )
}

export function PlaylistThumb({ playlist, token }) {
  const [imgErr, setImgErr] = useState(false)
  const firstTrack = playlist?.first_track_path || (Array.isArray(playlist?.tracks) ? (typeof playlist.tracks[0] === 'string' ? playlist.tracks[0] : playlist.tracks[0]?.path) : null)
  const coverUrl = playlist?.image_url || (firstTrack
    ? `/api/cover/${firstTrack.split('/').map(encodeURIComponent).join('/')}?token=${encodeURIComponent(token || '')}&v=2`
    : playlist?.name
    ? `/api/cover/${encodeURIComponent(playlist.name)}?token=${encodeURIComponent(token || '')}&v=2`
    : null)

  const hue = strHue(playlist?.name || 'Playlist')

  if (!imgErr && coverUrl && token) {
    return (
      <div className="discover-playlist-thumb-wrap">
        <img
          src={coverUrl}
          alt={playlist?.name || 'Playlist'}
          onError={() => setImgErr(true)}
          className="discover-playlist-thumb-img"
        />
      </div>
    )
  }

  return (
    <div
      className="discover-playlist-thumb-wrap"
      style={{
        background: `linear-gradient(135deg, hsl(${hue}, 55%, 28%), hsl(${(hue + 50) % 360}, 50%, 15%))`
      }}
    >
      <div className="discover-playlist-thumb-fallback">
        <svg viewBox="0 0 24 24" width="32" height="32" fill="var(--accent)">
          <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
        </svg>
      </div>
    </div>
  )
}

export function SongThumb({ track, token }) {
  const [imgErr, setImgErr] = useState(false)
  const trackPath = track?.path || ''
  const coverUrl = !imgErr && trackPath && token
    ? `/api/cover/${trackPath.split('/').map(encodeURIComponent).join('/')}?token=${encodeURIComponent(token)}&v=2`
    : null
  const hue = strHue(track?.title || track?.name || 'Song')

  if (coverUrl) {
    return (
      <div className="discover-song-thumb">
        <img
          src={coverUrl}
          alt=""
          onError={() => setImgErr(true)}
          className="discover-song-thumb-img"
          data-testid="song-thumbnail"
        />
      </div>
    )
  }

  return (
    <div
      className="discover-song-thumb discover-song-thumb-fallback"
      style={{
        background: `linear-gradient(135deg, hsl(${hue}, 55%, 30%), hsl(${(hue + 40) % 360}, 50%, 15%))`
      }}
      aria-hidden="true"
      data-testid="song-thumbnail"
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="var(--accent, currentColor)">
        <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
      </svg>
    </div>
  )
}

function BookmarkIcon({ saved }) {
  return saved ? (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  )
}

export function DiscoverArtistCard({ artist, token, isSaved, onSelectArtist, onPlayArtist, onSaveArtist, hasPlayHandler }) {
  return (
    <div
      className="discover-artist-card"
      role="button"
      tabIndex={0}
      onClick={() => onSelectArtist?.(artist.id, artist.name, artist)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelectArtist?.(artist.id, artist.name, artist)
        }
      }}
      aria-label={`View artist ${artist.name}`}
      data-testid={`artist-card-${artist.id || artist.name}`}
    >
      <ArtistAvatar artist={artist} token={token} />
      <h3 className="discover-artist-name" title={artist.name} data-testid="artist-name">
        {artist.name}
      </h3>
      <p className="discover-artist-count" data-testid="artist-track-count">
        {artist.track_count} {artist.track_count === 1 ? 'song' : 'songs'}
      </p>

      {artist.track_count > 0 && hasPlayHandler && (
        <button
          type="button"
          className="discover-card-play-btn"
          onClick={(e) => onPlayArtist(e, artist)}
          aria-label={`Play songs by ${artist.name}`}
          title={`Play ${artist.name}`}
          data-testid="artist-play-btn"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
      )}

      <button
        type="button"
        className={`discover-card-save-btn discover-artist-save-btn ${isSaved ? 'saved' : ''} ${(!hasPlayHandler || artist.track_count === 0) ? 'no-play' : ''}`}
        onClick={(e) => onSaveArtist(e, artist)}
        aria-label={isSaved ? 'Remove from library' : 'Save to library'}
        title={isSaved ? 'Remove from library' : 'Save to library'}
        data-testid="discover-add-artist-btn"
      >
        <span data-testid={`add-to-my-playlists-${artist.name}`} style={{ display: 'none' }} aria-hidden="true" />
        <BookmarkIcon saved={isSaved} />
      </button>
    </div>
  )
}

export function DiscoverPlaylistCard({
  playlist,
  kind = 'public',
  token,
  isSaved,
  onSelectPlaylist,
  onPlayPlaylist,
  onSavePlaylist,
  hasPlayHandler,
}) {
  const pl = playlist
  const testIdPrefix = kind === 'shared'
    ? `shared-playlist-card-${pl.id || pl.name}`
    : kind === 'folder'
    ? `folder-playlist-card-${pl.name}`
    : `public-playlist-card-${pl.id || pl.name}`

  const titleTestId = kind === 'shared'
    ? 'shared-playlist-title'
    : kind === 'folder'
    ? 'folder-playlist-title'
    : 'public-playlist-title'

  const countTestId = kind === 'shared'
    ? 'shared-playlist-count'
    : kind === 'folder'
    ? 'folder-playlist-count'
    : 'public-playlist-count'

  const playTestId = kind === 'folder' ? 'folder-playlist-play-btn' : 'playlist-play-btn'
  const ariaPrefix = kind === 'shared' ? 'Open shared playlist' : kind === 'folder' ? 'Open folder playlist' : 'Open public playlist'

  return (
    <div
      className="discover-playlist-card"
      role="button"
      tabIndex={0}
      onClick={() => onSelectPlaylist?.(pl.title || pl.name, pl)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelectPlaylist?.(pl.title || pl.name, pl)
        }
      }}
      aria-label={`${ariaPrefix} ${pl.name}`}
      data-testid={testIdPrefix}
    >
      <PlaylistThumb playlist={pl} token={token} />
      <div className="discover-playlist-info">
        <h3 className="discover-playlist-name" title={pl.name} data-testid={titleTestId}>
          {pl.name}
        </h3>
        <div className="discover-playlist-meta-row">
          {kind === 'folder' ? (
            <span className="folder-badge" data-testid="folder-badge">
              Folder
            </span>
          ) : (
            <>
              <span
                className="curator-badge"
                data-testid="curator-badge"
                title={kind === 'shared' ? `Shared by @${pl.curator}` : `Curated by @${pl.curator}`}
              >
                @{pl.curator}
              </span>
              <span className="visibility-badge" data-testid="visibility-badge">
                {kind === 'shared' ? 'Shared' : 'Public'}
              </span>
            </>
          )}
          <span className="discover-playlist-count" data-testid={countTestId}>
            {pl.track_count} {pl.track_count === 1 ? 'track' : 'tracks'}
          </span>
        </div>
      </div>

      <button
        type="button"
        className={`discover-card-save-btn ${isSaved ? 'saved' : ''} ${(!hasPlayHandler || pl.track_count === 0) ? 'no-play' : ''}`}
        onClick={(e) => onSavePlaylist(e, pl)}
        aria-label={isSaved ? 'Remove from library' : 'Save to library'}
        title={isSaved ? 'Remove from library' : 'Save to library'}
        data-testid="discover-add-playlist-btn"
      >
        <span data-testid={`add-to-my-playlists-${pl.name}`} style={{ display: 'none' }} aria-hidden="true" />
        <BookmarkIcon saved={isSaved} />
      </button>

      {pl.track_count > 0 && hasPlayHandler && (
        <button
          type="button"
          className="discover-card-play-btn"
          onClick={(e) => onPlayPlaylist(e, pl)}
          aria-label={`Play ${pl.name}`}
          title={`Play ${pl.name}`}
          data-testid={playTestId}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
      )}
    </div>
  )
}
