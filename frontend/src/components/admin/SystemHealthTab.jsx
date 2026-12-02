import React, { useState, useEffect, useCallback, useRef } from 'react'
import { HostResourceSparklines } from './AdminCharts.jsx'
import {
  MusicIcon,
  ClockIcon,
  DeviceIcon,
  ActivityIcon,
  RefreshIcon,
  formatNumber,
  formatBytes,
  exportJson,
} from './AdminUtils.jsx'

/**
 * System & Ops Tab (Visualization #12 + Section 2.3 Controls):
 * - Live Host CPU %, RAM (GB / 6 GB budget), Disk Free %, SQLite DB/WAL size, Redis ping, Lyrics worker status
 * - Library Rescan (with /api/admin/library/rescan/status polling) & PRAGMA optimize + Verified Backup (/api/admin/maintenance/optimize)
 * - Sanitized System Logs viewer (/api/admin/system/logs) + Audio Formats & Codecs Distribution
 */
export default function SystemHealthTab({
  token,
  analytics,
  lyricsStatus,
  onRefreshAnalytics,
}) {
  const [sysHealth, setSysHealth] = useState(null)
  const [history, setHistory] = useState([])
  const [errorLogs, setErrorLogs] = useState([])
  const [rescanState, setRescanState] = useState(null)
  const [opStatus, setOpStatus] = useState(null)
  const [busyOp, setBusyOp] = useState('')
  const rescanPollRef = useRef(null)

  const stopRescanPoll = useCallback(() => {
    if (rescanPollRef.current) {
      clearInterval(rescanPollRef.current)
      rescanPollRef.current = null
    }
  }, [])

  const fetchSystemLogs = useCallback(async () => {
    if (!token) return
    try {
      const res = await fetch('/api/admin/system/logs?limit=100', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const data = await res.json()
        if (Array.isArray(data?.logs)) {
          setErrorLogs(data.logs)
        } else if (Array.isArray(data?.error_logs)) {
          setErrorLogs(data.error_logs)
        }
      }
    } catch {
      // Optional in legacy mocks
    }
  }, [token])

  const startRescanPoll = useCallback(() => {
    stopRescanPoll()
    if (!token) return
    const pollOnce = async () => {
      try {
        const res = await fetch('/api/admin/library/rescan/status', {
          headers: { Authorization: `Bearer ${token}` }
        })
        if (!res.ok) return
        const st = await res.json()
        setRescanState(st)
        if (!st?.running) {
          stopRescanPoll()
          setBusyOp(prev => (prev === 'rescan' ? '' : prev))
          if (st?.error) {
            setOpStatus({ type: 'error', msg: `Rescan error: ${st.error}` })
          } else {
            setOpStatus({
              type: 'success',
              msg: `Library rescan complete: ${st?.scanned ?? 0}/${st?.total ?? st?.scanned ?? 0} tracks scanned (${st?.updated ?? 0} updated).`,
            })
            onRefreshAnalytics?.()
          }
        }
      } catch {
        // Retry on next tick
      }
    }
    rescanPollRef.current = setInterval(pollOnce, 1000)
  }, [token, stopRescanPoll, onRefreshAnalytics])

  const fetchSystemHealth = useCallback(async () => {
    if (!token) return
    try {
      const res = await fetch('/api/admin/system', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const data = await res.json()
        setSysHealth(data)

        const rawCpu = data?.cpu?.percent ?? data?.cpu_percent
        const memUsed = data?.memory?.used_gb ?? data?.ram_used_gb
        const memTotal = data?.memory?.total_gb ?? data?.ram_total_gb ?? data?.memory?.budget_gb ?? data?.ram_budget_gb
        const rawRamPct = data?.memory?.percent ?? data?.ram_percent ?? ((memUsed && memTotal) ? (memUsed / memTotal) * 100 : undefined)

        if (Array.isArray(data?.history)) {
          setHistory(data.history)
        } else if (rawCpu !== undefined || rawRamPct !== undefined) {
          const label = new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
          setHistory(prev => [
            ...prev.slice(-19),
            { time: label, cpu_pct: Number(rawCpu || 0), ram_pct: Number(rawRamPct || 0) }
          ])
        }

        if (Array.isArray(data?.error_logs)) {
          setErrorLogs(data.error_logs)
        }
        if (data?.rescan && typeof data.rescan === 'object') {
          setRescanState(data.rescan)
          if (data.rescan.running && !rescanPollRef.current) {
            setBusyOp('rescan')
            startRescanPoll()
          }
        }
      }
    } catch {
      // /api/admin/system optional in legacy backends/tests
    }
  }, [token, startRescanPoll])

  useEffect(() => {
    fetchSystemHealth()
    fetchSystemLogs()
    const timer = setInterval(fetchSystemHealth, 10000)
    return () => {
      clearInterval(timer)
      stopRescanPoll()
    }
  }, [fetchSystemHealth, fetchSystemLogs, stopRescanPoll])

  const handleRescan = async () => {
    setBusyOp('rescan')
    setOpStatus(null)
    try {
      const res = await fetch('/api/admin/library/rescan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ force: true }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 202 || res.status === 409 || res.ok) {
        const rs = data.rescan || { running: res.status === 202 || res.status === 409, scanned: 0, total: 0 }
        setRescanState(rs)
        setOpStatus({
          type: 'success',
          msg: data.message || (res.status === 409 ? 'Library rescan already running…' : 'Library rescan started…'),
        })
        if (rs.running) {
          startRescanPoll()
        } else {
          setBusyOp('')
          fetchSystemHealth()
          onRefreshAnalytics?.()
        }
      } else {
        setBusyOp('')
        setOpStatus({ type: 'error', msg: data.error || `Library Rescan failed (${res.status}).` })
      }
    } catch (err) {
      setBusyOp('')
      setOpStatus({ type: 'error', msg: err.message || 'Library Rescan failed.' })
    }
  }

  const handleOptimizeAndBackup = async () => {
    setBusyOp('optimize')
    setOpStatus(null)
    try {
      const res = await fetch('/api/admin/maintenance/optimize', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        const parts = []
        if (data.message) parts.push(data.message)
        else parts.push('PRAGMA optimize & backup completed')
        if (data.integrity) parts.push(`integrity: ${data.integrity}`)
        if (data.backup_path) parts.push(`backup: ${data.backup_path}`)
        setOpStatus({ type: 'success', msg: parts.join(' · ') })
        fetchSystemHealth()
        onRefreshAnalytics?.()
      } else {
        setOpStatus({ type: 'error', msg: data.error || `Maintenance optimize failed (${res.status}).` })
      }
    } catch (err) {
      setOpStatus({ type: 'error', msg: err.message || 'Maintenance optimize failed.' })
    } finally {
      setBusyOp('')
    }
  }

  const cpuPct = sysHealth?.cpu?.percent ?? sysHealth?.cpu_percent ?? lyricsStatus?.resources?.host_cpu_percent
  const cpuCores = sysHealth?.cpu?.cores ?? sysHealth?.cpu_cores ?? lyricsStatus?.resources?.cpu_count ?? 4
  const ramUsedGb = sysHealth?.memory?.used_gb ?? sysHealth?.ram_used_gb ?? (lyricsStatus?.resources?.host_ram_used_mb ? lyricsStatus.resources.host_ram_used_mb / 1024 : null)
  const ramTotalGb = sysHealth?.memory?.total_gb ?? sysHealth?.ram_total_gb
  const ramBudgetGb = sysHealth?.memory?.budget_gb ?? sysHealth?.ram_budget_gb ?? 6.0
  const musicDiskFreePct = sysHealth?.disk?.music?.free_pct ?? sysHealth?.disk_free_pct
  const dataDiskFreePct = sysHealth?.disk?.data?.free_pct
  const dbBytes = sysHealth?.database?.db_size_bytes ?? sysHealth?.db_size_bytes ?? analytics?.system_metrics?.db_size_bytes
  const walBytes = sysHealth?.database?.wal_size_bytes ?? sysHealth?.wal_size_bytes ?? 0
  const redisObj = sysHealth?.redis
  const redisOnline = redisObj ? (redisObj.status === 'ok' || Boolean(redisObj.connected)) : null
  const redisPing = redisOnline !== null
    ? (redisOnline ? `Connected${redisObj.latency_ms !== undefined ? ` (${redisObj.latency_ms}ms)` : ''}` : 'Offline')
    : 'N/A'
  const activeSyncDevices = sysHealth?.sync_server?.active_devices ?? sysHealth?.active_sync_devices ?? analytics?.kpis?.active_devices ?? 0
  const lyricsWorkerState = lyricsStatus?.job?.state || sysHealth?.lyrics_worker?.state || 'idle'
  const effectiveRescan = rescanState || sysHealth?.rescan

  return (
    <div className="system-tab-view" data-testid="system-tab-content">
      {/* Live Host Resource Gauges */}
      <div className="kpi-grid" data-testid="system-host-gauges">
        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">Host CPU Utilization</span>
            <ActivityIcon />
          </div>
          <div className="kpi-value">{cpuPct !== undefined && cpuPct !== null ? `${Number(cpuPct).toFixed(1)}%` : '—'}</div>
          <div className="kpi-subtext">{cpuCores} CPU cores</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">Host RAM vs {ramBudgetGb} GB Cap</span>
            <DeviceIcon />
          </div>
          <div className="kpi-value">{ramUsedGb !== null && ramUsedGb !== undefined ? `${Number(ramUsedGb).toFixed(2)} GB` : '—'}</div>
          <div className="kpi-subtext">
            {musicDiskFreePct !== undefined
              ? `Music disk free: ${Number(musicDiskFreePct).toFixed(1)}%${dataDiskFreePct !== undefined ? ` · Data: ${Number(dataDiskFreePct).toFixed(1)}%` : ''}`
              : `${ramTotalGb ? `${Number(ramTotalGb).toFixed(1)} GB total · ` : ''}Budget: ${ramBudgetGb} GB host`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">SQLite DB &amp; WAL</span>
            <ActivityIcon />
          </div>
          <div className="kpi-value">{formatBytes(dbBytes)}</div>
          <div className="kpi-subtext">WAL: {formatBytes(walBytes)} · Redis: {redisPing}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">Lyrics Worker &amp; Sync</span>
            <MusicIcon />
          </div>
          <div className="kpi-value" style={{ fontSize: '1.2rem' }}>{lyricsWorkerState}</div>
          <div className="kpi-subtext">
            {activeSyncDevices} active sync devices
          </div>
        </div>
      </div>

      {history.length > 0 && (
        <div className="admin-panel" style={{ marginBottom: 18 }}>
          <div className="admin-panel-header">
            <div className="admin-panel-title">Host CPU &amp; Memory Sparklines</div>
          </div>
          <HostResourceSparklines history={history} />
        </div>
      )}

      {/* Existing System Metrics KPIs */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">Total Tracks Indexed</span>
            <MusicIcon />
          </div>
          <div className="kpi-value">{formatNumber(analytics?.system_metrics?.total_tracks)}</div>
          <div className="kpi-subtext">{analytics?.system_metrics?.total_playlists || 0} playlists discovered</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">Library Audio Duration</span>
            <ClockIcon />
          </div>
          <div className="kpi-value">{analytics?.system_metrics?.total_library_hours || 0} hrs</div>
          <div className="kpi-subtext">Total catalog playtime</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">Storage Usage</span>
            <DeviceIcon />
          </div>
          <div className="kpi-value">{formatBytes(analytics?.system_metrics?.music_size_bytes)}</div>
          <div className="kpi-subtext">Music directory on disk</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span className="kpi-label">Telemetry Records</span>
            <ActivityIcon />
          </div>
          <div className="kpi-value">{formatNumber(analytics?.system_metrics?.recorded_events)}</div>
          <div className="kpi-subtext">{formatBytes(analytics?.system_metrics?.db_size_bytes)} SQLite size</div>
        </div>
      </div>

      {/* Maintenance & Ops Controls */}
      <div className="admin-panel" data-testid="system-maintenance-panel" style={{ marginBottom: 18 }}>
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">Maintenance &amp; Operations</div>
            <div className="admin-panel-subtitle">Trigger library rescan, SQLite optimization, and verified online backups</div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="admin-nav-btn primary"
              onClick={handleRescan}
              disabled={busyOp === 'rescan' || Boolean(effectiveRescan?.running)}
              data-testid="btn-rescan-library"
            >
              <RefreshIcon />
              <span>
                {effectiveRescan?.running
                  ? `Rescanning (${effectiveRescan.scanned ?? 0}/${effectiveRescan.total ?? 0})…`
                  : busyOp === 'rescan'
                    ? 'Starting Rescan…'
                    : 'Rescan Library'}
              </span>
            </button>
            <button
              type="button"
              className="admin-nav-btn"
              onClick={handleOptimizeAndBackup}
              disabled={busyOp === 'optimize'}
              data-testid="btn-pragma-optimize"
            >
              <span>{busyOp === 'optimize' ? 'Optimizing & Backing Up…' : 'PRAGMA optimize & Backup'}</span>
            </button>
            <button
              type="button"
              className="admin-nav-btn small"
              onClick={() => exportJson('system-health.json', { sysHealth, system_metrics: analytics?.system_metrics, format_stats: analytics?.format_stats })}
              data-testid="system-export-json"
            >
              <span>Export JSON</span>
            </button>
          </div>
        </div>

        {effectiveRescan?.running && (
          <div className="alert-banner success" role="status" data-testid="rescan-progress-status" style={{ marginBottom: 8 }}>
            Rescanning library: {effectiveRescan.scanned ?? 0} / {effectiveRescan.total ?? 0} tracks ({effectiveRescan.updated ?? 0} updated)
          </div>
        )}

        {opStatus && (
          <div className={`alert-banner ${opStatus.type}`} role="status" data-testid="system-op-status">
            {opStatus.msg}
          </div>
        )}
      </div>

      {/* Audio Formats Breakdown */}
      <div className="admin-panel" style={{ marginBottom: 18 }}>
        <div className="admin-panel-header">
          <div className="admin-panel-title">Audio Formats &amp; Codecs Distribution</div>
        </div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          {(analytics?.format_stats || []).map(fmt => (
            <div key={fmt.format} className="kpi-card" style={{ flex: 1, minWidth: 140 }}>
              <div style={{ fontSize: '12px', fontWeight: 800, color: 'var(--emerald)' }}>{fmt.format}</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 800 }}>{fmt.count} files</div>
              <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>{fmt.percentage}% of catalog</div>
            </div>
          ))}
        </div>
      </div>

      {/* Sanitized Error Logs Viewer */}
      <div className="admin-panel" data-testid="system-error-logs">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">Recent Server Error Logs (Sanitized)</div>
            <div className="admin-panel-subtitle">Tokens and credentials are automatically redacted</div>
          </div>
          <button type="button" className="admin-nav-btn small" onClick={() => { fetchSystemHealth(); fetchSystemLogs() }}>
            <RefreshIcon />
            <span>Refresh</span>
          </button>
        </div>
        {errorLogs.length === 0 ? (
          <p className="no-data-msg">No recent server error log entries.</p>
        ) : (
          <div className="admin-table-container">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Level</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {errorLogs.slice(0, 50).map((e, i) => {
                  const lvl = String(e.level || 'ERROR').toUpperCase()
                  const pillCls = (lvl === 'ERROR' || lvl === 'CRITICAL') ? 'failed' : lvl === 'WARNING' ? 'pending' : 'completed'
                  return (
                    <tr key={e.id || i}>
                      <td style={{ fontSize: '11px', whiteSpace: 'nowrap' }}>{e.timestamp || '—'}</td>
                      <td><span className={`status-pill ${pillCls}`}>{lvl}</span></td>
                      <td style={{ fontFamily: 'monospace', fontSize: '11.5px' }}>{e.message || e.msg || String(e)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
