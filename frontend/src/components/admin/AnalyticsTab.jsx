import React from 'react'
import {
  ActivityHeatmap,
  CompletionSkipChart,
  SourceFunnelChart,
} from './AdminCharts.jsx'
import {
  FlameIcon,
  ActivityIcon,
  MusicIcon,
  formatDuration,
  exportCsv,
  exportJson,
} from './AdminUtils.jsx'

/**
 * Listening Analytics Panel (Visualizations #3, #4, #5):
 * - 7x24 Weekday x Hour Activity Heatmap (timezone-aware)
 * - Completion vs. Skip Rate distribution + Highest Completion & Most Skipped tracks
 * - Playback Source Funnel (search, playlist, artist, home, sync_handoff)
 */
export default function AnalyticsTab({ analytics, timeframe, effectiveTz }) {
  const completion = analytics?.completion_analytics || analytics?.completion || {}
  const distribution = completion.buckets || completion.distribution || []
  const highestCompletion = completion.highest_completion_tracks || completion.highest_completion || []
  const mostSkipped = completion.most_skipped_tracks || completion.most_skipped || []
  const rawSources = analytics?.source_funnel || analytics?.playback_sources || []
  const playbackSources = rawSources.map(s => ({
    ...s,
    source: s.source_context || s.source || 'direct',
  }))

  const handleExportAnalyticsCsv = () => {
    exportCsv(`listening-analytics-${timeframe}.csv`, playbackSources.length ? playbackSources : (analytics?.hourly_distribution || []))
  }

  const handleExportAnalyticsJson = () => {
    exportJson(`listening-analytics-${timeframe}.json`, {
      timeframe,
      timezone: effectiveTz,
      activity_heatmap: analytics?.activity_heatmap || null,
      completion_analytics: completion,
      source_funnel: playbackSources,
    })
  }

  return (
    <div className="listening-analytics-panel" data-testid="listening-analytics-section" style={{ marginTop: 18 }}>
      {/* 7x24 Activity Heatmap */}
      <div className="admin-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <FlameIcon />
              <span>7×24 Listening Activity Heatmap</span>
            </div>
            <div className="admin-panel-subtitle">
              Weekday × Hour listening density ({effectiveTz})
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="admin-nav-btn small" onClick={handleExportAnalyticsCsv} data-testid="listening-analytics-export-csv">
              Export CSV
            </button>
            <button type="button" className="admin-nav-btn small" onClick={handleExportAnalyticsJson} data-testid="listening-analytics-export-json">
              Export JSON
            </button>
          </div>
        </div>
        <ActivityHeatmap
          heatmapData={analytics?.activity_heatmap}
          hourlyFallback={analytics?.hourly_distribution || []}
          weekdayFallback={analytics?.weekday_distribution || []}
        />
      </div>

      {/* Completion vs. Skip Rate & Playback Source Funnel */}
      <div className="admin-grid-2col">
        <div className="admin-panel">
          <div className="admin-panel-header">
            <div>
              <div className="admin-panel-title">
                <ActivityIcon />
                <span>Completion vs. Skip Rate</span>
              </div>
              <div className="admin-panel-subtitle">
                Avg completion {completion.avg_completion_pct !== undefined ? `${Number(completion.avg_completion_pct).toFixed(1)}%` : '—'} · Skip rate {completion.skip_rate_pct !== undefined ? `${Number(completion.skip_rate_pct).toFixed(1)}%` : '—'}
              </div>
            </div>
          </div>

          <CompletionSkipChart distribution={distribution} />

          {(highestCompletion.length > 0 || mostSkipped.length > 0) && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginTop: 14 }}>
              <div>
                <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--emerald)', marginBottom: 6 }}>Highest Completion</div>
                {highestCompletion.slice(0, 5).map((t, i) => (
                  <div key={t.track_id || i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', padding: '3px 0' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title || t.name || t.track_id}</span>
                    <strong>{Math.round(t.avg_completion_pct ?? t.completion_pct ?? 100)}%</strong>
                  </div>
                ))}
              </div>
              <div>
                <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--red, #EF4444)', marginBottom: 6 }}>Most Skipped</div>
                {mostSkipped.slice(0, 5).map((t, i) => (
                  <div key={t.track_id || i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', padding: '3px 0' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title || t.name || t.track_id}</span>
                    <strong>{t.skips ?? t.skip_count ?? 0} skips</strong>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="admin-panel">
          <div className="admin-panel-header">
            <div>
              <div className="admin-panel-title">
                <MusicIcon />
                <span>Playback Source Funnel</span>
              </div>
              <div className="admin-panel-subtitle">
                Origin share across search, playlist, artist, home &amp; sync handoff
              </div>
            </div>
          </div>
          <SourceFunnelChart sources={playbackSources} />
          {playbackSources.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
              {playbackSources.map((s) => (
                <span key={s.source} className="role-tag user" style={{ fontSize: '11px' }}>
                  {s.source}: {s.count} ({s.percentage ?? 0}%{s.total_seconds !== undefined ? ` · ${formatDuration(s.total_seconds)}` : ''})
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
