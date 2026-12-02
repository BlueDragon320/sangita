import React from 'react'
import DevicesTab from './DevicesTab.jsx'
import {
  FlameIcon,
  ActivityIcon,
  UsersIcon,
  DownloadIcon,
  AlertCircleIcon,
  RefreshIcon,
  strHue,
  formatDuration,
  formatTimestamp,
  exportJson,
} from './AdminUtils.jsx'

export default function ActivityTab({
  analytics,
  analyticsLoading,
  analyticsError,
  fetchAnalytics,
  logs,
  logsLoading,
  logsError,
  logsPage,
  logsTotalPages,
  logsTotalCount,
  logsSearch,
  setLogsSearch,
  logsUserFilter,
  setLogsUserFilter,
  users,
  fetchLogs,
  handleExportCSV,
  effectiveTz,
  timeframe,
}) {
  return (
    <div className="live-tab-view" data-testid="live-tab-content">
      {/* Live Now Section */}
      <div className="admin-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <FlameIcon />
              <span>Real-Time Active Listeners</span>
            </div>
            <div className="admin-panel-subtitle">Clients actively streaming audio right now</div>
          </div>
          <button className="admin-nav-btn" onClick={fetchAnalytics} data-testid="live-refresh-btn">
            <RefreshIcon />
            <span>Refresh Status</span>
          </button>
        </div>

        {analyticsLoading && !analytics?.live_sessions ? (
          <div className="admin-loading-state" data-testid="live-sessions-loading">
            <span className="admin-spinner" />
            <span>Checking active streams...</span>
          </div>
        ) : analyticsError && !analytics?.live_sessions ? (
          <div className="admin-empty-state admin-error-state" data-testid="live-sessions-error" style={{ borderColor: 'var(--red)', margin: '20px 0' }}>
            <AlertCircleIcon size={28} />
            <h3 style={{ color: 'var(--red)' }}>Failed to Load Live Sessions</h3>
            <p>{analyticsError}</p>
            <button className="admin-nav-btn" onClick={fetchAnalytics} style={{ marginTop: 16 }}>
              <RefreshIcon />
              <span>Retry Loading Status</span>
            </button>
          </div>
        ) : (!analytics?.live_sessions || analytics.live_sessions.length === 0) ? (
          <div className="admin-empty-chart">
            <UsersIcon />
            <span>No users currently streaming audio.</span>
          </div>
        ) : (
          <div className="live-sessions-grid">
            {analytics.live_sessions.map(s => {
              const hue = strHue(s.username)
              return (
                <div key={s.id} className="live-card">
                  <div className="live-card-top">
                    <div className="live-card-user">
                      <div className="live-user-avatar" style={{ background: `hsl(${hue}, 65%, 35%)` }}>
                        {s.username.slice(0, 2).toUpperCase()}
                      </div>
                      <span style={{ fontWeight: 700 }}>{s.username}</span>
                    </div>
                    <div className="admin-live-pill">
                      <span className="live-dot-pulse" />
                      <span>LIVE</span>
                    </div>
                  </div>

                  <div>
                    <div className="live-card-song" title={s.name}>{s.name}</div>
                    <div className="live-card-artist">{s.artist} • {s.playlist}</div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-dim)', borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                    <span>{s.device_name} ({s.device_type})</span>
                    <span>{s.browser} / {s.os}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Devices & Sync Handoff Panel */}
      <DevicesTab analytics={analytics} timeframe={timeframe} />

      {/* Playback Stream Audit Log */}
      <div className="admin-panel" style={{ marginTop: 18 }}>
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <ActivityIcon />
              <span>Playback Stream Audit Log</span>
            </div>
            <div className="admin-panel-subtitle">Searchable, paginated record of all playback pings ({logsTotalCount} total events)</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="admin-nav-btn" onClick={handleExportCSV}>
              <DownloadIcon />
              <span>Export Log to CSV</span>
            </button>
            <button
              type="button"
              className="admin-nav-btn"
              onClick={() => exportJson(`stream-audit-logs-p${logsPage}.json`, logs)}
            >
              <span>Export JSON</span>
            </button>
          </div>
        </div>

        <div className="admin-filter-toolbar">
          <input
            type="text"
            placeholder="Search song, device, browser..."
            value={logsSearch}
            onChange={e => setLogsSearch(e.target.value)}
            className="admin-input-search"
          />
          <select
            value={logsUserFilter}
            onChange={e => setLogsUserFilter(e.target.value)}
            className="admin-select-input"
          >
            <option value="">All Users</option>
            {users.map(u => (
              <option key={u.username} value={u.username}>{u.username}</option>
            ))}
          </select>
          <button className="admin-nav-btn" onClick={() => fetchLogs(1)}>Search</button>
        </div>

        {logsLoading ? (
          <div className="admin-loading-state" data-testid="logs-loading">
            <span className="admin-spinner" />
            <span>Loading stream audit logs...</span>
          </div>
        ) : logsError ? (
          <div className="admin-empty-state admin-error-state" data-testid="logs-error" style={{ borderColor: 'var(--red)', margin: '20px 0' }}>
            <AlertCircleIcon size={28} />
            <h3 style={{ color: 'var(--red)' }}>Failed to Load Audit Logs</h3>
            <p>{logsError}</p>
            <button className="admin-nav-btn" onClick={() => fetchLogs(logsPage)} style={{ marginTop: 16 }}>
              <RefreshIcon />
              <span>Retry Loading Logs</span>
            </button>
          </div>
        ) : logs.length === 0 ? (
          <p className="no-data-msg">No log events match query.</p>
        ) : (
          <>
            <div className="admin-table-container">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>User</th>
                    <th>Song Title &amp; Artist</th>
                    <th>Playlist</th>
                    <th>Device</th>
                    <th>Client (Browser / OS)</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map(log => (
                    <tr key={log.id}>
                      <td style={{ fontSize: '11px', whiteSpace: 'nowrap' }}>
                        {log.timestamp ? formatTimestamp(log.timestamp, effectiveTz) : 'N/A'}
                      </td>
                      <td><strong>{log.username}</strong></td>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--text)' }}>{log.name}</div>
                        <div style={{ fontSize: '10px', color: 'var(--text-dim)' }}>{log.artist}</div>
                      </td>
                      <td>{log.playlist}</td>
                      <td>{log.device_name}</td>
                      <td>{log.browser} / {log.os}</td>
                      <td>{formatDuration(log.duration_sec)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 }}>
              <span style={{ fontSize: '11px', color: 'var(--text-dim)' }}>
                Page {logsPage} of {logsTotalPages} ({logsTotalCount} total records)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="admin-nav-btn"
                  disabled={logsPage <= 1}
                  onClick={() => fetchLogs(logsPage - 1)}
                >
                  Previous
                </button>
                <button
                  className="admin-nav-btn"
                  disabled={logsPage >= logsTotalPages}
                  onClick={() => fetchLogs(logsPage + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
