import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Brush,
} from 'recharts'
import ChartContainer from './ChartContainer.jsx'
import { exportCsv, exportSvgToPng } from '../utils/exportUtils.js'

function formatMinutes(mins) {
  if (!mins || mins <= 0) return '0m'
  if (mins < 60) {
    return `${Math.round(mins)}m`
  }
  const h = Math.floor(mins / 60)
  const m = Math.round(mins % 60)
  return m > 0 ? `${h}h ${m}m` : `${h}h`
}

function CustomTooltip({ active, payload }) {
  if (!active || !payload || payload.length === 0) return null
  const pt = payload[0]?.payload
  if (!pt) return null
  return (
    <div className="graph-tooltip" style={{ position: 'static', transform: 'none' }}>
      <div className="tooltip-title">{pt.full_label || pt.label}</div>
      <div className="tooltip-stat">
        <span className="tooltip-value">{formatMinutes(pt.minutes)}</span>
        <span className="tooltip-plays">
          ({pt.plays || 0} {pt.plays === 1 ? 'song' : 'songs'})
        </span>
      </div>
    </div>
  )
}

export default function ListeningGraph({ token }) {
  const [range, setRange] = useState('24h') // '24h' | '7d' | 'custom'
  const [data, setData] = useState([])
  const [totalSeconds, setTotalSeconds] = useState(0)
  const [loading, setLoading] = useState(false)
  const chartWrapRef = useRef(null)

  const [customStart, setCustomStart] = useState(() => {
    const d = new Date()
    d.setDate(d.getDate() - 14)
    return d.toISOString().split('T')[0]
  })
  const [customEnd, setCustomEnd] = useState(() => {
    return new Date().toISOString().split('T')[0]
  })

  const fetchHistory = useCallback(async (selectedRange, start, end) => {
    if (!token) return
    setLoading(true)
    try {
      const storedTz = localStorage.getItem('sangita_timezone') || 'Asia/Kolkata'
      let effectiveTz = storedTz
      if (storedTz === 'auto' && typeof Intl !== 'undefined') {
        effectiveTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata'
      }
      let url = `/api/user/listening-history?range=${encodeURIComponent(selectedRange)}&tz=${encodeURIComponent(effectiveTz)}`
      if (selectedRange === 'custom' && start && end) {
        url += `&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
      }
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const json = await res.json()
        setData(json.data || [])
        setTotalSeconds(json.total_seconds || 0)
      }
    } catch (err) {
      console.error('[ListeningGraph] Failed to fetch history:', err)
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    fetchHistory(range, customStart, customEnd)
  }, [range, fetchHistory]) // eslint-disable-line

  const handleApplyCustom = (e) => {
    e.preventDefault()
    fetchHistory('custom', customStart, customEnd)
  }

  const handleExportCsv = () => {
    exportCsv(`listening-activity-${range}.csv`, data, [
      { key: 'label', label: 'Label' },
      { key: 'full_label', label: 'Period' },
      { key: 'minutes', label: 'Minutes' },
      { key: 'seconds', label: 'Seconds' },
      { key: 'plays', label: 'Plays' },
    ])
  }

  const handleExportPng = () => {
    exportSvgToPng(chartWrapRef.current, `listening-activity-${range}.png`)
  }

  const totalMins = Math.round(totalSeconds / 60)
  const totalDisplay = formatMinutes(totalMins)

  return (
    <div className="listening-graph-card" data-testid="listening-graph-card">
      {/* Card Header & Range Switcher */}
      <div className="graph-header">
        <div className="graph-title-group">
          <div className="graph-title-row">
            <h3 className="graph-title">Listening Activity</h3>
            <span className="graph-badge">{totalDisplay} total</span>
          </div>
          <p className="graph-subtitle">
            {range === '24h' && 'Hourly listening trend over the last 24 hours'}
            {range === '7d' && 'Daily listening time across the last 7 days'}
            {range === 'custom' && `Custom activity from ${customStart} to ${customEnd}`}
          </p>
        </div>

        <div className="graph-controls" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="graph-btn-group">
            <button
              className={`btn-graph-filter ${range === '24h' ? 'active' : ''}`}
              onClick={() => setRange('24h')}
              data-testid="graph-btn-24h"
            >
              24 Hours
            </button>
            <button
              className={`btn-graph-filter ${range === '7d' ? 'active' : ''}`}
              onClick={() => setRange('7d')}
              data-testid="graph-btn-7d"
            >
              7 Days
            </button>
            <button
              className={`btn-graph-filter ${range === 'custom' ? 'active' : ''}`}
              onClick={() => setRange('custom')}
              data-testid="graph-btn-custom"
            >
              Custom
            </button>
          </div>
          <div className="graph-export-actions" style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn-graph-filter"
              onClick={handleExportCsv}
              disabled={!data.length}
              title="Export listening activity to CSV"
              data-testid="graph-export-csv"
            >
              CSV
            </button>
            <button
              type="button"
              className="btn-graph-filter"
              onClick={handleExportPng}
              disabled={!data.length}
              title="Export chart to PNG"
              data-testid="graph-export-png"
            >
              PNG
            </button>
          </div>
        </div>
      </div>

      {/* Custom Date Selector Drawer */}
      {range === 'custom' && (
        <form className="graph-custom-range-form" onSubmit={handleApplyCustom} data-testid="graph-custom-form">
          <div className="custom-range-inputs">
            <div className="custom-input-group">
              <label>From</label>
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="graph-date-input"
              />
            </div>
            <div className="custom-input-group">
              <label>To</label>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="graph-date-input"
              />
            </div>
            <button type="submit" className="btn-graph-apply">
              Apply
            </button>
          </div>
        </form>
      )}

      {/* Recharts Area Chart */}
      <div className="graph-svg-wrapper" ref={chartWrapRef} data-testid="listening-graph-chart">
        {loading ? (
          <div className="graph-loading-overlay">
            <div className="spinner-sm" />
            <span>Loading listening data…</span>
          </div>
        ) : null}

        <ChartContainer height={230}>
          <AreaChart data={data} margin={{ top: 14, right: 20, left: 0, bottom: 6 }}>
            <defs>
              <linearGradient id="listeningGraphGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--accent)" stopOpacity={0.35} />
                <stop offset="95%" stopColor="var(--accent)" stopOpacity={0.0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border, rgba(255,255,255,0.08))" vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fill: 'var(--text-dim, #94a3b8)', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tickFormatter={(v) => formatMinutes(v)}
              tick={{ fill: 'var(--text-dim, #94a3b8)', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              width={48}
            />
            <Tooltip content={<CustomTooltip />} />
            <Area
              type="monotone"
              dataKey="minutes"
              name="Listening Time"
              stroke="var(--accent)"
              strokeWidth={2}
              fill="url(#listeningGraphGrad)"
              isAnimationActive={false}
              activeDot={{ r: 5, fill: 'var(--text)', stroke: 'var(--accent)', strokeWidth: 2 }}
            />
            {data.length > 10 && (
              <Brush
                dataKey="label"
                height={20}
                stroke="var(--accent)"
                fill="var(--surface, #111)"
                travellerWidth={8}
              />
            )}
          </AreaChart>
        </ChartContainer>
      </div>
    </div>
  )
}
