import React from 'react'
import LibraryHealthTab from './LibraryHealthTab.jsx'
import SearchAnalyticsTab from './SearchAnalyticsTab.jsx'
import {
  MusicIcon,
  UsersIcon,
  AlertCircleIcon,
  RefreshIcon,
  formatDuration,
  formatTimestamp,
} from './AdminUtils.jsx'

export default function MusicTab({
  analytics,
  analyticsLoading,
  analyticsError,
  fetchAnalytics,
  adminPlaylists,
  playlistsLoading,
  playlistsError,
  fetchAdminPlaylists,
  handleToggleAdminPlaylistVisibility,
  handleOpenAccessModal,
  effectiveTz,
  timeframe,
}) {
  return (
    <div className="music-tab-view" data-testid="music-tab-content">
      {analyticsLoading ? (
        <div className="admin-loading-state" data-testid="music-analytics-loading">
          <span className="admin-spinner" />
          <span>Loading catalog metrics...</span>
        </div>
      ) : analyticsError ? (
        <div className="admin-empty-state admin-error-state" data-testid="music-analytics-error" style={{ borderColor: 'var(--red)' }}>
          <AlertCircleIcon size={28} />
          <h3 style={{ color: 'var(--red)' }}>Failed to Load Music Analytics</h3>
          <p>{analyticsError}</p>
          <button
            className="admin-nav-btn"
            onClick={fetchAnalytics}
            style={{ marginTop: 16 }}
          >
            <RefreshIcon />
            <span>Retry Analytics</span>
          </button>
        </div>
      ) : (
        <>
          {/* Top 20 Most Played Songs */}
          <div className="admin-panel">
            <div className="admin-panel-header">
              <div>
                <div className="admin-panel-title">
                  <MusicIcon />
                  <span>Top 20 Most Played Tracks</span>
                </div>
                <div className="admin-panel-subtitle">Tracks ranked by accumulated stream time in timeframe</div>
              </div>
            </div>

            {(!analytics?.top_tracks || analytics.top_tracks.length === 0) ? (
              <p className="no-data-msg">No track playback events recorded for this timeframe.</p>
            ) : (
              <div className="admin-table-container">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th style={{ width: 40 }}>#</th>
                      <th>Song Title &amp; Artist</th>
                      <th>Playlist</th>
                      <th>Stream Time</th>
                      <th>Play Count</th>
                      <th>Unique Listeners</th>
                      <th>Last Streamed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analytics.top_tracks.map((t, idx) => {
                      const topSec = analytics.top_tracks[0]?.total_seconds || 1
                      const pct = Math.max(8, Math.round((t.total_seconds / topSec) * 100))

                      return (
                        <tr key={t.track_id}>
                          <td>
                            <span className="track-rank-badge">#{idx + 1}</span>
                          </td>
                          <td>
                            <div style={{ fontWeight: 700, color: 'var(--text)' }}>{t.name}</div>
                            <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>{t.artist}</div>
                          </td>
                          <td>{t.playlist}</td>
                          <td>
                            <div style={{ fontWeight: 700 }}>{formatDuration(t.total_seconds)}</div>
                            <div className="rank-bar-bg">
                              <div className="rank-bar-fill" style={{ width: `${pct}%` }} />
                            </div>
                          </td>
                          <td>{t.play_count}</td>
                          <td>{t.unique_listeners}</td>
                          <td>{t.last_played ? formatTimestamp(t.last_played, effectiveTz) : 'N/A'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Top Artists and Playlists Grid */}
          <div className="admin-grid-2col">
            <div className="admin-panel">
              <div className="admin-panel-header">
                <div className="admin-panel-title">Top Artists Leaderboard</div>
              </div>
              {(!analytics?.top_artists || analytics.top_artists.length === 0) ? (
                <p className="no-data-msg">No artist stats available.</p>
              ) : (
                <div className="admin-table-container">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Artist</th>
                        <th>Streams</th>
                        <th>Duration</th>
                        <th>Catalog</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.top_artists.map(a => (
                        <tr key={a.artist}>
                          <td style={{ fontWeight: 700, color: 'var(--text)' }}>{a.artist}</td>
                          <td>{a.play_count}</td>
                          <td>{formatDuration(a.total_seconds)}</td>
                          <td>{a.track_count} songs</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="admin-panel">
              <div className="admin-panel-header">
                <div className="admin-panel-title">Top Playlists Activity</div>
              </div>
              {(!analytics?.top_playlists || analytics.top_playlists.length === 0) ? (
                <p className="no-data-msg">No playlist stats available.</p>
              ) : (
                <div className="admin-table-container">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Playlist</th>
                        <th>Streams</th>
                        <th>Duration</th>
                        <th>Unique Tracks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.top_playlists.map(p => (
                        <tr key={p.playlist}>
                          <td style={{ fontWeight: 700, color: 'var(--text)' }}>{p.playlist}</td>
                          <td>{p.play_count}</td>
                          <td>{formatDuration(p.total_seconds)}</td>
                          <td>{p.unique_tracks}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Playlists Management & Access Controls */}
            <div className="admin-panel" data-testid="admin-playlists-panel" style={{ marginTop: 24 }}>
              <div className="admin-panel-header">
                <div>
                  <div className="admin-panel-title">
                    <MusicIcon />
                    <span>All Playlists &amp; Access Controls</span>
                  </div>
                  <div className="admin-panel-subtitle">
                    Manage playlist visibility (Public / Private) and user access grants.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    className="admin-nav-btn"
                    onClick={fetchAdminPlaylists}
                    disabled={playlistsLoading}
                    aria-label="Refresh playlists"
                    data-testid="btn-refresh-admin-playlists"
                  >
                    <RefreshIcon />
                    <span>Refresh</span>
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
              ) : adminPlaylists.length === 0 ? (
                <div className="empty-state" style={{ padding: 36 }}>
                  <MusicIcon />
                  <h3 style={{ marginTop: 10, fontSize: '14px' }}>No Playlists Recorded</h3>
                  <p style={{ fontSize: '12px' }}>No user or folder playlists have been created yet.</p>
                </div>
              ) : (
                <div className="admin-table-container">
                  <table className="admin-table" data-testid="admin-playlists-table">
                    <thead>
                      <tr>
                        <th style={{ width: '28%' }}>Title</th>
                        <th style={{ width: '18%' }}>Owner</th>
                        <th style={{ width: '20%' }}>Visibility</th>
                        <th style={{ width: '12%' }}>Tracks</th>
                        <th style={{ width: '22%', textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adminPlaylists.map(pl => (
                        <tr key={pl.id} data-testid={`playlist-row-${pl.id}`}>
                          <td>
                            <div style={{ fontWeight: 600, fontSize: '13px' }}>{pl.title || pl.name}</div>
                            <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>ID: {pl.id}</div>
                          </td>
                          <td>
                            <span data-testid={`playlist-owner-${pl.id}`} style={{ fontWeight: 600 }}>{pl.owner}</span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span
                                className={`visibility-badge ${pl.visibility}`}
                                data-testid={`playlist-visibility-${pl.id}`}
                              >
                                {pl.visibility === 'public' ? 'public' : 'private'}
                              </span>
                              <button
                                type="button"
                                className="admin-nav-btn small"
                                onClick={() => handleToggleAdminPlaylistVisibility(pl)}
                                title={`Toggle visibility to ${pl.visibility === 'public' ? 'private' : 'public'}`}
                                data-testid={`btn-toggle-visibility-${pl.id}`}
                              >
                                <span>{pl.visibility === 'public' ? 'Make Private' : 'Make Public'}</span>
                              </button>
                            </div>
                          </td>
                          <td>
                            <span style={{ fontWeight: 600 }}>{pl.track_count ?? 0}</span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <button
                              type="button"
                              className="admin-nav-btn small"
                              onClick={() => handleOpenAccessModal(pl)}
                              data-testid={`btn-manage-access-${pl.id}`}
                              aria-label={`Manage access for ${pl.title || pl.name}`}
                            >
                              <UsersIcon width={14} height={14} />
                              <span>Manage Access</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <LibraryHealthTab analytics={analytics} />
          <SearchAnalyticsTab analytics={analytics} timeframe={timeframe} />
        </>
      )}
    </div>
  )
}
