import React, { useRef, useState } from 'react'
import {
  ComposedChart,
  AreaChart,
  Area,
  Line,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Brush,
} from 'recharts'
import ChartContainer from '../ChartContainer.jsx'
import {
  ClockIcon,
  formatDuration,
  formatBytes,
  exportCsv,
  exportSvgToPng,
} from './AdminUtils.jsx'

const PALETTE = ['#10B981', '#66A3BF', '#8B5CF6', '#F59E0B', '#EC4899', '#38BDF8']

function ChartExportBar({ wrapRef, filename, rows, columns }) {
  if (!rows || rows.length === 0) return null
  return (
    <div style={{ display: 'flex', gap: 6 }}>
      <button
        type="button"
        className="admin-nav-btn small"
        onClick={() => exportCsv(filename, rows, columns)}
        title="Export chart data as CSV"
        data-testid={`chart-csv-${filename}`}
      >
        CSV
      </button>
      <button
        type="button"
        className="admin-nav-btn small"
        onClick={() => exportSvgToPng(wrapRef.current, `${filename}.png`)}
        title="Export chart image as PNG"
        data-testid={`chart-png-${filename}`}
      >
        PNG
      </button>
    </div>
  )
}

function TimelineTooltip({ active, payload }) {
  if (!active || !payload || payload.length === 0) return null
  const dp = payload[0]?.payload
  if (!dp) return null
  return (
    <div className="chart-floating-tooltip" style={{ position: 'static', pointerEvents: 'none' }}>
      <div className="tooltip-title">{dp.full_label || dp.label}</div>
      <div className="tooltip-row">
        <span className="tooltip-label">Listening Time:</span>
        <span className="tooltip-value">{formatDuration(dp.seconds)} ({dp.hours || 0} hrs)</span>
      </div>
      <div className="tooltip-row">
        <span className="tooltip-label">Stream Plays:</span>
        <span className="tooltip-value">{dp.plays || 0}</span>
      </div>
      {dp.active_users !== undefined && (
        <div className="tooltip-row">
          <span className="tooltip-label">Active Users:</span>
          <span className="tooltip-value">{dp.active_users}</span>
        </div>
      )}
    </div>
  )
}

/**
 * Multi-Series Listening Trend (Area + Line) using Recharts.
 * Supports primary metric highlight ('seconds' | 'plays' | 'users'), Brush zoom, and CSV/PNG export.
 */
export function MultiSeriesListeningChart({ data = [], metric = 'seconds', showExport = true }) {
  const wrapRef = useRef(null)

  if (!data || data.length === 0) {
    return (
      <div className="admin-empty-chart">
        <ClockIcon />
        <span>No playback activity recorded for this timeframe.</span>
      </div>
    )
  }

  const normalized = data.map(d => ({
    ...d,
    minutes: d.minutes ?? Math.round((d.seconds || 0) / 60),
    plays: d.plays ?? 0,
    active_users: d.active_users ?? 0,
  }))

  const primaryKey = metric === 'plays' ? 'plays' : metric === 'users' ? 'active_users' : 'minutes'
  const primaryLabel = metric === 'plays' ? 'Stream Plays' : metric === 'users' ? 'Active Users' : 'Listening Minutes'

  return (
    <div ref={wrapRef} className="primary-chart-container" data-testid="recharts-listening-trend">
      {showExport && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
          <ChartExportBar
            wrapRef={wrapRef}
            filename="listening-trend"
            rows={normalized}
            columns={[
              { key: 'label', label: 'Label' },
              { key: 'minutes', label: 'Minutes' },
              { key: 'seconds', label: 'Seconds' },
              { key: 'plays', label: 'Plays' },
              { key: 'active_users', label: 'Active Users' },
            ]}
          />
        </div>
      )}
      <ChartContainer height={250}>
        <ComposedChart data={normalized} margin={{ top: 10, right: 20, left: 0, bottom: 5 }}>
          <defs>
            <linearGradient id="adminTrendGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="var(--emerald, #10B981)" stopOpacity={0.35} />
              <stop offset="95%" stopColor="var(--emerald, #10B981)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border, rgba(255,255,255,0.08))" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} />
          <YAxis yAxisId="left" tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} width={44} />
          <YAxis yAxisId="right" orientation="right" tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} width={36} />
          <Tooltip content={<TimelineTooltip />} />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
          <Area
            yAxisId="left"
            type="monotone"
            dataKey={primaryKey}
            name={primaryLabel}
            stroke="var(--emerald, #10B981)"
            strokeWidth={2}
            fill="url(#adminTrendGrad)"
            isAnimationActive={false}
          />
          {metric !== 'plays' && (
            <Line
              yAxisId="right"
              type="monotone"
              dataKey="plays"
              name="Plays"
              stroke="var(--accent, #66A3BF)"
              strokeWidth={2}
              dot={{ r: 2.5 }}
              isAnimationActive={false}
            />
          )}
          {normalized.length > 10 && (
            <Brush dataKey="label" height={18} stroke="var(--emerald, #10B981)" fill="var(--surface)" />
          )}
        </ComposedChart>
      </ChartContainer>
    </div>
  )
}

/**
 * 7x24 Activity Heatmap (Weekday x Hour) — timezone-aware.
 */
export function ActivityHeatmap({ heatmapData = null, hourlyFallback = [], weekdayFallback = [] }) {
  const [hoveredCell, setHoveredCell] = useState(null)
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

  // Build 7x24 matrix from explicit heatmapData (supporting int arrays or object cells) or fallback distributions
  const matrix = React.useMemo(() => {
    if (Array.isArray(heatmapData) && heatmapData.length > 0) {
      return heatmapData.map((row, rowIdx) => {
        const dayLabel = row.day_name || row.day || days[rowIdx] || `D${rowIdx + 1}`
        const hours = Array.isArray(row.hours)
          ? row.hours.map((cell, hrIdx) => {
              if (typeof cell === 'number') {
                return { hour: hrIdx, plays: cell, seconds: 0 }
              }
              return {
                hour: cell?.hour ?? hrIdx,
                plays: cell?.plays ?? cell?.count ?? 0,
                seconds: cell?.seconds ?? 0,
              }
            })
          : []
        return { day: dayLabel, hours }
      })
    }
    if (!hourlyFallback.length || !weekdayFallback.length) return []
    const totalHourly = hourlyFallback.reduce((s, h) => s + (h.seconds || h.plays || 0), 0) || 1
    return days.map((day) => {
      const wd = weekdayFallback.find(w => (w.label || '').startsWith(day)) || { seconds: 0, plays: 0 }
      return {
        day,
        hours: Array.from({ length: 24 }, (_, hour) => {
          const hr = hourlyFallback.find(h => h.hour === hour) || { seconds: 0, plays: 0 }
          const share = (hr.seconds || hr.plays || 0) / totalHourly
          return {
            hour,
            plays: Math.round((wd.plays || 0) * share),
            seconds: Math.round((wd.seconds || 0) * share),
          }
        })
      }
    })
  }, [heatmapData, hourlyFallback, weekdayFallback])

  if (!matrix.length) {
    return <p className="no-data-msg">No hourly/weekday heatmap data recorded in this period.</p>
  }

  const maxScore = Math.max(
    1,
    ...matrix.flatMap(row => (row.hours || []).map(h => h.plays || h.seconds || 0))
  )

  return (
    <div data-testid="activity-heatmap" style={{ overflowX: 'auto' }}>
      <div style={{ display: 'grid', gridTemplateColumns: '44px repeat(24, minmax(16px, 1fr))', gap: 3, alignItems: 'center', fontSize: '10px' }}>
        <div />
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} style={{ textAlign: 'center', color: 'var(--text-dim)', fontWeight: 600 }}>
            {h % 3 === 0 ? `${h}h` : ''}
          </div>
        ))}
        {matrix.map((row) => (
          <React.Fragment key={row.day}>
            <div style={{ fontWeight: 700, color: 'var(--text-sub)' }}>{row.day}</div>
            {(row.hours || []).map((cell) => {
              const val = cell.plays || cell.seconds || 0
              const intensity = val / maxScore
              const alpha = val === 0 ? 0.06 : Math.max(0.18, Math.min(0.95, intensity))
              return (
                <div
                  key={`${row.day}-${cell.hour}`}
                  onMouseEnter={() => setHoveredCell({ day: row.day, ...cell })}
                  onMouseLeave={() => setHoveredCell(null)}
                  title={`${row.day} ${cell.hour}:00 — ${cell.plays || 0} plays (${formatDuration(cell.seconds || 0)})`}
                  style={{
                    height: 18,
                    borderRadius: 3,
                    backgroundColor: val === 0 ? 'rgba(255,255,255,0.05)' : `rgba(16, 185, 129, ${alpha.toFixed(2)})`,
                    border: '1px solid rgba(255,255,255,0.05)',
                    cursor: 'pointer',
                  }}
                />
              )
            })}
          </React.Fragment>
        ))}
      </div>
      {hoveredCell && (
        <div style={{ marginTop: 8, fontSize: '11px', color: 'var(--text-sub)' }}>
          <strong>{hoveredCell.day} {hoveredCell.hour}:00</strong> · {hoveredCell.plays || 0} plays · {formatDuration(hoveredCell.seconds || 0)}
        </div>
      )}
    </div>
  )
}

/**
 * Completion vs. Skip Rate BarChart.
 */
export function CompletionSkipChart({ distribution = [] }) {
  const wrapRef = useRef(null)
  if (!distribution || distribution.length === 0) {
    return <p className="no-data-msg">No completion telemetry recorded yet.</p>
  }
  const normalized = distribution.map(d => ({
    ...d,
    bucket: d.bucket || d.range || '',
  }))
  const hasSplit = normalized.some(d => d.completed !== undefined || d.skipped !== undefined)

  return (
    <div ref={wrapRef} data-testid="completion-skip-chart">
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
        <ChartExportBar wrapRef={wrapRef} filename="completion-distribution" rows={normalized} />
      </div>
      <ChartContainer height={220}>
        <BarChart data={normalized} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border, rgba(255,255,255,0.08))" vertical={false} />
          <XAxis dataKey="bucket" tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} width={36} />
          <Tooltip />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
          {hasSplit ? (
            <>
              <Bar dataKey="completed" name="Completed" fill="#10B981" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              <Bar dataKey="skipped" name="Skipped" fill="#EF4444" radius={[4, 4, 0, 0]} isAnimationActive={false} />
            </>
          ) : (
            <Bar dataKey="count" name="Plays" fill="#10B981" radius={[4, 4, 0, 0]} isAnimationActive={false} />
          )}
        </BarChart>
      </ChartContainer>
    </div>
  )
}

/**
 * Playback Source Funnel (search, playlist, artist, home, sync_handoff).
 */
export function SourceFunnelChart({ sources = [] }) {
  const wrapRef = useRef(null)
  if (!sources || sources.length === 0) {
    return <p className="no-data-msg">No playback source attribution recorded yet.</p>
  }
  const normalized = sources.map(s => ({
    ...s,
    source: s.source_context || s.source || 'direct',
  }))
  return (
    <div ref={wrapRef} data-testid="source-funnel-chart">
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
        <ChartExportBar wrapRef={wrapRef} filename="playback-sources" rows={normalized} />
      </div>
      <ChartContainer height={220}>
        <PieChart>
          <Pie
            data={normalized}
            dataKey="count"
            nameKey="source"
            cx="50%"
            cy="50%"
            innerRadius={48}
            outerRadius={78}
            paddingAngle={3}
            isAnimationActive={false}
          >
            {normalized.map((entry, idx) => (
              <Cell key={entry.source || idx} fill={PALETTE[idx % PALETTE.length]} />
            ))}
          </Pie>
          <Tooltip />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
        </PieChart>
      </ChartContainer>
    </div>
  )
}

/**
 * Bandwidth Consumption Stacked Area Chart (bytes_consumed & stream_requests).
 */
export function BandwidthAreaChart({ data = [] }) {
  const wrapRef = useRef(null)
  if (!data || data.length === 0) {
    return <p className="no-data-msg">No bandwidth consumption history recorded yet.</p>
  }
  const formatted = data.map(d => ({
    ...d,
    mb: Number(((d.bytes_consumed || 0) / (1024 * 1024)).toFixed(2)),
  }))

  return (
    <div ref={wrapRef} data-testid="bandwidth-area-chart">
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
        <ChartExportBar wrapRef={wrapRef} filename="bandwidth-consumption" rows={formatted} />
      </div>
      <ChartContainer height={220}>
        <AreaChart data={formatted} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border, rgba(255,255,255,0.08))" vertical={false} />
          <XAxis dataKey="date" tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} />
          <YAxis tickFormatter={(v) => `${v} MB`} tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} width={54} />
          <Tooltip formatter={(val, name) => (name === 'Egress (MB)' ? `${val} MB` : val)} />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
          <Area type="monotone" dataKey="mb" name="Egress (MB)" stackId="1" stroke="#66A3BF" fill="rgba(102,163,191,0.3)" isAnimationActive={false} />
          <Area type="monotone" dataKey="stream_requests" name="Stream Requests" stackId="2" stroke="#10B981" fill="rgba(16,185,129,0.2)" isAnimationActive={false} />
        </AreaChart>
      </ChartContainer>
    </div>
  )
}

/**
 * Device, OS & Client App Breakdown Grouped BarChart.
 */
export function DeviceClientChart({ data = [] }) {
  const wrapRef = useRef(null)
  if (!data || data.length === 0) {
    return <p className="no-data-msg">No client platform breakdown available.</p>
  }
  return (
    <div ref={wrapRef} data-testid="device-client-chart">
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
        <ChartExportBar wrapRef={wrapRef} filename="device-client-breakdown" rows={data} />
      </div>
      <ChartContainer height={220}>
        <BarChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border, rgba(255,255,255,0.08))" vertical={false} />
          <XAxis dataKey="name" tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} width={40} />
          <Tooltip />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
          <Bar dataKey="web" name="Web" fill="#66A3BF" radius={[4, 4, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="android" name="Android" fill="#10B981" radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
    </div>
  )
}

/**
 * Storage & Codec Breakdown BarChart.
 */
export function CodecStorageChart({ storageByFolder = [] }) {
  const wrapRef = useRef(null)
  if (!storageByFolder || storageByFolder.length === 0) {
    return <p className="no-data-msg">No folder storage breakdown available.</p>
  }
  const rows = storageByFolder.slice(0, 12).map(s => ({
    ...s,
    gb: Number(((s.bytes || 0) / (1024 * 1024 * 1024)).toFixed(3)),
    mb: Number(((s.bytes || 0) / (1024 * 1024)).toFixed(1)),
  }))

  return (
    <div ref={wrapRef} data-testid="codec-storage-chart">
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
        <ChartExportBar wrapRef={wrapRef} filename="storage-by-folder" rows={rows} />
      </div>
      <ChartContainer height={230}>
        <BarChart data={rows} layout="vertical" margin={{ top: 6, right: 20, left: 20, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border, rgba(255,255,255,0.08))" horizontal={false} />
          <XAxis type="number" tickFormatter={(v) => `${v} MB`} tick={{ fill: 'var(--text-dim)', fontSize: 10 }} />
          <YAxis type="category" dataKey="folder" width={110} tick={{ fill: 'var(--text-sub)', fontSize: 10 }} />
          <Tooltip formatter={(val, _n, props) => `${val} MB (${formatBytes(props?.payload?.bytes || 0)})`} />
          <Bar dataKey="mb" name="Storage (MB)" fill="#8B5CF6" radius={[0, 4, 4, 0]} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
    </div>
  )
}

/**
 * Host Resource Rolling Sparklines (CPU % & RAM % against 6 GB budget).
 */
export function HostResourceSparklines({ history = [] }) {
  if (!history || history.length === 0) return null
  return (
    <div data-testid="host-resource-sparklines">
      <ChartContainer height={170}>
        <AreaChart data={history} margin={{ top: 8, right: 14, left: 0, bottom: 2 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border, rgba(255,255,255,0.08))" vertical={false} />
          <XAxis dataKey="time" tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} />
          <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fill: 'var(--text-dim)', fontSize: 10 }} width={38} axisLine={false} tickLine={false} />
          <Tooltip />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
          <Area type="monotone" dataKey="cpu_pct" name="CPU %" stroke="#10B981" fill="rgba(16,185,129,0.2)" isAnimationActive={false} />
          <Area type="monotone" dataKey="ram_pct" name="RAM %" stroke="#66A3BF" fill="rgba(102,163,191,0.2)" isAnimationActive={false} />
        </AreaChart>
      </ChartContainer>
    </div>
  )
}
