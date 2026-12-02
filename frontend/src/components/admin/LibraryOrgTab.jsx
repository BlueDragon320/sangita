import React from 'react'
import {
  FolderIcon,
  MusicIcon,
  PlusIcon,
  EditIcon,
  TrashIcon,
  GlobeIcon,
  LockIcon,
  AlertCircleIcon,
  EmptyArtistIcon,
  RefreshIcon,
  strHue,
  formatNumber,
  formatTimestamp,
} from './AdminUtils.jsx'

export default function LibraryOrgTab({
  folders,
  foldersLoading,
  foldersError,
  folderStats,
  fetchFolders,
  handleOpenClassifyModal,
  users,
  adminPlaylists,
  filteredPlaylists,
  playlistsLoading,
  playlistsError,
  playlistSearch,
  setPlaylistSearch,
  playlistVisibilityFilter,
  setPlaylistVisibilityFilter,
  fetchAdminPlaylists,
  handleOpenDeletePlaylist,
  artists,
  artistsLoading,
  artistsError,
  fetchArtists,
  setArtistModal,
  timezone,
}) {
  return (
    <div className="library-org-view" data-testid="library-org-tab-content">
      {/* 1. Folder Classification Panel */}
      <div className="admin-panel" data-testid="folder-classification-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <FolderIcon width={20} height={20} />
              <span>Folder Classification</span>
            </div>
            <div className="admin-panel-subtitle">
              Classify physical audio folders as Artists or Playlists, assign custom display titles, and map catalog entities.
            </div>
          </div>
          <button
            type="button"
            className="admin-nav-btn"
            onClick={fetchFolders}
            disabled={foldersLoading}
            aria-label="Refresh folders"
            data-testid="btn-refresh-folders"
          >
            <RefreshIcon />
            <span>{foldersLoading ? 'Scanning…' : 'Refresh Folders'}</span>
          </button>
        </div>

        {/* Summary Stats */}
        <div className="library-summary-cards">
          <div className="library-stat-card">
            <div className="library-stat-num">{folderStats.total}</div>
            <div className="library-stat-lbl">Detected Folders</div>
          </div>
          <div className="library-stat-card">
            <div className="library-stat-num artist-color">{folderStats.artists}</div>
            <div className="library-stat-lbl">Artist Folders</div>
          </div>
          <div className="library-stat-card">
            <div className="library-stat-num playlist-color">{folderStats.playlists}</div>
            <div className="library-stat-lbl">Playlist Folders</div>
          </div>
          <div className="library-stat-card">
            <div className="library-stat-num unclassified-color">{folderStats.unclassified}</div>
            <div className="library-stat-lbl">Unclassified</div>
          </div>
          <div className="library-stat-card">
            <div className="library-stat-num">{folderStats.totalTracks}</div>
            <div className="library-stat-lbl">Total Audio Tracks</div>
          </div>
        </div>

        {/* Folder Table */}
        {foldersLoading && folders.length === 0 ? (
          <div className="loading-state" style={{ padding: 36 }}>
            <div className="spinner" />
            <p>Scanning source folders…</p>
          </div>
        ) : foldersError ? (
          <div className="admin-empty-state admin-error-state" style={{ borderColor: 'var(--red)', margin: '16px 0' }}>
            <AlertCircleIcon size={28} />
            <h3 style={{ color: 'var(--red)' }}>Failed to Load Folders</h3>
            <p>{foldersError}</p>
            <button className="admin-nav-btn" onClick={fetchFolders} style={{ marginTop: 12 }}>
              <RefreshIcon />
              <span>Retry</span>
            </button>
          </div>
        ) : folders.length === 0 ? (
          <div className="empty-state" style={{ padding: 36 }}>
            <FolderIcon width={40} height={40} />
            <h3 style={{ marginTop: 10, fontSize: '14px' }}>No Source Folders Detected</h3>
            <p style={{ fontSize: '12px' }}>Check that MUSIC_DIR contains audio files or subdirectories.</p>
          </div>
        ) : (
          <div className="admin-table-container">
            <table className="admin-table">
              <thead>
                <tr>
                  <th style={{ width: '22%' }}>Source Folder</th>
                  <th style={{ width: '15%' }}>Classification</th>
                  <th style={{ width: '20%' }}>Display Name</th>
                  <th style={{ width: '18%' }}>Mapped Artist</th>
                  <th style={{ width: '10%' }}>Tracks</th>
                  <th style={{ width: '15%' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {folders.map(f => (
                  <tr key={f.folder} data-testid={`folder-row-${f.folder}`}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <FolderIcon width={16} height={16} />
                        <strong style={{ fontFamily: 'monospace', fontSize: '12.5px' }}>{f.folder}</strong>
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginTop: 2 }}>
                        Grants: {f.user_access_grants?.includes('*') || f.user_access_grants?.length === users.length
                          ? 'All Users (*)'
                          : f.user_access_grants?.join(', ') || 'No users'}
                      </div>
                    </td>
                    <td>
                      <span className={`classification-pill ${f.classification}`}>
                        {f.classification === 'artist' ? (<><span className="status-dot artist" />Artist</>) : f.classification === 'playlist' ? (<><span className="status-dot playlist" />Playlist</>) : (<><span className="status-dot unclassified" />Unclassified</>)}
                      </span>
                    </td>
                    <td>
                      <span style={{ fontWeight: 600 }}>{f.display_name || f.folder}</span>
                    </td>
                    <td>
                      {f.mapped_artist ? (
                        <span style={{ color: 'var(--accent)', fontWeight: 600 }}>{f.mapped_artist}</span>
                      ) : (
                        <span style={{ color: 'var(--text-dim)' }}>—</span>
                      )}
                    </td>
                    <td>
                      <span style={{ fontWeight: 600 }}>{formatNumber(f.track_count)}</span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="admin-nav-btn small"
                        onClick={() => handleOpenClassifyModal(f)}
                        data-testid={`btn-classify-folder-${f.folder}`}
                        aria-label={`Classify folder ${f.folder}`}
                      >
                        <EditIcon />
                        <span>Classify</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 2. Global Playlist Inventory Panel */}
      <div className="admin-panel" data-testid="global-playlist-inventory-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <MusicIcon />
              <span>Global Playlist Inventory</span>
            </div>
            <div className="admin-panel-subtitle">
              Inspect all user-created and system folder playlists across all users, filter visibility, and manage administrative actions.
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <input
              type="search"
              className="admin-input-search"
              placeholder="Search by title or owner…"
              value={playlistSearch}
              onChange={e => setPlaylistSearch(e.target.value)}
              data-testid="input-playlist-search"
              aria-label="Search playlists"
            />

            <div className="timeframe-pill-group" role="group" aria-label="Filter playlists by visibility">
              <button
                type="button"
                className={`timeframe-pill ${playlistVisibilityFilter === 'all' ? 'active' : ''}`}
                onClick={() => setPlaylistVisibilityFilter('all')}
                data-testid="filter-visibility-all"
              >
                All ({adminPlaylists.length})
              </button>
              <button
                type="button"
                className={`timeframe-pill ${playlistVisibilityFilter === 'public' ? 'active' : ''}`}
                onClick={() => setPlaylistVisibilityFilter('public')}
                data-testid="filter-visibility-public"
              >
                Public
              </button>
              <button
                type="button"
                className={`timeframe-pill ${playlistVisibilityFilter === 'private' ? 'active' : ''}`}
                onClick={() => setPlaylistVisibilityFilter('private')}
                data-testid="filter-visibility-private"
              >
                Private
              </button>
            </div>

            <button
              type="button"
              className="admin-nav-btn"
              onClick={fetchAdminPlaylists}
              disabled={playlistsLoading}
              aria-label="Refresh playlists"
              data-testid="btn-refresh-playlists"
            >
              <RefreshIcon />
            </button>
          </div>
        </div>

        {playlistsLoading && adminPlaylists.length === 0 ? (
          <div className="loading-state" style={{ padding: 36 }}>
            <div className="spinner" />
            <p>Loading playlist inventory…</p>
          </div>
        ) : playlistsError ? (
          <div className="admin-empty-state admin-error-state" style={{ borderColor: 'var(--red)', margin: '16px 0' }}>
            <AlertCircleIcon size={28} />
            <h3 style={{ color: 'var(--red)' }}>Failed to Load Playlists</h3>
            <p>{playlistsError}</p>
            <button className="admin-nav-btn" onClick={fetchAdminPlaylists} style={{ marginTop: 12 }}>
              <RefreshIcon />
              <span>Retry</span>
            </button>
          </div>
        ) : filteredPlaylists.length === 0 ? (
          <div className="empty-state" style={{ padding: 36 }}>
            <MusicIcon />
            <h3 style={{ marginTop: 10, fontSize: '14px' }}>No Playlists Found</h3>
            <p style={{ fontSize: '12px' }}>
              {playlistSearch || playlistVisibilityFilter !== 'all'
                ? 'No playlists match your search and filter criteria.'
                : 'No user playlists or folder playlists have been recorded yet.'}
            </p>
          </div>
        ) : (
          <div className="admin-table-container">
            <table className="admin-table">
              <thead>
                <tr>
                  <th style={{ width: '25%' }}>Title</th>
                  <th style={{ width: '16%' }}>Owner</th>
                  <th style={{ width: '14%' }}>Visibility</th>
                  <th style={{ width: '15%' }}>Type</th>
                  <th style={{ width: '10%' }}>Tracks</th>
                  <th style={{ width: '12%' }}>Created</th>
                  <th style={{ width: '8%', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPlaylists.map(pl => (
                  <tr key={pl.id} data-testid={`playlist-row-${pl.id}`}>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: '13px' }}>{pl.title}</div>
                      <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>ID: {pl.id}</div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            display: 'inline-block',
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            background: pl.owner === 'system' ? 'var(--accent)' : `hsl(${strHue(pl.owner)}, 70%, 55%)`
                          }}
                        />
                        <span style={{ fontWeight: 600 }}>{pl.owner}</span>
                      </div>
                    </td>
                    <td>
                      <span className={`visibility-badge ${pl.visibility}`}>
                        {pl.visibility === 'public' ? (
                          <>
                            <GlobeIcon width={12} height={12} />
                            <span>Public</span>
                          </>
                        ) : (
                          <>
                            <LockIcon width={12} height={12} />
                            <span>Private</span>
                          </>
                        )}
                      </span>
                    </td>
                    <td>
                      <span className={`playlist-type-pill ${pl.is_folder_playlist ? 'folder' : 'user'}`}>
                        {pl.is_folder_playlist ? (<><span className="status-dot folder" />Folder playlist</>) : (<><span className="status-dot user" />User playlist</>)}
                      </span>
                    </td>
                    <td>
                      <span style={{ fontWeight: 600 }}>{formatNumber(pl.track_count)}</span>
                    </td>
                    <td>
                      <span style={{ fontSize: '11px', color: 'var(--text-sub)' }}>
                        {formatTimestamp(pl.created_at, timezone)}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="admin-action-btn delete"
                        onClick={() => handleOpenDeletePlaylist(pl)}
                        title={`Delete playlist ${pl.title}`}
                        aria-label={`Delete playlist ${pl.title}`}
                        data-testid={`btn-delete-playlist-${pl.id}`}
                      >
                        <TrashIcon />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 3. Artists Management Panel */}
      <div className="admin-panel" data-testid="artists-management-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <span>Artists Management</span>
            </div>
            <div className="admin-panel-subtitle">
              Manage catalog artist profiles, descriptions, and linked audio collections.
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              className="admin-nav-btn primary"
              onClick={() => setArtistModal({ open: true, name: '', bio: '', saving: false, error: null })}
              data-testid="btn-add-artist"
            >
              <PlusIcon />
              <span>Add New Artist</span>
            </button>
            <button
              type="button"
              className="admin-nav-btn"
              onClick={fetchArtists}
              disabled={artistsLoading}
              aria-label="Refresh artists"
              data-testid="btn-refresh-artists"
            >
              <RefreshIcon />
            </button>
          </div>
        </div>

        {artistsLoading && artists.length === 0 ? (
          <div className="loading-state" style={{ padding: 36 }}>
            <div className="spinner" />
            <p>Loading artists catalog…</p>
          </div>
        ) : artistsError ? (
          <div className="admin-empty-state admin-error-state" style={{ borderColor: 'var(--red)', margin: '16px 0' }}>
            <AlertCircleIcon size={28} />
            <h3 style={{ color: 'var(--red)' }}>Failed to Load Artists</h3>
            <p>{artistsError}</p>
            <button className="admin-nav-btn" onClick={fetchArtists} style={{ marginTop: 12 }}>
              <RefreshIcon />
              <span>Retry</span>
            </button>
          </div>
        ) : artists.length === 0 ? (
          <div className="empty-state" style={{ padding: 36 }}>
            <EmptyArtistIcon size={32} />
            <h3 style={{ marginTop: 6, fontSize: '14px' }}>No Catalog Artists Configured</h3>
            <p style={{ fontSize: '12px' }}>
              Click "Add New Artist" to register an artist profile or classify a source folder to automatically register one.
            </p>
          </div>
        ) : (
          <div className="admin-table-container">
            <table className="admin-table">
              <thead>
                <tr>
                  <th style={{ width: '25%' }}>Artist Name</th>
                  <th style={{ width: '35%' }}>Bio / Description</th>
                  <th style={{ width: '15%' }}>Mapped Folders</th>
                  <th style={{ width: '12%' }}>Total Tracks</th>
                  <th style={{ width: '13%' }}>Created</th>
                </tr>
              </thead>
              <tbody>
                {artists.map(a => (
                  <tr key={a.id} data-testid={`artist-row-${a.id}`}>
                    <td>
                      <strong style={{ fontSize: '13px', color: 'var(--text)' }}>{a.name}</strong>
                      <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>ID: #{a.id}</div>
                    </td>
                    <td>
                      <span style={{ color: a.bio ? 'var(--text-sub)' : 'var(--text-dim)', fontSize: '12px' }}>
                        {a.bio || 'No biography entered'}
                      </span>
                    </td>
                    <td>
                      <span style={{ fontWeight: 600 }}>{formatNumber(a.folder_count)}</span>
                    </td>
                    <td>
                      <span style={{ fontWeight: 600 }}>{formatNumber(a.track_count)}</span>
                    </td>
                    <td>
                      <span style={{ fontSize: '11px', color: 'var(--text-sub)' }}>
                        {formatTimestamp(a.created_at, timezone)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
