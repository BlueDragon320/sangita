import React, { useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { CodecStorageChart } from './AdminCharts.jsx'
import {
  FolderIcon,
  MusicIcon,
  formatNumber,
  formatBytes,
  exportCsv,
  exportJson,
} from './AdminUtils.jsx'

/**
 * Library Health Tab (Visualizations #9 & #10):
 * - Codec, Bitrate & Storage per folder/artist (from track_cache)
 * - Metadata & .lrc Lyrics Coverage Audit
 * - Unplayed "Dead Library" tracks (virtualized for large catalogs)
 * - Duplicate filename/title candidates
 */
export default function LibraryHealthTab({ analytics }) {
  const health = analytics?.library_health || {}
  const formatStats = analytics?.format_stats || []
  const storageByFolder = health.storage_by_folder || []
  const audit = health.metadata_audit || {}
  const lrcCoveragePct = health.lyrics_coverage_pct ?? audit.lrc_coverage_pct
  const tracksWithLrc = health.tracks_with_lyrics ?? audit.tracks_with_lrc ?? 0
  const missingTagsCount = health.missing_metadata_count ?? audit.missing_tags_count ?? 0
  const deadLibrary = health.unplayed_tracks || health.dead_library || []
  const duplicates = health.duplicate_candidates || []

  const deadScrollRef = useRef(null)
  const shouldVirtualizeDead = deadLibrary.length >= 50
  const deadVirtualizer = useVirtualizer({
    count: shouldVirtualizeDead ? deadLibrary.length : 0,
    getScrollElement: () => deadScrollRef.current,
    estimateSize: () => 40,
    overscan: 6,
    initialRect: { width: 700, height: 320 },
  })

  return (
    <div data-testid="library-health-section" style={{ marginTop: 18 }}>
      <div className="admin-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <FolderIcon />
              <span>Library Health: Codecs, Bitrate &amp; Storage Audit</span>
            </div>
            <div className="admin-panel-subtitle">
              Catalog codec split, storage hotspots, .lrc lyrics coverage, and metadata hygiene
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="admin-nav-btn small"
              onClick={() => exportCsv('library-health-dead-tracks.csv', deadLibrary.length ? deadLibrary : formatStats)}
              data-testid="library-health-export-csv"
            >
              Export CSV
            </button>
            <button
              type="button"
              className="admin-nav-btn small"
              onClick={() => exportJson('library-health.json', { format_stats: formatStats, library_health: health })}
              data-testid="library-health-export-json"
            >
              Export JSON
            </button>
          </div>
        </div>

        {/* Metadata & Lyrics Coverage Summary Cards */}
        <div className="kpi-grid" style={{ marginBottom: 16 }}>
          <div className="kpi-card" data-testid="lh-lrc-coverage">
            <div className="kpi-label">.lrc Lyrics Coverage</div>
            <div className="kpi-value">
              {lrcCoveragePct !== undefined ? `${Number(lrcCoveragePct).toFixed(1)}%` : '—'}
            </div>
            <div className="kpi-subtext">
              {formatNumber(tracksWithLrc)} tracks with synced lyrics
            </div>
          </div>
          <div className="kpi-card" data-testid="lh-missing-tags">
            <div className="kpi-label">Missing Metadata Tags</div>
            <div className="kpi-value">{formatNumber(missingTagsCount)}</div>
            <div className="kpi-subtext">Missing artist, album, or duration</div>
          </div>
          <div className="kpi-card" data-testid="lh-dead-count">
            <div className="kpi-label">Unplayed "Dead Library"</div>
            <div className="kpi-value">{formatNumber(deadLibrary.length)}</div>
            <div className="kpi-subtext">Tracks with 0 logged plays</div>
          </div>
          <div className="kpi-card" data-testid="lh-duplicates-count">
            <div className="kpi-label">Duplicate Candidates</div>
            <div className="kpi-value">{formatNumber(duplicates.length)}</div>
            <div className="kpi-subtext">Matching titles/filenames</div>
          </div>
        </div>

        {/* Storage by Folder Bar Chart */}
        <CodecStorageChart storageByFolder={storageByFolder} />

        {/* Average Bitrate / Format Breakdown */}
        {formatStats.length > 0 && (
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 14 }}>
            {formatStats.map(fmt => (
              <div key={fmt.format} className="kpi-card" style={{ flex: 1, minWidth: 140 }}>
                <div style={{ fontSize: '12px', fontWeight: 800, color: 'var(--emerald)' }}>{fmt.format}</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800 }}>{fmt.count} files</div>
                <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>
                  {fmt.percentage}% {fmt.avg_bitrate_kbps ? `· ~${fmt.avg_bitrate_kbps} kbps` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Dead Library & Duplicate Candidates */}
      <div className="admin-grid-2col">
        <div className="admin-panel">
          <div className="admin-panel-header">
            <div className="admin-panel-title">
              <MusicIcon />
              <span>Unplayed "Dead Library"</span>
            </div>
          </div>
          {deadLibrary.length === 0 ? (
            <p className="no-data-msg">All indexed tracks have been streamed at least once.</p>
          ) : shouldVirtualizeDead ? (
            <div ref={deadScrollRef} style={{ maxHeight: 320, overflowY: 'auto', position: 'relative' }}>
              <div style={{ height: `${deadVirtualizer.getTotalSize()}px`, position: 'relative' }}>
                {deadVirtualizer.getVirtualItems().map(vRow => {
                  const t = deadLibrary[vRow.index]
                  return (
                    <div
                      key={t.path || vRow.index}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${vRow.start}px)`,
                        display: 'flex',
                        justifyContent: 'space-between',
                        padding: '8px 6px',
                        borderBottom: '1px solid var(--border)',
                        fontSize: '12px',
                      }}
                    >
                      <span>{t.title || t.path}</span>
                      <span style={{ color: 'var(--text-dim)' }}>{formatBytes(t.file_size || 0)}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="admin-table-container">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Track</th>
                    <th>Folder / Artist</th>
                    <th>Size</th>
                  </tr>
                </thead>
                <tbody>
                  {deadLibrary.slice(0, 50).map((t, i) => (
                    <tr key={t.path || i}>
                      <td>{t.title || t.path}</td>
                      <td>{t.artist || t.folder || t.folder_name || '—'}</td>
                      <td>{formatBytes(t.file_size || 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="admin-panel">
          <div className="admin-panel-header">
            <div className="admin-panel-title">Duplicate Candidates</div>
          </div>
          {duplicates.length === 0 ? (
            <p className="no-data-msg">No duplicate track candidates detected.</p>
          ) : (
            <div className="admin-table-container">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Title / Key</th>
                    <th>Occurrences</th>
                    <th>Paths</th>
                  </tr>
                </thead>
                <tbody>
                  {duplicates.slice(0, 25).map((d, i) => (
                    <tr key={d.key || d.title || i}>
                      <td style={{ fontWeight: 700 }}>{d.title || d.key}</td>
                      <td>{d.count || (d.paths ? d.paths.length : 2)}</td>
                      <td style={{ fontSize: '11px', color: 'var(--text-dim)' }}>
                        {Array.isArray(d.paths) ? d.paths.join(' · ') : d.path}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
