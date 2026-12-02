import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import React from 'react'
import AdminDashboard from '../components/AdminDashboard.jsx'

describe('AdminDashboard v2 Analytics, Charts & System Ops', () => {
  const MockThemeIcon = ({ theme }) => <span data-testid="theme-icon">{theme}</span>

  const v2Analytics = {
    timeframe: '7d',
    kpis: {
      total_seconds: 36000,
      total_hours: 10.0,
      total_plays: 120,
      unique_listeners: 4,
      active_devices: 6,
      avg_daily_seconds: 5142,
      avg_session_seconds: 300,
      avg_completion_pct: 84.5,
      total_bandwidth_bytes: 524288000,
      peak_hour: { hour: 20, label: '8:00 PM – 9:00 PM', seconds: 7200, percentage: 20.0 },
      deltas: { total_seconds_pct: 14.2, total_plays_pct: 8.5, unique_listeners_pct: 25.0 },
    },
    timeline: [
      { key: '2026-08-28', label: 'Fri', full_label: 'Friday', seconds: 7200, minutes: 120, hours: 2, plays: 24, active_users: 4 },
      { key: '2026-08-29', label: 'Sat', full_label: 'Saturday', seconds: 3600, minutes: 60, hours: 1, plays: 12, active_users: 2 },
    ],
    hourly_distribution: Array.from({ length: 24 }, (_, i) => ({
      hour: i,
      label: `${i}h`,
      full_label: `${i}:00`,
      seconds: i === 20 ? 7200 : 600,
      plays: i === 20 ? 24 : 2,
    })),
    weekday_distribution: [
      { dow: 1, label: 'Mon', seconds: 3600, plays: 12, percentage: 50 },
      { dow: 2, label: 'Tue', seconds: 3600, plays: 12, percentage: 50 },
    ],
    completion_analytics: {
      avg_completion_pct: 84.5,
      skip_rate_pct: 11.2,
      distribution: [
        { bucket: '0-25%', completed: 2, skipped: 10 },
        { bucket: '75-100%', completed: 90, skipped: 0 },
      ],
      highest_completion: [{ track_id: 't1', name: 'Kesariya', completion_pct: 98 }],
      most_skipped: [{ track_id: 't2', name: 'Intro Skit', skip_count: 9 }],
    },
    playback_sources: [
      { source: 'search', count: 40, percentage: 33.3, total_seconds: 12000 },
      { source: 'playlist', count: 80, percentage: 66.7, total_seconds: 24000 },
    ],
    retention_matrix: {
      dau: 3,
      wau: 4,
      mau: 6,
      users: [{ username: 'alice', streak_days: 5, discovery_ratio_pct: 42, web_pct: 70, android_pct: 30, bytes_consumed: 104857600 }],
    },
    bandwidth_history: [
      { date: '2026-08-28', bytes_consumed: 209715200, stream_requests: 55 },
      { date: '2026-08-29', bytes_consumed: 314572800, stream_requests: 65 },
    ],
    client_breakdown: [
      { name: 'Desktop', web: 80, android: 0 },
      { name: 'Mobile', web: 10, android: 30 },
    ],
    handoff_stats: { success_count: 19, failure_count: 1, success_rate_pct: 95.0 },
    library_health: {
      storage_by_folder: [{ folder: 'Arijit Singh', bytes: 268435456 }],
      metadata_audit: { lrc_coverage_pct: 78.4, tracks_with_lrc: 98, missing_tags_count: 4 },
      dead_library: [{ path: 'Rare/B-Side.mp3', title: 'B-Side', artist: 'Rare', file_size: 4194304 }],
      duplicate_candidates: [{ key: 'kesariya', title: 'Kesariya', count: 2, paths: ['A/Kesariya.mp3', 'B/Kesariya.mp3'] }],
    },
    search_analytics: {
      ctr_pct: 64.0,
      top_queries: [{ query: 'kesariya', count: 25, clicks: 18, ctr_pct: 72.0 }],
      zero_result_queries: [{ query: 'unreleased track', count: 4, last_seen: '2026-08-29' }],
    },
    top_tracks: [{ track_id: 't1', name: 'Kesariya', artist: 'Arijit', playlist: 'Hits', total_seconds: 7200, play_count: 24, unique_listeners: 3 }],
    top_artists: [],
    top_playlists: [],
    device_stats: [{ device_type: 'desktop', total_seconds: 24000, count: 80, percentage: 66.7 }],
    os_stats: [{ os: 'Linux', total_seconds: 24000, count: 80, percentage: 66.7 }],
    browser_stats: [{ browser: 'Chrome', total_seconds: 36000, count: 120, percentage: 100 }],
    format_stats: [{ format: 'MP3', count: 90, percentage: 90, avg_bitrate_kbps: 320 }],
    live_sessions: [],
    system_metrics: { total_tracks: 100, total_playlists: 5, total_library_hours: 6.5, recorded_events: 120, db_size_bytes: 102400, music_size_bytes: 524288000 },
  }

  const mockSystemPayload = {
    cpu: { percent: 22.4, cores: 4, budget_cores: 4 },
    memory: { used_gb: 1.85, total_gb: 6.0, budget_gb: 6.0, percent: 30.8, budget_pct: 30.8 },
    disk: { music: { free_pct: 62.5 }, data: { free_pct: 70.0 } },
    database: { db_size_bytes: 102400, wal_size_bytes: 4096, total_bytes: 106496 },
    redis: { status: 'ok', connected: true, latency_ms: 2 },
    sync_server: { status: 'ok', active_devices: 3 },
    lyrics_worker: { state: 'idle' },
  }

  const mockSystemLogs = {
    logs: [{ id: 1, timestamp: '2026-08-29 12:00:00', level: 'ERROR', message: 'Sanitized sample error [REDACTED]' }],
    total: 1,
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    global.fetch = vi.fn().mockImplementation((url, opts = {}) => {
      if (url.includes('/api/admin/analytics')) return Promise.resolve({ ok: true, json: async () => v2Analytics })
      if (url.includes('/api/admin/users')) return Promise.resolve({ ok: true, json: async () => [{ username: 'alice', role: 'user', rules: { allowed_playlists: ['*'] } }] })
      if (url.includes('/api/admin/logs')) return Promise.resolve({ ok: true, json: async () => ({ events: [], total: 0, page: 1, total_pages: 1 }) })
      if (url.includes('/api/admin/library/playlists')) return Promise.resolve({ ok: true, json: async () => [] })
      if (url.includes('/api/admin/maintenance/optimize') && opts.method === 'POST') return Promise.resolve({ ok: true, json: async () => ({ status: 'ok', integrity: 'ok', backup_path: '/app/data/backups/test.db', message: 'PRAGMA optimize succeeded' }) })
      if (url.includes('/api/admin/library/rescan/status')) return Promise.resolve({ ok: true, json: async () => ({ running: false, scanned: 100, total: 100, updated: 0 }) })
      if (url.includes('/api/admin/library/rescan') && opts.method === 'POST') return Promise.resolve({ ok: true, status: 202, json: async () => ({ status: 'started', rescan: { running: false, scanned: 100, total: 100 } }) })
      if (url.includes('/api/admin/system/logs')) return Promise.resolve({ ok: true, json: async () => mockSystemLogs })
      if (url.includes('/api/admin/system')) return Promise.resolve({ ok: true, json: async () => mockSystemPayload })
      return Promise.resolve({ ok: true, json: async () => ({}) })
    })
  })

  it('renders all 12 v2 Admin visualizations and maintenance controls across tabs', async () => {
    render(
      <AdminDashboard
        token="admin-tok"
        playlists={{ Hits: ['A/Kesariya.mp3'] }}
        onLogout={vi.fn()}
        theme="dark"
        onCycleTheme={vi.fn()}
        ThemeIcon={MockThemeIcon}
        onBackToPlayer={vi.fn()}
      />
    )

    // Overview Tab: KPI deltas (#1), Multi-Series Trend (#2), Heatmap (#3), Completion vs Skip (#4), Source Funnel (#5)
    await waitFor(() => {
      expect(screen.getAllByTestId('kpi-delta-badge').length).toBeGreaterThanOrEqual(2)
      expect(screen.getByTestId('recharts-listening-trend')).toBeInTheDocument()
      expect(screen.getByTestId('activity-heatmap')).toBeInTheDocument()
      expect(screen.getByTestId('completion-skip-chart')).toBeInTheDocument()
      expect(screen.getByTestId('source-funnel-chart')).toBeInTheDocument()
    })

    // Music Tab: Library Health (#9, #10) & Search Analytics (#11)
    fireEvent.click(screen.getByTestId('admin-tab-music'))
    await waitFor(() => {
      expect(screen.getByTestId('library-health-section')).toBeInTheDocument()
      expect(screen.getByTestId('lh-lrc-coverage')).toHaveTextContent('78.4%')
      expect(screen.getByTestId('codec-storage-chart')).toBeInTheDocument()
      expect(screen.getByTestId('search-analytics-section')).toBeInTheDocument()
      expect(screen.getByTestId('zero-result-queries-table')).toHaveTextContent('unreleased track')
    })

    // Activity Tab: Devices & Sync Handoff (#8)
    fireEvent.click(screen.getByTestId('admin-tab-live'))
    await waitFor(() => {
      expect(screen.getByTestId('devices-sync-section')).toBeInTheDocument()
      expect(screen.getByTestId('handoff-success-rate')).toHaveTextContent('95.0%')
      expect(screen.getByTestId('device-client-chart')).toBeInTheDocument()
    })

    // Users Tab: Retention Matrix (#6) & Bandwidth Stacked Area (#7)
    fireEvent.click(screen.getByTestId('admin-tab-users'))
    await waitFor(() => {
      expect(screen.getByTestId('retention-matrix-section')).toBeInTheDocument()
      expect(screen.getByTestId('bandwidth-consumption-section')).toBeInTheDocument()
      expect(screen.getByTestId('bandwidth-area-chart')).toBeInTheDocument()
    })

    // System Tab: Host Resource Gauges (#12), Sparklines, Rescan / Optimize / Backup, Error Logs
    fireEvent.click(screen.getByTestId('admin-tab-system'))
    await waitFor(() => {
      expect(screen.getByTestId('system-host-gauges')).toHaveTextContent('22.4%')
      expect(screen.getByTestId('host-resource-sparklines')).toBeInTheDocument()
      expect(screen.getByTestId('system-error-logs')).toHaveTextContent('Sanitized sample error [REDACTED]')
    })

    fireEvent.click(screen.getByTestId('btn-pragma-optimize'))
    await waitFor(() => {
      expect(screen.getByTestId('system-op-status')).toHaveTextContent('PRAGMA optimize succeeded')
    })
  })
})
