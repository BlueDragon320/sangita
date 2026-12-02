import React from 'react'
import { MultiSeriesListeningChart, BandwidthAreaChart } from './AdminCharts.jsx'
import {
  UsersIcon,
  PlusIcon,
  BackIcon,
  EditIcon,
  ClockIcon,
  ActivityIcon,
  DeviceIcon,
  AlertCircleIcon,
  RefreshIcon,
  strHue,
  formatDuration,
  formatTimestamp,
  formatBytes,
  exportCsv,
  exportJson,
} from './AdminUtils.jsx'

export function UserDetailProfile({
  selectedUser,
  userDetailStats,
  onBack,
  getUserLiveStatus,
  openEditUserModal,
  detailTimeframe,
  setDetailTimeframe,
  effectiveTz,
}) {
  return (
    <div className="user-detail-subview">
      <button className="admin-nav-btn" onClick={onBack} style={{ marginBottom: 20 }} data-testid="user-detail-back-btn">
        <BackIcon />
        <span>Back to User List</span>
      </button>

      {userDetailStats && (
        <>
          <div className="admin-panel user-profile-header">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <div
                  className="user-big-avatar"
                  style={{
                    width: '64px',
                    height: '64px',
                    fontSize: '24px',
                    background: `linear-gradient(135deg, hsl(${strHue(userDetailStats?.username || '')}, 70%, 40%), hsl(${(strHue(userDetailStats?.username || '') + 60) % 360}, 70%, 25%))`
                  }}
                >
                  {(userDetailStats?.username || selectedUser || 'U').slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <h2 style={{ fontSize: '1.8rem', fontWeight: 800 }}>{userDetailStats?.username || selectedUser || 'User'}</h2>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                    <span className={`role-tag ${userDetailStats?.role || 'user'}`}>{userDetailStats?.role || 'user'}</span>
                    {getUserLiveStatus(userDetailStats?.username || selectedUser) && (
                      <div className="admin-live-pill">
                        <span className="live-dot-pulse" />
                        <span>Listening Now</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <button className="admin-nav-btn primary" onClick={() => openEditUserModal(userDetailStats)}>
                <EditIcon />
                <span>Edit Permissions</span>
              </button>
            </div>
          </div>

          {/* User KPIs */}
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Period Listening</span>
                <ClockIcon />
              </div>
              <div className="kpi-value">{formatDuration(userDetailStats.total_seconds)}</div>
              <div className="kpi-subtext">{userDetailStats.total_plays || 0} track plays logged</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Daily Average</span>
                <ActivityIcon />
              </div>
              <div className="kpi-value">{formatDuration(userDetailStats.avg_daily_seconds)}</div>
              <div className="kpi-subtext">Average daily listen time</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Last Active</span>
                <DeviceIcon />
              </div>
              <div className="kpi-value" style={{ fontSize: '1.2rem', height: '2rem', display: 'flex', alignItems: 'center' }}>
                {userDetailStats.last_seen ? formatTimestamp(userDetailStats.last_seen, effectiveTz) : 'Never'}
              </div>
              <div className="kpi-subtext">Most recent heartbeat</div>
            </div>
          </div>

          {/* User Timeline Breakdown Chart */}
          <div className="admin-panel">
            <div className="admin-panel-header">
              <div>
                <div className="admin-panel-title">User Listening Breakdown</div>
                <div className="admin-panel-subtitle">Listening volume across selected period</div>
              </div>
              <div className="timeframe-pill-group">
                {['24h', '7d', '30d', '90d', 'custom'].map(tf => (
                  <button
                    key={tf}
                    className={`timeframe-pill ${detailTimeframe === tf ? 'active' : ''}`}
                    onClick={() => setDetailTimeframe(tf)}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>
            <MultiSeriesListeningChart data={userDetailStats.graph_data || userDetailStats.timeline || []} metric="seconds" />
          </div>

          {/* Most played by user */}
          <div className="admin-grid-2col">
            <div className="admin-panel">
              <div className="admin-panel-header">
                <div className="admin-panel-title">User's Top Tracks</div>
              </div>
              {(!userDetailStats.most_played || userDetailStats.most_played.length === 0) ? (
                <p className="no-data-msg">No playback events for this user.</p>
              ) : (
                <div className="admin-table-container">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Track</th>
                        <th>Playlist</th>
                        <th>Duration</th>
                        <th>Plays</th>
                      </tr>
                    </thead>
                    <tbody>
                      {userDetailStats.most_played.map((t) => (
                        <tr key={t.track_id}>
                          <td>
                            <div style={{ fontWeight: 700, color: 'var(--text)' }}>{t.name}</div>
                            <div style={{ fontSize: '10px', color: 'var(--text-dim)' }}>{t.artist}</div>
                          </td>
                          <td>{t.playlist}</td>
                          <td><strong>{formatDuration(t.total_seconds)}</strong></td>
                          <td>{t.pings}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="admin-panel">
              <div className="admin-panel-header">
                <div className="admin-panel-title">Allowed Playlists</div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '16px 0' }}>
                {userDetailStats.rules?.allowed_playlists?.includes('*') ? (
                  <span className="role-tag admin" style={{ fontSize: '12px', padding: '6px 12px' }}>All Playlists (*)</span>
                ) : !userDetailStats.rules?.allowed_playlists || userDetailStats.rules.allowed_playlists.length === 0 ? (
                  <span className="role-tag user" style={{ fontSize: '12px', padding: '6px 12px' }}>No Playlists (Muted)</span>
                ) : (
                  userDetailStats.rules.allowed_playlists.map(pl => (
                    <span key={pl} className="role-tag user" style={{ fontSize: '11px', padding: '6px 10px' }}>{pl}</span>
                  ))
                )}
              </div>
              <button className="admin-nav-btn" onClick={() => openEditUserModal(userDetailStats)}>
                <EditIcon />
                <span>Modify Access Rules</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

export default function UsersTab({
  analytics,
  usersLoading,
  usersError,
  filteredUsers,
  userSearchQuery,
  setUserSearchQuery,
  roleFilter,
  setRoleFilter,
  statusFilter,
  setStatusFilter,
  sortBy,
  setSortBy,
  fetchUsers,
  openAddUserModal,
  openEditUserModal,
  handleDeleteUser,
  getUserLiveStatus,
  onSelectUser,
  timeframe,
}) {
  const retention = analytics?.user_retention || analytics?.retention_matrix || {}
  const userRetentionRows = retention.users || []
  const bandwidthHistory = analytics?.bandwidth_series || analytics?.bandwidth_history || []

  return (
    <div className="users-tab-view" data-testid="users-tab-content">
      <div className="admin-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <UsersIcon />
              <span>User Accounts Management</span>
            </div>
            <div className="admin-panel-subtitle">Manage login credentials and granular playlist access permissions</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="admin-nav-btn small"
              onClick={() => exportCsv(`users-retention-${timeframe}.csv`, userRetentionRows.length ? userRetentionRows : filteredUsers)}
              data-testid="users-export-csv"
            >
              CSV
            </button>
            <button
              type="button"
              className="admin-nav-btn small"
              onClick={() => exportJson(`users-retention-${timeframe}.json`, { users: filteredUsers, user_retention: retention, bandwidth_series: bandwidthHistory })}
              data-testid="users-export-json"
            >
              JSON
            </button>
            <button className="admin-nav-btn primary" onClick={openAddUserModal} data-testid="add-user-btn">
              <PlusIcon />
              <span>Add New User</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="admin-filter-toolbar">
          <input
            type="text"
            placeholder="Search user by name..."
            value={userSearchQuery}
            onChange={e => setUserSearchQuery(e.target.value)}
            className="admin-input-search"
            data-testid="user-search-input"
          />
          <select
            value={roleFilter}
            onChange={e => setRoleFilter(e.target.value)}
            className="admin-select-input"
          >
            <option value="all">All Roles</option>
            <option value="admin">Administrators</option>
            <option value="user">Regular Users</option>
          </select>
          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="admin-select-input"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active Now</option>
            <option value="offline">Offline</option>
          </select>
          <select
            value={sortBy}
            onChange={e => setSortBy(e.target.value)}
            className="admin-select-input"
          >
            <option value="username">Sort by Name</option>
            <option value="role">Sort by Role</option>
            <option value="status">Sort by Status</option>
          </select>
        </div>

        {usersLoading ? (
          <div className="admin-loading-state" data-testid="users-loading">
            <span className="admin-spinner" />
            <span>Loading user accounts...</span>
          </div>
        ) : usersError ? (
          <div className="admin-empty-state admin-error-state" data-testid="users-error" style={{ borderColor: 'var(--red)', margin: '20px 0' }}>
            <AlertCircleIcon size={28} />
            <h3 style={{ color: 'var(--red)' }}>Failed to Load Users</h3>
            <p>{usersError}</p>
            <button className="admin-nav-btn" onClick={fetchUsers} style={{ marginTop: 16 }}>
              <RefreshIcon />
              <span>Retry Loading Users</span>
            </button>
          </div>
        ) : filteredUsers.length === 0 ? (
          <p className="no-data-msg">No users match filters.</p>
        ) : (
          <div className="users-grid-layout">
            {filteredUsers.map(u => {
              const hue = strHue(u.username)
              const allowed = u.rules?.allowed_playlists || ['*']
              const hasAll = allowed.includes('*')
              const isLive = getUserLiveStatus(u.username)

              return (
                <div
                  key={u.username}
                  className="user-mgmt-card"
                  onClick={() => onSelectUser(u.username)}
                  data-testid={`user-card-${u.username}`}
                >
                  <div className="user-card-top">
                    <div
                      className="user-big-avatar"
                      style={{ background: `linear-gradient(135deg, hsl(${hue},65%,35%), hsl(${(hue + 60) % 360},65%,20%))` }}
                    >
                      {u.username.slice(0, 2).toUpperCase()}
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 800, fontSize: '14px' }}>{u.username}</span>
                        {isLive && <span className="live-dot-pulse" title="Listening now" />}
                      </div>
                      <span className={`role-tag ${u.role}`} style={{ marginTop: 4, display: 'inline-block' }}>{u.role}</span>
                    </div>
                  </div>

                  <div style={{ fontSize: '11px', color: 'var(--text-sub)' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-dim)' }}>Access: </span>
                    {hasAll ? (
                      <span className="role-tag admin">All Playlists (*)</span>
                    ) : allowed.length === 0 ? (
                      <span className="role-tag user">No Access</span>
                    ) : (
                      <span>{allowed.slice(0, 2).join(', ')}{allowed.length > 2 ? ` +${allowed.length - 2} more` : ''}</span>
                    )}
                  </div>

                  <div className="user-card-actions" onClick={e => e.stopPropagation()}>
                    <button
                      className="user-action-btn"
                      onClick={() => onSelectUser(u.username)}
                    >
                      Analytics Profile
                    </button>
                    <button
                      className="user-action-btn"
                      onClick={() => openEditUserModal(u)}
                    >
                      Edit
                    </button>
                    <button
                      className="user-action-btn delete"
                      onClick={() => handleDeleteUser(u.username)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Visualization #6: User Activity & Retention Matrix */}
      <div className="admin-panel" data-testid="retention-matrix-section" style={{ marginTop: 18 }}>
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">User Activity &amp; Retention Matrix</div>
            <div className="admin-panel-subtitle">
              DAU: {retention.dau ?? analytics?.kpis?.unique_listeners ?? 0} · WAU: {retention.wau ?? analytics?.kpis?.unique_listeners ?? 0} · MAU: {retention.mau ?? analytics?.kpis?.unique_listeners ?? 0}
            </div>
          </div>
        </div>
        {userRetentionRows.length === 0 ? (
          <p className="no-data-msg">Per-user retention streaks and discovery ratios populate as listening rollups accumulate.</p>
        ) : (
          <div className="admin-table-container">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Streak</th>
                  <th>Discovery Ratio</th>
                  <th>Web vs Android</th>
                  <th>Egress</th>
                </tr>
              </thead>
              <tbody>
                {userRetentionRows.map((r) => {
                  const discPct = r.discovery_ratio_pct ?? (r.discovery_ratio !== undefined ? Number(r.discovery_ratio) * 100 : undefined)
                  const totalCli = (r.web_plays || 0) + (r.android_plays || 0)
                  const webPct = r.web_pct ?? (totalCli > 0 ? Math.round(((r.web_plays || 0) / totalCli) * 100) : 100)
                  const androidPct = r.android_pct ?? (totalCli > 0 ? Math.round(((r.android_plays || 0) / totalCli) * 100) : 0)
                  return (
                    <tr key={r.username}>
                      <td style={{ fontWeight: 700 }}>{r.username}</td>
                      <td>{r.streak_days ?? 0}d</td>
                      <td>{discPct !== undefined ? `${Number(discPct).toFixed(0)}%` : '—'}</td>
                      <td>{Math.round(webPct)}% / {Math.round(androidPct)}%</td>
                      <td>{formatBytes(r.bytes_consumed || 0)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Visualization #7: Bandwidth Consumption Stacked Area */}
      <div className="admin-panel" data-testid="bandwidth-consumption-section" style={{ marginTop: 18 }}>
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">Bandwidth Consumption &amp; Stream Requests</div>
            <div className="admin-panel-subtitle">Daily bytes consumed and stream requests per user</div>
          </div>
        </div>
        <BandwidthAreaChart data={bandwidthHistory} />
      </div>
    </div>
  )
}
