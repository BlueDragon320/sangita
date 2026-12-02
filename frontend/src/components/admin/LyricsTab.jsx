import React from 'react'
import {
  LyricsDocIcon,
  MusicIcon,
  ActivityIcon,
  DeviceIcon,
  GlobeIcon,
  IdleIcon,
  TrashIcon,
  RefreshIcon,
  formatDuration,
  formatTimestamp,
} from './AdminUtils.jsx'

export default function LyricsTab({
  lyricsStatus,
  lyricsConfig,
  setLyricsConfig,
  lyricsActionLoading,
  handleStartLyricsWorker,
  handleStopLyricsWorker,
  availablePlaylists,
  availableSongList,
  lyricsLogs,
  lyricsLogsLoading,
  lyricsLogSearch,
  setLyricsLogSearch,
  lyricsLogFilter,
  setLyricsLogFilter,
  fetchLyricsLogs,
  handleRetrySong,
  handleOpenEditLyrics,
  remoteGpuTestLoading,
  remoteGpuTestResult,
  handleTestRemoteGpu,
  connectedPcStats,
  connectedPcLoading,
  fetchConnectedPcTelemetry,
  detectedCores,
  detectedRamMb,
  detectedGpuName,
  detectedCpuModel,
  nodeOpStatus,
  handleRemotePrime,
  handleRemotePurge,
  handleSyncRemoteSettings,
  effectiveTz,
}) {
  return (
    <div className="lyrics-engine-view" data-testid="lyrics-engine-content">
      {/* 1. Hero Header & Quick Command Center */}
      <div className="lyrics-hero-header">
        <div className="lyrics-hero-title-group">
          <div className="lyrics-hero-title-row">
            <div className="lyrics-hero-title">Lyrics Caption &amp; Sync Engine</div>
            {lyricsStatus?.job?.state === 'running' ? (
              <span className="lyrics-hero-badge running">
                <span className="live-dot-pulse" />
                Generating Lyrics ({lyricsStatus.job.current_index || 0} / {lyricsStatus.job.total_songs || 0})
              </span>
            ) : lyricsStatus?.job?.state === 'stopped' ? (
              <span className="lyrics-hero-badge idle" style={{ borderColor: 'rgba(239, 68, 68, 0.4)', color: 'var(--red)' }}>
                <><span className="status-dot red" />Stopped</>
              </span>
            ) : (
              <span className="lyrics-hero-badge idle">
                <><span className="status-dot green" />Engine idle &amp; ready</>
              </span>
            )}
            {lyricsConfig.remote_whisper_enabled && (
              <span className="source-pill" style={{ background: 'rgba(16, 185, 129, 0.15)', color: 'var(--emerald)', border: '1px solid rgba(16, 185, 129, 0.35)', fontSize: '10.5px' }}>
                <><span className="status-dot green" />GPU offload active</>
              </span>
            )}
            {lyricsConfig.only_remote_gpu && (
              <span className="source-pill" style={{ background: 'rgba(99, 102, 241, 0.18)', color: '#A5B4FC', border: '1px solid rgba(99, 102, 241, 0.4)', fontSize: '10.5px' }}>
                <><span className="status-dot blue" />0% Server CPU</>
              </span>
            )}
          </div>
          <div className="lyrics-hero-subtitle">
            Full-song lyrics transcription with zero-cutoff guarantee. Synchronizes online LRCLIB metadata and offloads AI transcription to your local PC NVIDIA GPU in RAM.
          </div>
        </div>

        <div className="lyrics-hero-actions">
          {lyricsStatus?.job?.state === 'running' ? (
            <button
              className="lyrics-main-cta stop"
              onClick={handleStopLyricsWorker}
              disabled={lyricsActionLoading}
              data-testid="btn-stop-lyrics-worker"
            >
              <TrashIcon />
              <span>{lyricsActionLoading ? 'Stopping…' : 'Stop Lyrics Generation'}</span>
            </button>
          ) : (
            <button
              className="lyrics-main-cta start"
              onClick={() => handleStartLyricsWorker()}
              disabled={lyricsActionLoading}
              data-testid="btn-start-lyrics-worker"
            >
              <LyricsDocIcon />
              <span>
                {lyricsActionLoading
                  ? 'Starting…'
                  : lyricsConfig.scope === 'playlist' && lyricsConfig.playlist
                  ? `Start Generation (${lyricsConfig.playlist})`
                  : lyricsConfig.scope === 'song' && lyricsConfig.song
                  ? 'Start Generation (1 Song)'
                  : 'Start Lyrics Generation'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* 2. Active Job Progress Tracker or Last Run Summary */}
      {lyricsStatus?.job?.state === 'running' ? (
        <div className="admin-panel lyrics-progress-panel">
          <div className="admin-panel-header" style={{ alignItems: 'flex-start' }}>
            <div>
              <div className="admin-panel-title" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span>Active Lyrics Caption Generation</span>
                {lyricsStatus.job.config?.api === false && (
                  <span className="source-pill whisper" style={{ fontSize: '10px' }}>
                    Direct local (API off)
                  </span>
                )}
                {lyricsStatus.job.config?.only_remote_gpu && (
                  <span className="source-pill" style={{ fontSize: '10px', background: 'rgba(99, 102, 241, 0.2)', color: '#A5B4FC', border: '1px solid rgba(99, 102, 241, 0.4)' }}>
                    Exclusive GPU (0% server CPU)
                  </span>
                )}
                {lyricsStatus.job.current_source_type === 'remote_gpu' ? (
                  <span className="engine-badge" style={{ background: 'rgba(16, 185, 129, 0.2)', color: '#34D399', border: '1px solid rgba(16, 185, 129, 0.4)' }}>Remote PC GPU</span>
                ) : lyricsStatus.job.current_source_type === 'api' ? (
                  <span className="engine-badge api">Online API (LRCLIB)</span>
                ) : lyricsStatus.job.current_source_type === 'local_machine' ? (
                  <span className="engine-badge local">Local machine (Whisper 500MB model)</span>
                ) : lyricsStatus.job.current_source_type === 'local_demucs' ? (
                  <span className="engine-badge demucs">Local Demucs isolation</span>
                ) : lyricsStatus.job.current_source_type === 'embedded' ? (
                  <span className="engine-badge embedded">Embedded tags</span>
                ) : (
                  <span className="engine-badge checking">Checking cache</span>
                )}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--emerald)' }}>
                {lyricsStatus.job.total_songs > 0
                  ? `${Math.round((lyricsStatus.job.current_index / lyricsStatus.job.total_songs) * 100)}%`
                  : '0%'}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>
                {lyricsStatus.job.eta_seconds ? `${formatDuration(lyricsStatus.job.eta_seconds)} remaining` : `${lyricsStatus.job.current_index || 0} of ${lyricsStatus.job.total_songs || 0} songs`}
              </div>
            </div>
          </div>

          <div className="currently-processing-box">
            <div className="currently-processing-header">
              <span className="currently-processing-label">
                <span className="live-dot-pulse" />
                Currently Processing
              </span>
              <span style={{ fontSize: '11px', color: 'var(--text-dim)', fontWeight: 600 }}>
                Song {lyricsStatus.job.current_index || 1} of {lyricsStatus.job.total_songs || 1}
              </span>
            </div>

            <div className="currently-processing-title-row">
              <MusicIcon />
              <span className="currently-processing-title">
                {lyricsStatus.job.current_title || lyricsStatus.job.current_song?.split('/').pop()?.replace(/\.[^/.]+$/, '') || 'Processing Song...'}
              </span>
              {lyricsStatus.job.current_artist && (
                <span className="currently-processing-artist">
                  by {lyricsStatus.job.current_artist}
                </span>
              )}
            </div>

            {lyricsStatus.job.current_song && (
              <div className="currently-processing-path">
                {lyricsStatus.job.current_song}
              </div>
            )}

            <div className="currently-processing-action">
              <span className="action-spinner" />
              <strong>Current Engine Action:</strong> {lyricsStatus.job.current_action || (
                lyricsStatus.job.current_source_type === 'api'
                  ? 'Querying Online API (LRCLIB database)...'
                  : lyricsStatus.job.current_source_type === 'local_machine'
                    ? 'Transcribing locally via 500MB Whisper AI model...'
                    : 'Processing track...'
              )}
            </div>
          </div>

          <div className="resource-bar-track" style={{ height: 8, borderRadius: 4, margin: '14px 0' }}>
            <div
              className="resource-bar-fill"
              style={{
                height: '100%',
                width: `${lyricsStatus.job.total_songs > 0 ? (lyricsStatus.job.current_index / lyricsStatus.job.total_songs) * 100 : 0}%`,
                background: 'var(--emerald)',
                borderRadius: 4,
                transition: 'width 0.4s ease'
              }}
            />
          </div>

          <div className="lyrics-counters-bar">
            <div className="counter-pill">
              <span className="counter-name">Skipped (Existing):</span>
              <span className="counter-val">{lyricsStatus.job.counts?.skipped_existing || 0}</span>
            </div>
            <div className="counter-pill">
              <span className="counter-name">Embedded Tags:</span>
              <span className="counter-val">{lyricsStatus.job.counts?.embedded || 0}</span>
            </div>
            <div className="counter-pill">
              <span className="counter-name">Online API:</span>
              <span className="counter-val" style={{ color: '#60A5FA' }}>{lyricsStatus.job.counts?.lrclib || 0}</span>
            </div>
            {lyricsStatus.job.counts?.remote_gpu > 0 && (
              <div className="counter-pill" style={{ borderColor: 'rgba(16, 185, 129, 0.4)', background: 'rgba(16, 185, 129, 0.1)' }}>
                <span className="counter-name">Remote GPU:</span>
                <span className="counter-val" style={{ color: '#34D399' }}>{lyricsStatus.job.counts?.remote_gpu || 0}</span>
              </div>
            )}
            <div className="counter-pill">
              <span className="counter-name">Local Whisper:</span>
              <span className="counter-val" style={{ color: '#C084FC' }}>{lyricsStatus.job.counts?.whisper || 0}</span>
            </div>
            <div className="counter-pill danger">
              <span className="counter-name">Failed:</span>
              <span className="counter-val">{lyricsStatus.job.counts?.failed || 0}</span>
            </div>
          </div>
        </div>
      ) : (
        lyricsStatus?.job?.last_processed && (
          <div className="last-processed-summary-box" style={{ marginBottom: 16 }}>
            <div className="last-processed-info">
              <span style={{ fontWeight: 700, color: 'var(--emerald)', textTransform: 'uppercase', fontSize: '11px' }}>
                ✓ Last Processed Song:
              </span>
              <span style={{ fontWeight: 700, color: 'var(--text)', fontSize: '13px' }}>
                {lyricsStatus.job.last_processed.title || lyricsStatus.job.last_processed.song}
              </span>
              {lyricsStatus.job.last_processed.artist && (
                <span style={{ color: 'var(--text-sub)' }}>
                  by {lyricsStatus.job.last_processed.artist}
                </span>
              )}
              <span className={`source-pill ${lyricsStatus.job.last_processed.source_type === 'api' ? 'lrclib' : lyricsStatus.job.last_processed.source_type === 'local_machine' ? 'whisper' : 'default'}`}>
                {lyricsStatus.job.last_processed.source_label || lyricsStatus.job.last_processed.source}
              </span>
            </div>
            <div style={{ color: 'var(--text-dim)', fontSize: '11px' }}>
              Completed in {lyricsStatus.job.last_processed.processing_time_sec}s · {lyricsStatus.job.last_processed.status?.toUpperCase()}
            </div>
          </div>
        )
      )}

      {/* Primary Lyrics Engine Controls */}
      <div className="lyrics-scope-primary-panel" style={{ marginBottom: 18 }}>
        <div className="lyrics-card">
          <div className="lyrics-card-header">
            <div>
              <div className="lyrics-card-title">
                <span>1. Generation scope &amp; targets</span>
              </div>
              <div className="lyrics-card-desc">
                Select which tracks to transcribe and whether to query online LRCLIB first.
              </div>
            </div>
          </div>

          <div>
            <label className="form-label" style={{ marginBottom: 6 }}>Target Selection</label>
            <div className="lyrics-segmented-tabs">
              <button
                type="button"
                className={`lyrics-segmented-tab ${lyricsConfig.scope === 'all' ? 'active' : ''}`}
                onClick={() => setLyricsConfig(c => ({ ...c, scope: 'all' }))}
                disabled={lyricsStatus?.job?.state === 'running'}
              >
                Entire Library
              </button>
              <button
                type="button"
                className={`lyrics-segmented-tab ${lyricsConfig.scope === 'playlist' ? 'active' : ''}`}
                onClick={() => setLyricsConfig(c => ({ ...c, scope: 'playlist' }))}
                disabled={lyricsStatus?.job?.state === 'running'}
              >
                Select Playlist
              </button>
              <button
                type="button"
                className={`lyrics-segmented-tab ${lyricsConfig.scope === 'song' ? 'active' : ''}`}
                onClick={() => setLyricsConfig(c => ({ ...c, scope: 'song' }))}
                disabled={lyricsStatus?.job?.state === 'running'}
              >
                Single Song
              </button>
            </div>
          </div>

          {lyricsConfig.scope === 'playlist' && (
            <div className="form-group" style={{ animation: 'fadeIn 0.2s ease' }}>
              <label className="form-label">Choose Playlist</label>
              <select
                className="form-input-text"
                value={lyricsConfig.playlist}
                onChange={e => setLyricsConfig(c => ({ ...c, playlist: e.target.value }))}
                disabled={lyricsStatus?.job?.state === 'running'}
              >
                <option value="">-- Choose a Playlist --</option>
                {availablePlaylists.map(pl => (
                  <option key={pl.name} value={pl.name}>
                    {pl.name} ({pl.count} {pl.count === 1 ? 'song' : 'songs'})
                  </option>
                ))}
              </select>
              <span className="field-hint">Generates lyrics only for tracks in this playlist</span>
            </div>
          )}

          {lyricsConfig.scope === 'song' && (
            <div className="form-group" style={{ animation: 'fadeIn 0.2s ease' }}>
              <label className="form-label">Choose Particular Song</label>
              <select
                className="form-input-text"
                value={lyricsConfig.song}
                onChange={e => setLyricsConfig(c => ({ ...c, song: e.target.value }))}
                disabled={lyricsStatus?.job?.state === 'running'}
              >
                <option value="">-- Choose a Song ({availableSongList.length} total) --</option>
                {availableSongList.map(s => (
                  <option key={s.path} value={s.path}>
                    {s.title} {s.playlist ? `(${s.playlist})` : ''} — {s.path}
                  </option>
                ))}
              </select>
              <span className="field-hint">Generates lyrics for this single chosen track</span>
            </div>
          )}

          <div className="form-group lyrics-api-group">
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span>LRCLIB API Matching</span>
              <span className={`lyrics-api-pill ${lyricsConfig.api ? 'on' : 'off'}`}>
                {lyricsConfig.api ? 'API ON' : 'API OFF'}
              </span>
            </label>
            <button
              type="button"
              className={`lyrics-api-button ${lyricsConfig.api ? 'active-api' : 'active-local'}`}
              onClick={() => setLyricsConfig(c => ({ ...c, api: !c.api }))}
              disabled={lyricsStatus?.job?.state === 'running'}
              title={lyricsConfig.api ? 'Online API enabled (LRCLIB first + Whisper fallback)' : 'Online API disabled (Whisper model only)'}
              data-testid="lyrics-api-toggle-button"
            >
              <div className="lyrics-api-btn-content">
                <div className="lyrics-api-btn-left">
                  <span className="lyrics-api-btn-icon"><GlobeIcon /></span>
                  <div className="lyrics-api-btn-titles">
                    <span className="lyrics-api-btn-main">LRCLIB API: {lyricsConfig.api ? 'ON' : 'OFF'}</span>
                    <span className="lyrics-api-btn-sub">
                      {lyricsConfig.api ? 'Online Sync + Local Model Fallback' : 'Direct AI Transcription (Whisper Model Only)'}
                    </span>
                  </div>
                </div>
                <div className={`lyrics-api-switch ${lyricsConfig.api ? 'checked' : ''}`}>
                  <div className="lyrics-api-switch-thumb" />
                </div>
              </div>
            </button>
            <span className="field-hint">
              {lyricsConfig.api
                ? 'Queries online LRCLIB database first; falls back to Whisper AI if missing.'
                : 'Bypasses internet database completely. Transcribes directly using Whisper AI.'}
            </span>
          </div>

          <div className="form-group">
            <label className="form-label">Batch Limit</label>
            <select
              className="form-input-text"
              value={lyricsConfig.limit}
              onChange={e => setLyricsConfig(c => ({ ...c, limit: parseInt(e.target.value, 10) }))}
              disabled={lyricsStatus?.job?.state === 'running' || lyricsConfig.scope === 'song'}
            >
              <option value="0">All Songs in Scope</option>
              <option value="5">Benchmark 5 Songs</option>
              <option value="10">Test 10 Songs</option>
              <option value="25">Test 25 Songs</option>
            </select>
            <span className="field-hint">Max songs processed per run</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
            <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: '12px' }}>
              <input
                type="checkbox"
                checked={lyricsConfig.force}
                onChange={e => setLyricsConfig(c => ({ ...c, force: e.target.checked }))}
                disabled={lyricsStatus?.job?.state === 'running'}
              />
              <span><strong>Force regenerate existing .lrc files</strong></span>
            </label>
            <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: '12px' }}>
              <input
                type="checkbox"
                checked={lyricsConfig.demucs}
                onChange={e => setLyricsConfig(c => ({ ...c, demucs: e.target.checked }))}
                disabled={lyricsStatus?.job?.state === 'running'}
              />
              <span>HTDemucs Vocal Separation (Isolate vocals before Whisper)</span>
            </label>
          </div>
        </div>
      </div>

      {/* 3. Real-Time Telemetry KPI Cards & Connected PC */}
      <details className="admin-disclosure lyrics-telemetry-disclosure">
        <summary className="admin-disclosure-summary" data-testid="disclosure-lyrics-telemetry">
          <div className="admin-disclosure-title">
            <ActivityIcon />
            <span>Hardware Telemetry &amp; Connected PC Monitor</span>
          </div>
          <span className="admin-disclosure-badge">Host &amp; Connected PC Metrics ▾</span>
        </summary>
        <div className="admin-disclosure-content">
          <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', marginTop: 14 }}>
            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Host CPU Utilization</span>
                <ActivityIcon />
              </div>
              <div className="kpi-value">
                {lyricsStatus?.resources?.host_cpu_percent !== undefined
                  ? `${lyricsStatus.resources.host_cpu_percent.toFixed(1)}%`
                  : '—'}
              </div>
              <div className="kpi-subtext">
                {lyricsStatus?.resources?.cpu_count || 4} Cores Pinning Engine
              </div>
              {Array.isArray(lyricsStatus?.resources?.per_core_percent) && (
                <div className="per-core-grid" title="Per-Core Load" style={{ marginTop: 8 }}>
                  {lyricsStatus.resources.per_core_percent.map((pct, idx) => (
                    <div key={idx} className="core-bar-wrapper">
                      <span className="core-label">C{idx}</span>
                      <div className="core-bar-track">
                        <div
                          className="core-bar-fill"
                          style={{
                            width: `${Math.min(100, Math.max(0, pct))}%`,
                            background: pct > 80 ? '#EF4444' : pct > 50 ? '#F59E0B' : 'var(--emerald)'
                          }}
                        />
                      </div>
                      <span className="core-pct">{Math.round(pct)}%</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Host Memory (RAM)</span>
                <DeviceIcon />
              </div>
              <div className="kpi-value">
                {lyricsStatus?.resources?.host_ram_used_mb !== undefined
                  ? `${(lyricsStatus.resources.host_ram_used_mb / 1024).toFixed(2)} GB`
                  : '—'}
              </div>
              <div className="kpi-subtext">
                of {lyricsStatus?.resources?.host_ram_total_mb ? `${(lyricsStatus.resources.host_ram_total_mb / 1024).toFixed(1)} GB Total (${lyricsStatus.resources.host_ram_percent?.toFixed(0)}%)` : '—'}
              </div>
              <div className="resource-bar-track" style={{ marginTop: 8 }}>
                <div
                  className="resource-bar-fill"
                  style={{
                    width: `${Math.min(100, lyricsStatus?.resources?.host_ram_percent || 0)}%`,
                    background: (lyricsStatus?.resources?.host_ram_percent || 0) > 85 ? '#EF4444' : 'var(--emerald)'
                  }}
                />
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Remote PC GPU Node</span>
                <ActivityIcon />
              </div>
              <div className="kpi-value" style={{ fontSize: '1.2rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {lyricsConfig.remote_whisper_enabled
                  ? (remoteGpuTestResult?.gpu_name || 'NVIDIA CUDA')
                  : 'Offload Disabled'}
              </div>
              <div className="kpi-subtext">
                {lyricsConfig.remote_whisper_enabled
                  ? (remoteGpuTestResult?.online
                      ? `${remoteGpuTestResult.total_vram_mb} MB VRAM · Latency: ${remoteGpuTestResult.latency_ms}ms`
                      : lyricsConfig.remote_whisper_url ? 'Configured (Click Ping Node)' : 'Enter PC URL below')
                  : 'Preserves server CPU by offloading AI to PC'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-header">
                <span className="kpi-label">Catalog Coverage</span>
                <MusicIcon />
              </div>
              <div className="kpi-value">
                {lyricsStatus?.job?.current_index !== undefined && lyricsStatus?.job?.total_songs
                  ? `${lyricsStatus.job.current_index} / ${lyricsStatus.job.total_songs}`
                  : `${lyricsLogs.filter(l => l.status === 'success' || l.source).length} Processed`}
              </div>
              <div className="kpi-subtext">
                {lyricsStatus?.job?.eta_seconds ? `ETA: ${formatDuration(lyricsStatus.job.eta_seconds)}` : 'Ready for batch runs'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 16, marginBottom: 8 }}>
            <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--emerald)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>Connected PC node telemetry {lyricsConfig.remote_whisper_url ? `(${lyricsConfig.remote_whisper_url})` : '(Local IP Not Connected)'}</span>
              {connectedPcStats?.online ? (
                <span className="badge-pill online" style={{ fontSize: '9px', padding: '1px 6px', background: 'rgba(16, 185, 129, 0.15)', color: 'var(--emerald)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: 10 }}>
                  LIVE SYNC
                </span>
              ) : lyricsConfig.remote_whisper_url ? (
                <span className="badge-pill offline" style={{ fontSize: '9px', padding: '1px 6px', background: 'rgba(239, 68, 68, 0.15)', color: 'var(--red)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: 10 }}>
                  STANDBY
                </span>
              ) : null}
            </div>
            {lyricsConfig.remote_whisper_url && (
              <button
                type="button"
                className="btn-sync-refresh"
                onClick={() => fetchConnectedPcTelemetry()}
                disabled={connectedPcLoading}
                title="Click to refresh connected PC specs and live telemetry"
                style={{ background: 'transparent', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', fontSize: '11px', display: 'flex', alignItems: 'center', gap: 4 }}
              >
                <span style={{ display: 'inline-block', transform: connectedPcLoading ? 'rotate(180deg)' : 'none', transition: 'transform 0.4s ease' }}><RefreshIcon /></span>
                <span>{connectedPcLoading ? 'Refreshing…' : 'Refresh Specs'}</span>
              </button>
            )}
          </div>

          <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', marginTop: 0 }}>
            <div className="kpi-card" data-testid="connected-pc-cpu-card">
              <div className="kpi-header">
                <span className="kpi-label">Connected PC CPU</span>
                <ActivityIcon />
              </div>
              <div className="kpi-value">
                {connectedPcStats?.cpu?.percent !== undefined
                  ? `${connectedPcStats.cpu.percent.toFixed(1)}%`
                  : '—'}
              </div>
              <div className="kpi-subtext">
                {detectedCores} Cores ({detectedCpuModel}) · Pinning {lyricsConfig.pc_cpu_threads} Threads
              </div>
              <div className="resource-bar-track" style={{ marginTop: 8 }}>
                <div
                  className="resource-bar-fill"
                  style={{
                    width: `${Math.min(100, Math.max(0, connectedPcStats?.cpu?.percent || 0))}%`,
                    background: (connectedPcStats?.cpu?.percent || 0) > 85 ? '#EF4444' : (connectedPcStats?.cpu?.percent || 0) > 60 ? '#F59E0B' : 'var(--emerald)'
                  }}
                />
              </div>
            </div>

            <div className="kpi-card" data-testid="connected-pc-ram-card">
              <div className="kpi-header">
                <span className="kpi-label">Connected PC Memory (RAM)</span>
                <DeviceIcon />
              </div>
              <div className="kpi-value">
                {connectedPcStats?.ram?.used_mb !== undefined
                  ? `${(connectedPcStats.ram.used_mb / 1024).toFixed(2)} GB`
                  : '—'}
              </div>
              <div className="kpi-subtext">
                of {connectedPcStats?.ram?.total_mb ? `${(connectedPcStats.ram.total_mb / 1024).toFixed(1)} GB Total (${connectedPcStats.ram.percent?.toFixed(0) || 0}%)` : `${(detectedRamMb / 1024).toFixed(1)} GB Total`} · Cap: ${(lyricsConfig.pc_max_ram_mb / 1024).toFixed(1)} GB
              </div>
              <div className="resource-bar-track" style={{ marginTop: 8 }}>
                <div
                  className="resource-bar-fill"
                  style={{
                    width: `${Math.min(100, connectedPcStats?.ram?.percent || 0)}%`,
                    background: (connectedPcStats?.ram?.percent || 0) > 85 ? '#EF4444' : 'var(--emerald)'
                  }}
                />
              </div>
            </div>

            <div className="kpi-card" data-testid="connected-pc-gpu-card">
              <div className="kpi-header">
                <span className="kpi-label">Connected PC GPU &amp; VRAM</span>
                <DeviceIcon />
              </div>
              <div className="kpi-value" style={{ fontSize: '1.2rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {detectedGpuName}
              </div>
              <div className="kpi-subtext">
                {((connectedPcStats?.gpu?.used_vram_mb ?? connectedPcStats?.used_vram_mb) !== undefined && (connectedPcStats?.gpu?.total_vram_mb || connectedPcStats?.total_vram_mb))
                  ? `${connectedPcStats?.gpu?.used_vram_mb ?? connectedPcStats?.used_vram_mb} / ${connectedPcStats?.gpu?.total_vram_mb || connectedPcStats?.total_vram_mb} MB VRAM (${connectedPcStats?.gpu?.gpu_util_pct ?? connectedPcStats?.gpu_util_pct ?? 0}% Load · ${lyricsConfig.pc_compute_type})`
                  : (remoteGpuTestResult?.online
                      ? `${remoteGpuTestResult.total_vram_mb} MB VRAM · Latency: ${remoteGpuTestResult.latency_ms}ms`
                      : lyricsConfig.remote_whisper_url ? 'Configured (Click Ping Node)' : 'Enter PC URL below')}
              </div>
              <div className="resource-bar-track" style={{ marginTop: 8 }}>
                <div
                  className="resource-bar-fill"
                  style={{
                    width: `${(connectedPcStats?.gpu?.total_vram_mb || connectedPcStats?.total_vram_mb) ? Math.min(100, (((connectedPcStats?.gpu?.used_vram_mb ?? connectedPcStats?.used_vram_mb) || 0) / (connectedPcStats?.gpu?.total_vram_mb || connectedPcStats?.total_vram_mb)) * 100) : (remoteGpuTestResult?.online ? 10 : 0)}%`,
                    background: '#8B5CF6'
                  }}
                />
              </div>
            </div>

            <div className="kpi-card" data-testid="connected-pc-eta-card">
              <div className="kpi-header">
                <span className="kpi-label">Batch ETA &amp; Throughput</span>
                <MusicIcon />
              </div>
              <div className="kpi-value">
                {lyricsStatus?.job?.state === 'running' && lyricsStatus?.job?.eta_seconds
                  ? `ETA: ${formatDuration(lyricsStatus.job.eta_seconds)}`
                  : `~${connectedPcStats?.throughput?.avg_sec_per_song || 3.5}s / song`}
              </div>
              <div className="kpi-subtext">
                {lyricsStatus?.job?.state === 'running'
                  ? `Throughput: ~${connectedPcStats?.throughput?.songs_per_min || 17.1} songs/min · ${lyricsStatus.job.current_index || 0}/${lyricsStatus.job.total_songs || 0} Songs`
                  : `Throughput: ~${connectedPcStats?.throughput?.songs_per_min || 17.1} songs/min (CUDA Accelerated)`}
              </div>
              <div className="resource-bar-track" style={{ marginTop: 8 }}>
                <div
                  className="resource-bar-fill"
                  style={{
                    width: `${lyricsStatus?.job?.total_songs ? Math.min(100, ((lyricsStatus.job.current_index || 0) / lyricsStatus.job.total_songs) * 100) : 100}%`,
                    background: 'var(--emerald)'
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </details>

      {/* 4. Advanced Workstation Settings & Hardware Safeguards */}
      <details className="admin-disclosure lyrics-config-disclosure">
        <summary className="admin-disclosure-summary" data-testid="disclosure-lyrics-config">
          <div className="admin-disclosure-title">
            <LyricsDocIcon />
            <span>Advanced Workstation Settings &amp; Hardware Safeguards</span>
          </div>
          <span className="admin-disclosure-badge">Remote GPU, Models &amp; Limits ▾</span>
        </summary>
        <div className="admin-disclosure-content">
          <div className="lyrics-workstation-layout" style={{ marginTop: 18 }}>
            <div className="lyrics-card">
              <div className="lyrics-card-header">
                <div>
                  <div className="lyrics-card-title">
                    <span>2. Remote PC GPU node (NVIDIA CUDA)</span>
                  </div>
                  <div className="lyrics-card-desc">
                    Offload AI to your laptop/PC GPU in RAM. Manage model delivery, hardware caps, and purge remotely.
                  </div>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: '12px', fontWeight: 700, flexShrink: 0 }}>
                  <input
                    type="checkbox"
                    checked={lyricsConfig.remote_whisper_enabled}
                    onChange={e => setLyricsConfig(c => ({ ...c, remote_whisper_enabled: e.target.checked }))}
                    disabled={lyricsStatus?.job?.state === 'running'}
                  />
                  <span>Enable Offload</span>
                </label>
              </div>

              {lyricsConfig.remote_whisper_enabled ? (
                <>
                  <div>
                    <label className="form-label">PC / Laptop Whisper API URL</label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="text"
                        className="form-input-text"
                        placeholder="e.g. http://192.168.1.50:8000"
                        value={lyricsConfig.remote_whisper_url}
                        onChange={e => setLyricsConfig(c => ({ ...c, remote_whisper_url: e.target.value }))}
                        disabled={lyricsStatus?.job?.state === 'running'}
                        style={{ flex: 1, fontSize: '12px' }}
                      />
                      <button
                        type="button"
                        className="admin-nav-btn"
                        onClick={handleTestRemoteGpu}
                        disabled={remoteGpuTestLoading || !lyricsConfig.remote_whisper_url}
                        style={{ padding: '6px 12px', fontSize: '11.5px', whiteSpace: 'nowrap' }}
                      >
                        {remoteGpuTestLoading ? 'Pinging…' : 'Ping node'}
                      </button>
                    </div>
                  </div>

                  {remoteGpuTestResult && (
                    <div style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      fontSize: '11px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      background: remoteGpuTestResult.online ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)',
                      border: remoteGpuTestResult.online ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(239, 68, 68, 0.3)',
                      color: remoteGpuTestResult.online ? '#34D399' : '#FCA5A5'
                    }}>
                      <span className={`status-dot ${remoteGpuTestResult.online ? 'online' : 'offline'}`} />
                      {remoteGpuTestResult.online ? (
                        <div style={{ flex: 1 }}>
                          <strong>Online &amp; Ready:</strong> {remoteGpuTestResult.gpu_name} ({remoteGpuTestResult.has_cuda ? 'CUDA' : 'CPU'}, {remoteGpuTestResult.total_vram_mb} MB VRAM, Latency: {remoteGpuTestResult.latency_ms}ms)
                        </div>
                      ) : (
                        <div style={{ flex: 1 }}>
                          <strong>Unreachable:</strong> {remoteGpuTestResult.error} — Ensure <code>server.py</code> is running on your PC.
                        </div>
                      )}
                    </div>
                  )}

                  {nodeOpStatus && (
                    <div style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      fontSize: '11.5px',
                      background: nodeOpStatus.type === 'success' ? 'rgba(16, 185, 129, 0.12)' : nodeOpStatus.type === 'error' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(99, 102, 241, 0.12)',
                      border: '1px solid var(--border)',
                    }}>
                      {nodeOpStatus.msg}
                    </div>
                  )}

                  <div>
                    <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-sub)', textTransform: 'uppercase', marginBottom: 6 }}>
                      Remote PC hardware safeguards &amp; throttling
                    </div>

                    <div className="pc-specs-banner" data-testid="detected-pc-specs-banner" style={{
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      padding: '10px 14px',
                      marginBottom: 12,
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                      gap: 12
                    }}>
                      <div>
                        <span style={{ fontSize: '10px', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700 }}>
                          Detected CPU
                        </span>
                        <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text)', marginTop: 2 }}>
                          {detectedCpuModel}
                        </div>
                        <div style={{ fontSize: '10.5px', color: 'var(--emerald)' }}>
                          {detectedCores} Logical Threads Available
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '10px', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700 }}>
                          System RAM
                        </span>
                        <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text)', marginTop: 2 }}>
                          {(detectedRamMb / 1024).toFixed(1)} GB Physical RAM
                        </div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-sub)' }}>
                          Volatile RAM-Disk Ready
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '10px', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700 }}>
                          GPU Acceleration
                        </span>
                        <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text)', marginTop: 2 }}>
                          {detectedGpuName}
                        </div>
                        <div style={{ fontSize: '10.5px', color: 'var(--emerald)' }}>
                          {remoteGpuTestResult?.total_vram_mb || connectedPcStats?.gpu?.total_vram_mb || 0} MB VRAM ({remoteGpuTestResult?.has_cuda ? 'CUDA' : 'CPU'})
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '10px', color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700 }}>
                          Platform / OS
                        </span>
                        <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text)', marginTop: 2 }}>
                          {connectedPcStats?.specs?.os || 'Connected PC'}
                        </div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-sub)' }}>
                          {remoteGpuTestResult?.online ? `Latency: ${remoteGpuTestResult.latency_ms || 0}ms` : 'Standby'}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '10.5px', color: 'var(--text-dim)', marginRight: 4, fontWeight: 700 }}>
                        Spec Presets:
                      </span>
                      <button
                        type="button"
                        className="preset-pill-btn"
                        onClick={() => setLyricsConfig(c => ({
                          ...c,
                          pc_cpu_threads: Math.max(1, Math.round(detectedCores * 0.25)),
                          pc_max_ram_mb: Math.max(1024, Math.round(detectedRamMb * 0.25)),
                          pc_cooldown_sec: 1.0
                        }))}
                        style={{ fontSize: '10.5px', padding: '3px 8px', borderRadius: 6, background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text)', cursor: 'pointer' }}
                      >
                        Quiet (25% Specs)
                      </button>
                      <button
                        type="button"
                        className="preset-pill-btn"
                        onClick={() => setLyricsConfig(c => ({
                          ...c,
                          pc_cpu_threads: Math.max(2, Math.round(detectedCores * 0.50)),
                          pc_max_ram_mb: Math.max(2048, Math.round(detectedRamMb * 0.50)),
                          pc_cooldown_sec: 0.5
                        }))}
                        style={{ fontSize: '10.5px', padding: '3px 8px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.3)', color: 'var(--emerald)', cursor: 'pointer' }}
                      >
                        Balanced (50% Specs)
                      </button>
                      <button
                        type="button"
                        className="preset-pill-btn"
                        onClick={() => setLyricsConfig(c => ({
                          ...c,
                          pc_cpu_threads: Math.max(4, Math.round(detectedCores * 0.85)),
                          pc_max_ram_mb: Math.max(4096, Math.round(detectedRamMb * 0.75)),
                          pc_cooldown_sec: 0.0
                        }))}
                        style={{ fontSize: '10.5px', padding: '3px 8px', borderRadius: 6, background: 'rgba(139, 92, 246, 0.15)', border: '1px solid rgba(139, 92, 246, 0.35)', color: '#C084FC', cursor: 'pointer' }}
                      >
                        Turbo (85% Specs)
                      </button>
                    </div>

                    <div className="lyrics-safeguards-grid">
                      <div>
                        <label className="form-label" style={{ fontSize: '10.5px' }}>
                          CPU Threads: <strong>{lyricsConfig.pc_cpu_threads}</strong> of {detectedCores} ({Math.round((lyricsConfig.pc_cpu_threads / detectedCores) * 100)}%)
                        </label>
                        <input
                          type="range"
                          min="1"
                          max={Math.max(4, detectedCores)}
                          value={lyricsConfig.pc_cpu_threads}
                          onChange={e => setLyricsConfig(c => ({ ...c, pc_cpu_threads: parseInt(e.target.value, 10) || 1 }))}
                          style={{ width: '100%', accentColor: '#3b82f6' }}
                          data-testid="remote-pc-threads-slider"
                        />
                      </div>
                      <div>
                        <label className="form-label" style={{ fontSize: '10.5px' }}>
                          RAM Cap: <strong>{(lyricsConfig.pc_max_ram_mb / 1024).toFixed(1)} GB</strong> of {(detectedRamMb / 1024).toFixed(1)} GB ({Math.round((lyricsConfig.pc_max_ram_mb / detectedRamMb) * 100)}%)
                        </label>
                        <input
                          type="range"
                          min="512"
                          max={Math.max(4096, detectedRamMb)}
                          step="512"
                          value={lyricsConfig.pc_max_ram_mb}
                          onChange={e => setLyricsConfig(c => ({ ...c, pc_max_ram_mb: parseInt(e.target.value, 10) || 4096 }))}
                          style={{ width: '100%', accentColor: 'var(--emerald)' }}
                          data-testid="remote-pc-ram-slider"
                        />
                      </div>
                      <div>
                        <label className="form-label" style={{ fontSize: '10.5px' }}>GPU Cooldown</label>
                        <select
                          className="form-input-text"
                          value={lyricsConfig.pc_cooldown_sec}
                          onChange={e => setLyricsConfig(c => ({ ...c, pc_cooldown_sec: parseFloat(e.target.value) || 0 }))}
                          style={{ padding: '4px 6px', fontSize: '11px' }}
                        >
                          <option value="0">0.0s (Full Speed)</option>
                          <option value="0.25">0.25s Pause</option>
                          <option value="0.5">0.5s (Balanced)</option>
                          <option value="1.0">1.0s (Quiet Fans)</option>
                          <option value="2.0">2.0s (Cool)</option>
                        </select>
                      </div>
                      <div>
                        <label className="form-label" style={{ fontSize: '10.5px' }}>Precision</label>
                        <select
                          className="form-input-text"
                          value={lyricsConfig.pc_compute_type}
                          onChange={e => setLyricsConfig(c => ({ ...c, pc_compute_type: e.target.value }))}
                          style={{ padding: '4px 6px', fontSize: '11px' }}
                        >
                          <option value="auto">auto (Optimal)</option>
                          <option value="float16">float16 (Fastest CUDA)</option>
                          <option value="int8_float16">int8_float16 (-50% VRAM)</option>
                          <option value="int8">int8 (Low Memory)</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-sub)', textTransform: 'uppercase', marginBottom: 6 }}>
                      Remote node operations (control local PC from server)
                    </div>
                    <div className="lyrics-quick-actions-bar">
                      <button type="button" className="lyrics-action-btn prime" onClick={handleRemotePrime} disabled={lyricsActionLoading || !lyricsConfig.remote_whisper_url}>
                        Prime model to RAM
                      </button>
                      <button type="button" className="lyrics-action-btn purge" onClick={handleRemotePurge} disabled={lyricsActionLoading || !lyricsConfig.remote_whisper_url}>
                        Purge remote RAM
                      </button>
                      <button type="button" className="lyrics-action-btn sync" onClick={handleSyncRemoteSettings} disabled={lyricsActionLoading || !lyricsConfig.remote_whisper_url}>
                        Save PC safeguards
                      </button>
                    </div>
                  </div>

                  <div style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    background: lyricsConfig.only_remote_gpu ? 'rgba(99, 102, 241, 0.12)' : 'rgba(255, 255, 255, 0.02)',
                    border: lyricsConfig.only_remote_gpu ? '1px solid rgba(99, 102, 241, 0.35)' : '1px solid var(--border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '11.5px', color: 'var(--text)' }}>
                        Exclusive GPU mode (0% server CPU fallback)
                      </div>
                      <div style={{ fontSize: '10px', color: 'var(--text-dim)', marginTop: 2 }}>
                        Never runs heavy AI models on this server. If PC GPU is offline, skips AI to protect server.
                      </div>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', flexShrink: 0 }}>
                      <input
                        type="checkbox"
                        checked={lyricsConfig.only_remote_gpu}
                        onChange={e => setLyricsConfig(c => ({ ...c, only_remote_gpu: e.target.checked }))}
                        disabled={lyricsStatus?.job?.state === 'running'}
                        style={{ width: 15, height: 15, accentColor: '#6366f1', cursor: 'pointer' }}
                      />
                    </label>
                  </div>
                </>
              ) : (
                <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-dim)', fontSize: '12px' }}>
                  <IdleIcon size={28} />
                  <div>Remote GPU Offload is currently disabled.</div>
                  <div style={{ fontSize: '11px', marginTop: 4 }}>
                    Enable offload to accelerate transcription 5x–15x on your NVIDIA PC and keep server CPU at 0%.
                  </div>
                </div>
              )}
            </div>

            <div className="lyrics-card">
              <div className="lyrics-card-header">
                <div>
                  <div className="lyrics-card-title">
                    <span>3. Server fallback governance</span>
                  </div>
                  <div className="lyrics-card-desc">
                    Resource pinning and language rules if running locally on server CPU.
                  </div>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Language Detection</label>
                <select
                  className="form-input-text"
                  value={lyricsConfig.language}
                  onChange={e => setLyricsConfig(c => ({ ...c, language: e.target.value }))}
                  disabled={lyricsStatus?.job?.state === 'running'}
                >
                  <option value="auto">Auto-detect (Multilingual Hindi/English/Punjabi)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="en">English (en)</option>
                  <option value="pa">Punjabi (pa)</option>
                  <option value="kn">Kannada (kn)</option>
                  <option value="ta">Tamil (ta)</option>
                  <option value="te">Telugu (te)</option>
                </select>
                <span className="field-hint">Audio vocal language detection model</span>
              </div>

              <div className="form-group">
                <label className="form-label">Server CPU Cores Cap</label>
                <input
                  type="number"
                  min="1"
                  max={lyricsStatus?.resources?.cpu_count || 8}
                  className="form-input-text"
                  value={lyricsConfig.cores}
                  onChange={e => setLyricsConfig(c => ({ ...c, cores: parseInt(e.target.value, 10) || 1 }))}
                  disabled={lyricsStatus?.job?.state === 'running'}
                />
                <span className="field-hint">Worker OS affinity cap (prevents CPU lockup)</span>
              </div>

              <div className="form-group">
                <label className="form-label">Server Max RAM Limit (MB)</label>
                <input
                  type="number"
                  min="512"
                  step="256"
                  className="form-input-text"
                  value={lyricsConfig.max_ram_mb}
                  onChange={e => setLyricsConfig(c => ({ ...c, max_ram_mb: parseInt(e.target.value, 10) || 2048 }))}
                  disabled={lyricsStatus?.job?.state === 'running'}
                />
                <span className="field-hint">Watchdog GC memory ceiling</span>
              </div>

              <div className="form-group">
                <label className="form-label">Server Fallback Whisper Model</label>
                <select
                  className="form-input-text"
                  value={lyricsConfig.model}
                  onChange={e => setLyricsConfig(c => ({ ...c, model: e.target.value }))}
                  disabled={lyricsStatus?.job?.state === 'running'}
                >
                  <option value="small">Small (int8, ~460MB - Recommended CPU)</option>
                  <option value="medium">Medium (int8, ~1.5GB - Highest Accuracy)</option>
                  <option value="base">Base (int8, ~140MB - Fast)</option>
                  <option value="tiny">Tiny (int8, ~75MB - Ultra Fast)</option>
                </select>
                <span className="field-hint">Model used if GPU offload is disabled or offline</span>
              </div>
            </div>
          </div>
        </div>
      </details>

      {/* 5. Lyrics Audit Log Table */}
      <details className="admin-disclosure lyrics-logs-disclosure">
        <summary className="admin-disclosure-summary" data-testid="disclosure-lyrics-logs">
          <div className="admin-disclosure-title">
            <span>Lyrics audit &amp; history logs</span>
          </div>
          <span className="admin-disclosure-badge">Waterfall Results &amp; History ▾</span>
        </summary>
        <div className="admin-disclosure-content">
          <div className="admin-panel lyrics-audit-panel">
            <div className="admin-panel-header lyrics-audit-header">
              <div>
                <div className="admin-panel-title">Lyrics Audit &amp; History Logs</div>
                <div style={{ fontSize: '12px', color: 'var(--text-sub)', marginTop: 4 }}>
                  Real-time waterfall results from embedded tags, LRCLIB, and Whisper int8 transcription.
                </div>
              </div>
              <div className="lyrics-audit-controls">
                <input
                  type="text"
                  placeholder="Search song, artist, source…"
                  className="form-input-text"
                  style={{ width: 190, padding: '5px 10px', fontSize: '11px' }}
                  value={lyricsLogSearch}
                  onChange={e => setLyricsLogSearch(e.target.value)}
                />
                <select
                  className="form-input-text"
                  style={{ width: 120, padding: '5px 10px', fontSize: '11px' }}
                  value={lyricsLogFilter}
                  onChange={e => setLyricsLogFilter(e.target.value)}
                >
                  <option value="all">All Sources</option>
                  <option value="lrclib">LRCLIB API</option>
                  <option value="remote_gpu">Remote GPU API</option>
                  <option value="whisper">Whisper AI</option>
                  <option value="embedded">Embedded Tags</option>
                  <option value="failed">Failed Only</option>
                </select>
                <button
                  className="admin-nav-btn"
                  onClick={fetchLyricsLogs}
                  title="Refresh logs"
                  disabled={lyricsLogsLoading}
                  style={{ padding: '5px 10px', fontSize: '11px' }}
                >
                  <RefreshIcon />
                </button>
              </div>
            </div>

            {lyricsLogsLoading && lyricsLogs.length === 0 ? (
              <div className="loading-state" style={{ padding: 36 }}><div className="spinner" /><p>Loading audit records…</p></div>
            ) : lyricsLogs.length === 0 ? (
              <div className="empty-state" style={{ padding: 36 }}>
                <LyricsDocIcon width={44} height={44} />
                <h3 style={{ marginTop: 10, fontSize: '14px' }}>No Lyrics Generation Logs Yet</h3>
                <p style={{ fontSize: '12px' }}>Start lyrics caption generation or retry a song to see audit rows here.</p>
              </div>
            ) : (
              <div className="lyrics-audit-table-wrap">
                <table className="lyrics-audit-table">
                  <thead>
                    <tr>
                      <th style={{ width: '13%' }}>Time</th>
                      <th style={{ width: '38%' }}>Track / Audio File</th>
                      <th style={{ width: '10%' }}>Source</th>
                      <th style={{ width: '8%' }}>Duration</th>
                      <th style={{ width: '8%' }}>Proc Time</th>
                      <th style={{ width: '9%' }}>Status</th>
                      <th style={{ width: '14%', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lyricsLogs
                      .filter(row => {
                        if (lyricsLogFilter === 'failed') return row.status === 'failed'
                        if (lyricsLogFilter !== 'all') return row.source?.includes(lyricsLogFilter)
                        return true
                      })
                      .filter(row => {
                        if (!lyricsLogSearch.trim()) return true
                        const q = lyricsLogSearch.toLowerCase()
                        return (
                          (row.filepath || '').toLowerCase().includes(q) ||
                          (row.title || '').toLowerCase().includes(q) ||
                          (row.artist || '').toLowerCase().includes(q) ||
                          (row.source || '').toLowerCase().includes(q)
                        )
                      })
                      .slice(0, 100)
                      .map((row, idx) => {
                        const isSuccess = row.status === 'success' || (!row.error && row.source)
                        const srcClass = row.source === 'lrclib' ? 'lrclib' : row.source?.startsWith('whisper') ? 'whisper' : row.source === 'embedded' ? 'embedded' : 'default'
                        const cleanStr = (s) => {
                          if (!s) return ''
                          let str = String(s).trim()
                          if ((str.startsWith("['") && str.endsWith("']")) || (str.startsWith('["') && str.endsWith('"]'))) {
                            str = str.slice(2, -2)
                          }
                          return str.trim()
                        }
                        const rawTitle = cleanStr(row.title)
                        const rawArtist = cleanStr(row.artist)
                        const songTitle = rawTitle || row.filepath?.split('/').pop()?.replace(/\.[^/.]+$/, '') || 'Untitled'

                        return (
                          <tr key={idx} data-testid={`lyrics-log-row-${idx}`}>
                            <td className="lyrics-time-col" title={formatTimestamp(row.timestamp, effectiveTz)}>
                              {row.timestamp ? formatTimestamp(row.timestamp, effectiveTz) : '—'}
                            </td>
                            <td className="lyrics-track-col">
                              <div className="lyrics-track-main">
                                <div className="lyrics-track-title-row">
                                  <span className="lyrics-audio-icon"><MusicIcon /></span>
                                  <span className="lyrics-track-title-text" title={songTitle}>{songTitle}</span>
                                  {rawArtist && <span className="lyrics-track-artist-text">by {rawArtist}</span>}
                                </div>
                                <div className="lyrics-track-path-text" title={row.filepath}>{row.filepath}</div>
                                {row.error && <div className="lyrics-track-error-text">{row.error}</div>}
                              </div>
                            </td>
                            <td>
                              <span className={`source-pill ${srcClass}`}>{row.source || 'None'}</span>
                            </td>
                            <td className="lyrics-meta-col">{formatDuration(row.duration_sec)}</td>
                            <td className="lyrics-meta-col">{row.processing_time_sec ? `${Number(row.processing_time_sec).toFixed(1)}s` : '—'}</td>
                            <td>
                              <span className={`status-pill ${isSuccess ? 'success' : 'failed'}`}>
                                {isSuccess ? 'SUCCESS' : 'FAILED'}
                              </span>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div className="lyrics-action-btns">
                                <button className="lyrics-action-btn" onClick={() => handleRetrySong(row.filepath, false)} disabled={lyricsStatus?.job?.state === 'running'}>
                                  Retry
                                </button>
                                <button className="lyrics-action-btn demucs" onClick={() => handleRetrySong(row.filepath, true)} disabled={lyricsStatus?.job?.state === 'running'}>
                                  +Demucs
                                </button>
                                <button className="lyrics-action-btn edit" onClick={() => handleOpenEditLyrics(row.filepath)}>
                                  Edit
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </details>
    </div>
  )
}
