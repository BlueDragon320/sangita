import React from 'react'
import { SearchIcon, formatNumber, exportCsv, exportJson } from './AdminUtils.jsx'

/**
 * Search & Discovery Analytics Panel (Visualization #11):
 * - Top Search Queries + Search-to-Play CTR
 * - Zero-Result Queries Table (library gaps)
 */
export default function SearchAnalyticsTab({ analytics, timeframe }) {
  const searchStats = analytics?.search_analytics || {}
  const topQueries = searchStats.top_queries || []
  const zeroResults = searchStats.zero_result_queries || []
  const ctrPct = searchStats.click_through_rate ?? searchStats.ctr_pct

  return (
    <div data-testid="search-analytics-section" style={{ marginTop: 18 }}>
      <div className="admin-panel">
        <div className="admin-panel-header">
          <div>
            <div className="admin-panel-title">
              <SearchIcon />
              <span>Search &amp; Discovery Analytics</span>
            </div>
            <div className="admin-panel-subtitle">
              Top search queries, search-to-play CTR ({ctrPct !== undefined ? `${Number(ctrPct).toFixed(1)}%` : '—'}), and zero-result gaps
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="admin-nav-btn small"
              onClick={() => exportCsv(`search-analytics-${timeframe}.csv`, topQueries.length ? topQueries : zeroResults)}
              data-testid="search-analytics-export-csv"
            >
              Export CSV
            </button>
            <button
              type="button"
              className="admin-nav-btn small"
              onClick={() => exportJson(`search-analytics-${timeframe}.json`, searchStats)}
              data-testid="search-analytics-export-json"
            >
              Export JSON
            </button>
          </div>
        </div>

        <div className="admin-grid-2col" style={{ marginBottom: 0 }}>
          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, marginBottom: 8 }}>Top Queries</div>
            {topQueries.length === 0 ? (
              <p className="no-data-msg">No search telemetry events recorded yet.</p>
            ) : (
              <div className="admin-table-container">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Query</th>
                      <th>Searches</th>
                      <th>Avg Results</th>
                      <th>Clicks</th>
                      <th>CTR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topQueries.slice(0, 20).map((q, i) => (
                      <tr key={q.query || i}>
                        <td style={{ fontWeight: 700 }}>{q.query}</td>
                        <td>{formatNumber(q.count)}</td>
                        <td>{q.avg_results !== undefined ? Number(q.avg_results).toFixed(1) : '—'}</td>
                        <td>{q.clicks !== undefined ? formatNumber(q.clicks) : '—'}</td>
                        <td>{q.ctr_pct !== undefined ? `${Number(q.ctr_pct).toFixed(1)}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, marginBottom: 8, color: 'var(--red, #EF4444)' }}>Zero-Result Queries (Library Gaps)</div>
            {zeroResults.length === 0 ? (
              <p className="no-data-msg">No zero-result search queries recorded.</p>
            ) : (
              <div className="admin-table-container" data-testid="zero-result-queries-table">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Missing Query</th>
                      <th>Attempts</th>
                      <th>Last Searched</th>
                    </tr>
                  </thead>
                  <tbody>
                    {zeroResults.slice(0, 20).map((z, i) => (
                      <tr key={z.query || i}>
                        <td style={{ fontWeight: 700 }}>{z.query}</td>
                        <td>{formatNumber(z.count)}</td>
                        <td style={{ fontSize: '11px', color: 'var(--text-dim)' }}>{z.last_searched || z.last_seen || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
