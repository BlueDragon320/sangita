import React from 'react'
import { MultiSeriesListeningChart } from './AdminCharts.jsx'
import AnalyticsTab from './AnalyticsTab.jsx'
import {
  ClockIcon,
  ActivityIcon,
  FlameIcon,
  UsersIcon,
  DeviceIcon,
  AlertCircleIcon,
  EmptyChartIcon,
  RefreshIcon,
  formatDuration,
  formatNumber,
  formatBytes,
  formatDeltaBadge,
  exportCsv,
  exportJson,
} from './AdminUtils.jsx'

function DeltaBadge({ delta }) {
  const formatted = formatDeltaBadge(delta)
  if (!formatted) return null
  const isPositive = Number(delta) >= 0
  return (
    <span
      data-testid="kpi-delta-badge"
      style={{
        fontSize: '10px',
        fontWeight: 700,
        marginLeft: 6,
        padding: '1px 6px',
        borderRadius: 999,
        background: isPositive ? 'rgba(16, 185, 129, 0.16)' : 'rgba(239, 68, 68, 0.16)',
        color: isPositive ? 'var(--emerald, #10B981)' : 'var(--red, #EF4444)',
      }}
    >
      {isPositive ? '▲' : '▼'} {formatted}
    </span>
  )
}

function DiurnalHeatmapChart({ data }) {
  if (!data || data.length === 0) return null
  const maxVal = Math.max(...data.map(d => d.seconds), 1)
  return (
    <div className="diurnal-heatmap-wrapper">
      <div className="diurnal-bars-row">
        {data.map((dp) => {
          const ratio = maxVal > 0 ? dp.seconds / maxVal : 0
          const heightPct = Math.max(6, Math.round(ratio * 100))
          const isPeak = ratio >= 0.85 && dp.seconds > 0
          return (
            <div key={dp.hour} className="diurnal-col" title={`${dp.full_label}: ${formatDuration(dp.seconds)} (${dp.plays} plays)`}>
              <div className="diurnal-bar-track">
                <div
                  className={`diurnal-bar-fill ${isPeak ? 'peak' : ''}`}
                  style={{
                    height: `${heightPct}%`,
                    backgroundColor: isPeak ? 'var(--emerald-hi)' : ratio > 0.4 ? 'var(--emerald)' : 'var(--emerald-dim)'
                  }}
                />
              </div>
              <span className="diurnal-label">{dp.hour % 3 === 0 ? dp.label : ''}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function WeekdayChart({ data }) {
  if (!data || data.length === 0) return null
  const maxVal = Math.max(...data.map(d => d.seconds), 1)
  return (
    <div className="weekday-chart-list">
      {data.map((d) => {
        const ratio = maxVal > 0 ? (d.seconds / maxVal) : 0
        const widthPct = Math.max(4, Math.round(ratio * 100))
        return (
          <div key={d.label} className="weekday-row">
            <span className="weekday-name">{d.label}</span>
            <div className="weekday-bar-bg">
              <div className="weekday-bar-fill" style={{ width: `${widthPct}%` }} />
            </div>
            <span className="weekday-duration">{formatDuration(d.seconds)}</span>
            <span className="weekday-pct">{d.percentage}%</span>
          </div>
        )
      })}
    </div>
  )
}

export default function OverviewTab({
  analytics,
  analyticsLoading,
  analyticsError,
  analyticsMetric,
  setAnalyticsMetric,
  fetchAnalytics,
  timeframe,
  effectiveTz,
}) {
  const deltas = analytics?.kpis?.deltas || {}

  return (
    <div className="analytics-tab-view" data-testid="analytics-tab-content">
      {analyticsLoading ? (
        <div className="admin-loading-state" data-testid="analytics-loading">
          <span className="admin-spinner" />
          <span>Loading analytics metrics...</span>
        </div>
      ) : analyticsError ? (
        <div className="admin-empty-state admin-error-state" data-testid="analytics-error" style={{ borderColor: 'var(--red)' }}>
          <AlertCircleIcon size={28} />
          <h3 style={{ color: 'var(--red)' }}>Failed to Load Analytics</h3>
          <p>{analyticsError}</p>
          <button
            className="admin-nav-btn admin-retry-analytics-btn"
            onClick={fetchAnalytics}
            style={{ marginTop: 16 }}
          >
            <RefreshIcon />
            <span>Retry Analytics</span>
          </button>
        </div>
      ) : (!analytics?.timeline || analytics.timeline.length === 0) ? (
        <div className="admin-empty-state" data-testid="analytics-empty">
          <EmptyChartIcon size={32} />
          <h3>No listening activity recorded in this period.</h3>
          <p>Try switching to a broader timeframe like "30 Days" or "All Time".</p>
        </div>
      ) : (
        <>
          {/* Executive KPI Cards with Period-over-Period Deltas */}
          <div className="kpi-grid">
            <div className="kpi-card" data-testid="kpi-total-time">
              <div className="kpi-header">
                <span className="kpi-label">Total Listening</span>
                <ClockIcon />
              </div>
              <div className="kpi-value">
                {formatDuration(analytics?.kpis?.total_seconds)}
                <DeltaBadge delta={deltas.total_seconds_pct ?? deltas.total_seconds} />
              </div>
              <div className="kpi-subtext">{analytics?.kpis?.total_hours || 0} hours audio streamed</div>
            </div>

            <div className="kpi-card" data-testid="kpi-total-plays">
              <div className="kpi-header">
                <span className="kpi-label">Stream Plays</span>
                <ActivityIcon />
              </div>
              <div className="kpi-value">
                {formatNumber(analytics?.kpis?.total_plays)}
                <DeltaBadge delta={deltas.total_plays_pct ?? deltas.total_plays} />
              </div>
              <div className="kpi-subtext">Individual track streams</div>
            </div>

            <div className="kpi-card" data-testid="kpi-peak-hour">
              <div className="kpi-header">
                <span className="kpi-label">Peak Listening Hour</span>
                <FlameIcon />
              </div>
              <div className="kpi-value" style={{ fontSize: '1.25rem', height: '2rem', display: 'flex', alignItems: 'center' }}>
                {analytics?.kpis?.peak_hour?.label || 'N/A'}
              </div>
              <div className="kpi-subtext">{formatDuration(analytics?.kpis?.peak_hour?.seconds)} ({analytics?.kpis?.peak_hour?.percentage}%)</div>
            </div>

            <div className="kpi-card" data-testid="kpi-daily-avg">
              <div className="kpi-header">
                <span className="kpi-label">Daily Avg / User</span>
                <UsersIcon />
              </div>
              <div className="kpi-value">{formatDuration(analytics?.kpis?.avg_daily_seconds)}</div>
              <div className="kpi-subtext">Daily active user engagement</div>
            </div>

            <div className="kpi-card" data-testid="kpi-session-length">
              <div className="kpi-header">
                <span className="kpi-label">Avg Session Length</span>
                <ClockIcon />
              </div>
              <div className="kpi-value">{formatDuration(analytics?.kpis?.avg_session_seconds)}</div>
              <div className="kpi-subtext">
                {analytics?.kpis?.avg_completion_pct !== undefined
                  ? `Avg completion ${Number(analytics.kpis.avg_completion_pct).toFixed(1)}%`
                  : 'Continuous playback session'}
              </div>
            </div>

            <div className="kpi-card" data-testid="kpi-active-listeners">
              <div className="kpi-header">
                <span className="kpi-label">Active Listeners</span>
                <UsersIcon />
              </div>
              <div className="kpi-value">
                {analytics?.kpis?.unique_listeners || 0}
                <DeltaBadge delta={deltas.unique_listeners_pct ?? deltas.unique_listeners} />
              </div>
              <div className="kpi-subtext">
                {analytics?.kpis?.active_devices || 0} connected devices
                {analytics?.kpis?.total_bandwidth_bytes ? ` · ${formatBytes(analytics.kpis.total_bandwidth_bytes)}` : ''}
              </div>
            </div>
          </div>

          {/* Multi-Series Listening Trend (Recharts Area + Line) */}
          <div className="admin-panel">
            <div className="admin-panel-header">
              <div>
                <div className="admin-panel-title">
                  <ActivityIcon />
                  <span>Listening Volume &amp; Stream Trends</span>
                </div>
                <div className="admin-panel-subtitle">Interactive aggregate metrics over selected timeframe</div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="timeframe-pill-group">
                  <button
                    className={`timeframe-pill ${analyticsMetric === 'seconds' ? 'active' : ''}`}
                    onClick={() => setAnalyticsMetric('seconds')}
                    data-testid="metric-btn-seconds"
                  >
                    Listening Time
                  </button>
                  <button
                    className={`timeframe-pill ${analyticsMetric === 'plays' ? 'active' : ''}`}
                    onClick={() => setAnalyticsMetric('plays')}
                    data-testid="metric-btn-plays"
                  >
                    Stream Plays
                  </button>
                  <button
                    className={`timeframe-pill ${analyticsMetric === 'users' ? 'active' : ''}`}
                    onClick={() => setAnalyticsMetric('users')}
                    data-testid="metric-btn-users"
                  >
                    Active Users
                  </button>
                </div>
                <button
                  type="button"
                  className="admin-nav-btn small"
                  onClick={() => exportCsv(`overview-timeline-${timeframe}.csv`, analytics?.timeline || [])}
                  data-testid="overview-export-csv"
                >
                  CSV
                </button>
                <button
                  type="button"
                  className="admin-nav-btn small"
                  onClick={() => exportJson(`overview-analytics-${timeframe}.json`, analytics)}
                  data-testid="overview-export-json"
                >
                  JSON
                </button>
              </div>
            </div>

            <MultiSeriesListeningChart data={analytics?.timeline} metric={analyticsMetric} />
          </div>

          {/* Listening Analytics v2: 7x24 Heatmap, Completion vs Skip, Source Funnel */}
          <AnalyticsTab analytics={analytics} timeframe={timeframe} effectiveTz={effectiveTz} />

          {/* Peak Usage & Diurnal Heatmap Section */}
          <details className="admin-disclosure">
            <summary className="admin-disclosure-summary" data-testid="disclosure-diurnal">
              <div className="admin-disclosure-title">
                <FlameIcon />
                <span>24-Hour Diurnal Peak &amp; Day-of-Week Usage Patterns</span>
              </div>
              <span className="admin-disclosure-badge">Hourly &amp; Daily Breakdown ▾</span>
            </summary>
            <div className="admin-disclosure-content">
              <div className="admin-grid-2col" style={{ marginBottom: 0 }}>
                <div className="admin-panel" style={{ marginBottom: 0 }}>
                  <div className="admin-panel-header">
                    <div>
                      <div className="admin-panel-title">
                        <FlameIcon />
                        <span>24-Hour Diurnal Peak Usage</span>
                      </div>
                      <div className="admin-panel-subtitle">Aggregate listening volume by hour of day (00:00 – 23:00)</div>
                    </div>
                  </div>
                  <DiurnalHeatmapChart data={analytics?.hourly_distribution} />
                  <div style={{ marginTop: 14, fontSize: '11px', color: 'var(--text-sub)' }}>
                    Peak listening traffic occurs around <strong>{analytics?.kpis?.peak_hour?.label}</strong>.
                  </div>
                </div>

                <div className="admin-panel" style={{ marginBottom: 0 }}>
                  <div className="admin-panel-header">
                    <div>
                      <div className="admin-panel-title">
                        <ClockIcon />
                        <span>Day-of-Week Listening</span>
                      </div>
                      <div className="admin-panel-subtitle">Traffic distribution across Monday – Sunday</div>
                    </div>
                  </div>
                  <WeekdayChart data={analytics?.weekday_distribution} />
                </div>
              </div>
            </div>
          </details>

          {/* Platform & Client Telemetry */}
          <details className="admin-disclosure">
            <summary className="admin-disclosure-summary" data-testid="disclosure-platforms">
              <div className="admin-disclosure-title">
                <DeviceIcon />
                <span>Platform, Client &amp; Device Breakdown</span>
              </div>
              <span className="admin-disclosure-badge">Devices, OS &amp; Browsers ▾</span>
            </summary>
            <div className="admin-disclosure-content">
              <div className="admin-panel" style={{ marginBottom: 0 }}>
                <div className="admin-panel-header">
                  <div>
                    <div className="admin-panel-title">
                      <DeviceIcon />
                      <span>Client &amp; Platform Telemetry</span>
                    </div>
                    <div className="admin-panel-subtitle">Device types, operating systems, and web browsers</div>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 24 }}>
                  <div>
                    <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-dim)', marginBottom: 10 }}>Device Types</div>
                    {(analytics?.device_stats || []).map(d => (
                      <div key={d.device_type} style={{ marginBottom: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', marginBottom: 2 }}>
                          <span style={{ textTransform: 'capitalize' }}>{d.device_type}</span>
                          <span>{d.percentage}% ({formatDuration(d.total_seconds)})</span>
                        </div>
                        <div style={{ height: 6, background: 'rgba(255,255,255,0.05)', borderRadius: 3, overflow: 'hidden' }}>
                          <div style={{ width: `${d.percentage}%`, height: '100%', background: 'var(--emerald)' }} />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div>
                    <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-dim)', marginBottom: 10 }}>Operating Systems</div>
                    {(analytics?.os_stats || []).map(o => (
                      <div key={o.os} style={{ marginBottom: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', marginBottom: 2 }}>
                          <span>{o.os}</span>
                          <span>{o.percentage}% ({formatDuration(o.total_seconds)})</span>
                        </div>
                        <div style={{ height: 6, background: 'rgba(255,255,255,0.05)', borderRadius: 3, overflow: 'hidden' }}>
                          <div style={{ width: `${o.percentage}%`, height: '100%', background: 'var(--emerald-hi)' }} />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div>
                    <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-dim)', marginBottom: 10 }}>Web Browsers</div>
                    {(analytics?.browser_stats || []).map(b => (
                      <div key={b.browser} style={{ marginBottom: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', marginBottom: 2 }}>
                          <span>{b.browser}</span>
                          <span>{b.percentage}% ({formatDuration(b.total_seconds)})</span>
                        </div>
                        <div style={{ height: 6, background: 'rgba(255,255,255,0.05)', borderRadius: 3, overflow: 'hidden' }}>
                          <div style={{ width: `${b.percentage}%`, height: '100%', background: 'var(--accent)' }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </details>
        </>
      )}
    </div>
  )
}
