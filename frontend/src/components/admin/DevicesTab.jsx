import React from 'react'
import { DeviceClientChart } from './AdminCharts.jsx'
import { DeviceIcon, formatDuration, exportCsv, exportJson } from './AdminUtils.jsx'

/**
 * Devices & Sync Panel (Visualization #8):
 * - Web vs Android client split, device types, OS & browser share
 * - Live connected sessions count
 * - Sync handoff success vs. failure rate (TRANSFER_PLAYBACK vs TRANSFER_FAILED)
 */
export default function DevicesTab({ analytics, timeframe }) {
  const handoff = analytics?.sync_handoff_stats?.handoff_stats || analytics?.sync_handoff_stats || analytics?.handoff_stats || {}
  const clientSplit = analytics?.client_breakdown || []
  const deviceStats = analytics?.device_stats || []
  const retentionUsers = analytics?.user_retention?.users || analytics?.retention_matrix?.users || []
  const totalWebPlays = retentionUsers.reduce((s, u) => s + (u.web_plays || 0), 0)
  const totalAndroidPlays = retentionUsers.reduce((s, u) => s + (u.android_plays || 0), 0)

  const chartData = clientSplit.length > 0
    ? clientSplit
    : (totalWebPlays + totalAndroidPlays > 0)
      ? [{ name: 'Client Plays', web: totalWebPlays, android: totalAndroidPlays }]
      : deviceStats.map(d => ({
          name: d.device_type,
          web: d.device_type === 'mobile' ? 0 : (d.count || 0),
          android: d.device_type === 'mobile' ? (d.count || 0) : 0,
        }))

  const successCount = handoff.success ?? handoff.success_count ?? handoff.handoff_success ?? 0
  const failureCount = handoff.failed ?? handoff.failure_count ?? handoff.handoff_failed ?? 0
  const totalHandoffs = successCount + failureCount
  const successRate = handoff.success_rate ?? handoff.success_rate_pct ?? handoff.handoff_rate_pct ?? (totalHandoffs > 0 ? (successCount / totalHandoffs) * 100 : null)

  return (
    <div className="admin-panel" data-testid="devices-sync-section" style={{ marginTop: 18 }}>
      <div className="admin-panel-header">
        <div>
          <div className="admin-panel-title">
            <DeviceIcon />
            <span>Devices, OS &amp; Sync Handoff Telemetry</span>
          </div>
          <div className="admin-panel-subtitle">
            Web vs Android distribution, OS/browser share, and TRANSFER_PLAYBACK reliability
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="admin-nav-btn small"
            onClick={() => exportCsv(`devices-sync-${timeframe}.csv`, chartData)}
            data-testid="devices-export-csv"
          >
            Export CSV
          </button>
          <button
            type="button"
            className="admin-nav-btn small"
            onClick={() => exportJson(`devices-sync-${timeframe}.json`, { client_breakdown: chartData, handoff_stats: handoff, device_stats: deviceStats })}
            data-testid="devices-export-json"
          >
            Export JSON
          </button>
        </div>
      </div>

      <div className="kpi-grid" style={{ marginBottom: 16 }}>
        <div className="kpi-card" data-testid="handoff-success-rate">
          <div className="kpi-label">Sync Handoff Success Rate</div>
          <div className="kpi-value">
            {successRate !== null ? `${Number(successRate).toFixed(1)}%` : '—'}
          </div>
          <div className="kpi-subtext">
            {successCount} succeeded · {failureCount} failed
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Live Streaming Devices</div>
          <div className="kpi-value">{handoff.active_devices ?? analytics?.sync_handoff_stats?.active_devices ?? analytics?.live_sessions?.length ?? 0}</div>
          <div className="kpi-subtext">Currently active playback nodes</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Top OS</div>
          <div className="kpi-value" style={{ fontSize: '1.2rem' }}>{analytics?.os_stats?.[0]?.os || '—'}</div>
          <div className="kpi-subtext">
            {analytics?.os_stats?.[0] ? `${analytics.os_stats[0].percentage}% · ${formatDuration(analytics.os_stats[0].total_seconds)}` : 'No OS data'}
          </div>
        </div>
      </div>

      <DeviceClientChart data={chartData} />
    </div>
  )
}
