import React from 'react'
import { GlobeIcon, DeviceIcon } from './AdminUtils.jsx'

export default function AdminModals({
  // User modal
  showUserModal,
  setShowUserModal,
  isEditingUser,
  formUsername,
  setFormUsername,
  formPassword,
  setFormPassword,
  formRole,
  setFormRole,
  formAllowedAll,
  setFormAllowedAll,
  formAllowedPlaylists,
  playlistNames,
  handlePlaylistCheckbox,
  handleSaveUser,
  // Lyrics edit modal
  lyricsEditModal,
  setLyricsEditModal,
  handleSaveLyrics,
  // Remote model modal
  remoteModelModalOpen,
  setRemoteModelModalOpen,
  lyricsConfig,
  setLyricsConfig,
  lyricsActionLoading,
  handleStartLyricsWorker,
  // Classify folder modal
  classifyModal,
  setClassifyModal,
  artists,
  handleSaveClassification,
  // Add artist modal
  artistModal,
  setArtistModal,
  handleCreateArtist,
  // Delete playlist modal
  deletePlaylistDialog,
  setDeletePlaylistDialog,
  handleConfirmDeletePlaylist,
  // Access modal
  accessModal,
  setAccessModal,
  handleGrantUserAccess,
  handleRevokeUserAccess,
}) {
  return (
    <>
      {/* Add/Edit User Modal */}
      {showUserModal && (
        <div
          className="admin-modal-backdrop"
          onClick={() => setShowUserModal(false)}
          data-testid="user-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="user-modal-title"
        >
          <div className="admin-modal" onClick={e => e.stopPropagation()}>
            <h3 id="user-modal-title" className="modal-title">{isEditingUser ? `Edit User: ${formUsername}` : 'Create New User Account'}</h3>

            <form onSubmit={handleSaveUser}>
              <div className="form-row">
                <label className="form-label">Username</label>
                <input
                  type="text"
                  className="form-input-text"
                  placeholder="e.g. music_lover"
                  disabled={isEditingUser}
                  value={formUsername}
                  onChange={e => setFormUsername(e.target.value)}
                  required
                  data-testid="input-username"
                />
              </div>

              <div className="form-row">
                <label className="form-label">
                  {isEditingUser ? 'Password (Leave blank to keep unchanged)' : 'Password'}
                </label>
                <input
                  type="password"
                  className="form-input-text"
                  placeholder="••••••••"
                  value={formPassword}
                  onChange={e => setFormPassword(e.target.value)}
                  required={!isEditingUser}
                  data-testid="input-password"
                />
              </div>

              <div className="form-row">
                <label className="form-label">Account Role</label>
                <div style={{ display: 'flex', gap: 16 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '12px', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="userRole"
                      checked={formRole === 'user'}
                      onChange={() => setFormRole('user')}
                    />
                    <span>Regular User</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '12px', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="userRole"
                      checked={formRole === 'admin'}
                      onChange={() => setFormRole('admin')}
                    />
                    <span>Administrator</span>
                  </label>
                </div>
              </div>

              <div className="form-row">
                <label className="form-label">Playlist Access Permissions</label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '12px', marginBottom: 10, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={formAllowedAll}
                    onChange={e => setFormAllowedAll(e.target.checked)}
                  />
                  <strong>Grant access to all playlists (*)</strong>
                </label>

                {!formAllowedAll && (
                  <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 12, maxHeight: 160, overflowY: 'auto' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 8 }}>
                      {playlistNames.map(pl => (
                        <label key={pl} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '11px', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={formAllowedPlaylists.includes(pl)}
                            onChange={() => handlePlaylistCheckbox(pl)}
                          />
                          <span>{pl}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="modal-btn-row">
                <button type="button" className="admin-nav-btn" onClick={() => setShowUserModal(false)}>
                  Cancel
                </button>
                <button type="submit" className="admin-nav-btn primary" data-testid="btn-save-user">
                  {isEditingUser ? 'Save Changes' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual LRC Editor Modal */}
      {lyricsEditModal.open && (
        <div
          className="admin-modal-backdrop"
          onClick={() => setLyricsEditModal(m => ({ ...m, open: false }))}
          data-testid="lyrics-edit-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lyrics-edit-modal-title"
        >
          <div className="admin-modal" style={{ maxWidth: 640 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="lyrics-edit-modal-title" className="modal-title">Edit Synced Lyrics (.lrc)</h3>
              <p style={{ fontSize: '12px', color: 'var(--text-sub)', marginTop: 4, wordBreak: 'break-all' }}>
                {lyricsEditModal.filepath}
              </p>
            </div>

            <form onSubmit={handleSaveLyrics}>
              <div className="form-row">
                <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>LRC Content (UTF-8)</span>
                  <span style={{ fontSize: '11px', color: 'var(--text-dim)' }}>Format: <code>[mm:ss.xx] Lyric line</code></span>
                </label>
                {lyricsEditModal.loading ? (
                  <div className="loading-state" style={{ padding: 30 }}><div className="spinner" /><p>Fetching existing lyrics…</p></div>
                ) : (
                  <textarea
                    className="form-input-text lrc-editor-textarea"
                    rows={14}
                    placeholder="[00:01.00] Line one of lyrics&#10;[00:05.50] Line two of lyrics..."
                    value={lyricsEditModal.content}
                    onChange={e => setLyricsEditModal(m => ({ ...m, content: e.target.value }))}
                    style={{
                      fontFamily: 'monospace',
                      fontSize: '13px',
                      lineHeight: '1.5',
                      whiteSpace: 'pre',
                      resize: 'vertical'
                    }}
                    required
                    data-testid="textarea-lrc-content"
                  />
                )}
              </div>

              <div className="modal-btn-row">
                <button
                  type="button"
                  className="admin-nav-btn"
                  onClick={() => setLyricsEditModal(m => ({ ...m, open: false }))}
                  disabled={lyricsEditModal.saving}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-nav-btn primary"
                  disabled={lyricsEditModal.loading || lyricsEditModal.saving}
                  data-testid="btn-save-lrc"
                >
                  {lyricsEditModal.saving ? 'Saving .lrc…' : 'Save Lyrics File'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Remote GPU Whisper Model Delivery Modal */}
      {remoteModelModalOpen && (
        <div
          className="admin-modal-backdrop"
          onClick={() => setRemoteModelModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="remote-model-modal-title"
          data-testid="remote-model-modal"
        >
          <div className="admin-modal" style={{ maxWidth: 620 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="remote-model-modal-title" className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>Whisper model delivery &amp; zero-trace GPU flow</span>
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-sub)', marginTop: 4 }}>
                Audio is offloaded to your PC ({lyricsConfig.remote_whisper_url || 'Remote Node'}), transcribed in GPU memory, and discarded. Choose how the AI model is streamed into RAM.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, margin: '14px 0' }}>
              <label style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-dim)' }}>
                1. Select Model Delivery Source
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div
                  onClick={() => setLyricsConfig(c => ({ ...c, model_source: 'online' }))}
                  style={{
                    border: (lyricsConfig.model_source || 'online') === 'online' ? '1.5px solid var(--emerald)' : '1px solid var(--border)',
                    background: (lyricsConfig.model_source || 'online') === 'online' ? 'var(--surface)' : 'transparent',
                    borderRadius: 8,
                    padding: 14,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: '13px', color: 'var(--text)' }}>
                    <GlobeIcon width={18} height={18} />
                    <span>Online (HuggingFace)</span>
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginTop: 6, lineHeight: 1.4 }}>
                    PC downloads directly from official HuggingFace CDN or uses local cache.
                  </div>
                </div>

                <div
                  onClick={() => setLyricsConfig(c => ({ ...c, model_source: 'server' }))}
                  style={{
                    border: lyricsConfig.model_source === 'server' ? '1.5px solid var(--emerald)' : '1px solid var(--border)',
                    background: lyricsConfig.model_source === 'server' ? 'var(--surface)' : 'transparent',
                    borderRadius: 8,
                    padding: 14,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: '13px', color: 'var(--text)' }}>
                    <DeviceIcon />
                    <span>From Sangita Server</span>
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginTop: 6, lineHeight: 1.4 }}>
                    Streams model weights directly from this Sangita server over local LAN.
                  </div>
                </div>
              </div>

              <div style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '12px 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12
              }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '12px', color: 'var(--text)' }}>
                    Direct ephemeral RAM storage (/dev/shm)
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginTop: 3 }}>
                    Loads model directly into volatile RAM-disk and GPU VRAM.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={lyricsConfig.ephemeral_ram !== false}
                  onChange={e => setLyricsConfig(c => ({ ...c, ephemeral_ram: e.target.checked }))}
                  style={{ width: 16, height: 16, accentColor: 'var(--emerald)', cursor: 'pointer' }}
                />
              </div>
            </div>

            <div className="modal-btn-row">
              <button type="button" className="admin-nav-btn" onClick={() => setRemoteModelModalOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="admin-nav-btn primary"
                onClick={() => {
                  setRemoteModelModalOpen(false)
                  handleStartLyricsWorker({
                    model_source: lyricsConfig.model_source || 'online',
                    ephemeral_ram: lyricsConfig.ephemeral_ram !== false
                  })
                }}
                disabled={lyricsActionLoading}
              >
                Start processing (zero-trace GPU)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Folder Classification Modal */}
      {classifyModal.open && (
        <div
          className="admin-modal-backdrop"
          onClick={() => setClassifyModal(m => ({ ...m, open: false }))}
          data-testid="classify-folder-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="classify-folder-modal-title"
        >
          <div className="admin-modal" style={{ maxWidth: 540 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="classify-folder-modal-title" className="modal-title">Classify Source Folder</h3>
              <p style={{ fontSize: '12px', color: 'var(--text-sub)', marginTop: 4 }}>
                Folder: <code style={{ color: 'var(--accent)', fontWeight: 700 }}>{classifyModal.folder}</code>
              </p>
            </div>

            {classifyModal.error && (
              <div style={{ padding: '8px 12px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid var(--red)', borderRadius: 6, color: 'var(--red)', fontSize: '12px', marginBottom: 12 }}>
                {classifyModal.error}
              </div>
            )}

            <form onSubmit={handleSaveClassification}>
              <div className="form-row">
                <label className="form-label" htmlFor="select-classification">Folder Classification Role</label>
                <select
                  id="select-classification"
                  className="form-input-text"
                  value={classifyModal.classification}
                  onChange={e => setClassifyModal(m => ({ ...m, classification: e.target.value }))}
                  data-testid="select-classification"
                >
                  <option value="unclassified">Unclassified (Default review queue)</option>
                  <option value="artist">Artist (Tracks cataloged under artist)</option>
                  <option value="playlist">Playlist (Admin-managed folder playlist)</option>
                </select>
              </div>

              <div className="form-row">
                <label className="form-label" htmlFor="input-folder-display-name">Display Name</label>
                <input
                  id="input-folder-display-name"
                  type="text"
                  className="form-input-text"
                  placeholder={classifyModal.folder}
                  value={classifyModal.display_name}
                  onChange={e => setClassifyModal(m => ({ ...m, display_name: e.target.value }))}
                  data-testid="input-folder-display-name"
                />
              </div>

              {classifyModal.classification === 'artist' && (
                <div className="form-row">
                  <label className="form-label" htmlFor="select-mapped-artist">Mapped Catalog Artist</label>
                  <input
                    id="select-mapped-artist"
                    type="text"
                    list="catalog-artists-datalist"
                    className="form-input-text"
                    placeholder="Enter or select artist name…"
                    value={classifyModal.mapped_artist}
                    onChange={e => setClassifyModal(m => ({ ...m, mapped_artist: e.target.value }))}
                    data-testid="select-mapped-artist"
                  />
                  <datalist id="catalog-artists-datalist">
                    {artists.map(a => (
                      <option key={a.id} value={a.name} />
                    ))}
                  </datalist>
                </div>
              )}

              <div className="modal-btn-row">
                <button
                  type="button"
                  className="admin-nav-btn"
                  onClick={() => setClassifyModal(m => ({ ...m, open: false }))}
                  disabled={classifyModal.saving}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-nav-btn primary"
                  disabled={classifyModal.saving}
                  data-testid="btn-save-classification"
                >
                  {classifyModal.saving ? 'Saving…' : 'Save Classification'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Artist Modal */}
      {artistModal.open && (
        <div
          className="admin-modal-backdrop"
          onClick={() => setArtistModal(m => ({ ...m, open: false }))}
          data-testid="add-artist-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-artist-modal-title"
        >
          <div className="admin-modal" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="add-artist-modal-title" className="modal-title">Add Catalog Artist</h3>
              <p style={{ fontSize: '12px', color: 'var(--text-sub)', marginTop: 4 }}>
                Create a registered artist profile for source folder mappings.
              </p>
            </div>

            {artistModal.error && (
              <div style={{ padding: '8px 12px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid var(--red)', borderRadius: 6, color: 'var(--red)', fontSize: '12px', marginBottom: 12 }}>
                {artistModal.error}
              </div>
            )}

            <form onSubmit={handleCreateArtist}>
              <div className="form-row">
                <label className="form-label" htmlFor="input-artist-name">Artist Name *</label>
                <input
                  id="input-artist-name"
                  type="text"
                  className="form-input-text"
                  placeholder="e.g. Mac DeMarco"
                  value={artistModal.name}
                  onChange={e => setArtistModal(m => ({ ...m, name: e.target.value }))}
                  required
                  data-testid="input-artist-name"
                />
              </div>

              <div className="form-row">
                <label className="form-label" htmlFor="input-artist-bio">Bio / Description</label>
                <textarea
                  id="input-artist-bio"
                  className="form-input-text"
                  rows={3}
                  placeholder="Artist description, genre, or notes…"
                  value={artistModal.bio}
                  onChange={e => setArtistModal(m => ({ ...m, bio: e.target.value }))}
                  data-testid="input-artist-bio"
                />
              </div>

              <div className="modal-btn-row">
                <button
                  type="button"
                  className="admin-nav-btn"
                  onClick={() => setArtistModal(m => ({ ...m, open: false }))}
                  disabled={artistModal.saving}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-nav-btn primary"
                  disabled={artistModal.saving || !artistModal.name.trim()}
                  data-testid="btn-save-artist"
                >
                  {artistModal.saving ? 'Saving…' : 'Create Artist'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Administrative Delete Playlist Dialog */}
      {deletePlaylistDialog.open && deletePlaylistDialog.playlist && (
        <div
          className="admin-modal-backdrop"
          onClick={() => setDeletePlaylistDialog({ open: false, playlist: null, deleting: false, error: null })}
          data-testid="delete-playlist-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-playlist-dialog-title"
        >
          <div className="admin-modal" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="delete-playlist-dialog-title" className="modal-title" style={{ color: 'var(--red)' }}>
                Confirm Administrative Deletion
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-sub)', marginTop: 4 }}>
                You are about to permanently delete an existing playlist.
              </p>
            </div>

            {deletePlaylistDialog.error && (
              <div style={{ padding: '8px 12px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid var(--red)', borderRadius: 6, color: 'var(--red)', fontSize: '12px', marginBottom: 12 }}>
                {deletePlaylistDialog.error}
              </div>
            )}

            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 14, margin: '14px 0', fontSize: '12.5px', lineHeight: 1.6 }}>
              <div><strong>Playlist:</strong> {deletePlaylistDialog.playlist.title}</div>
              <div><strong>Owner:</strong> {deletePlaylistDialog.playlist.owner}</div>
              <div><strong>Tracks:</strong> {deletePlaylistDialog.playlist.track_count} tracks</div>
              <div><strong>Visibility:</strong> {deletePlaylistDialog.playlist.visibility}</div>
            </div>

            <div style={{ fontSize: '12px', color: 'var(--text-sub)', lineHeight: 1.5, marginBottom: 16 }}>
              <strong>Impact Warning:</strong> This will permanently remove this playlist from the user's account and clear track associations. Physical audio files on the server are never touched or deleted. This action will be recorded in the security audit log with your admin identity.
            </div>

            <div className="modal-btn-row">
              <button
                type="button"
                className="admin-nav-btn"
                onClick={() => setDeletePlaylistDialog({ open: false, playlist: null, deleting: false, error: null })}
                disabled={deletePlaylistDialog.deleting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="admin-nav-btn"
                style={{ background: 'var(--red)', color: '#fff', borderColor: 'transparent' }}
                onClick={handleConfirmDeletePlaylist}
                disabled={deletePlaylistDialog.deleting}
                data-testid="btn-confirm-delete-playlist"
              >
                {deletePlaylistDialog.deleting ? 'Deleting…' : 'Delete Playlist'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Playlist Access Control Modal */}
      {accessModal.open && (
        <div
          className="admin-modal-backdrop"
          onClick={() => setAccessModal(m => ({ ...m, open: false }))}
          data-testid="playlist-access-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="access-modal-title"
        >
          <div className="admin-modal" style={{ maxWidth: 540 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="access-modal-title" className="modal-title">
                Manage Access: {accessModal.playlist?.title || accessModal.playlist?.name}
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-sub)', marginTop: 4 }}>
                View and manage users granted access to this playlist.
              </p>
            </div>

            {accessModal.error && (
              <div style={{ padding: '8px 12px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid var(--red)', borderRadius: 6, color: 'var(--red)', fontSize: '12px', marginBottom: 12 }}>
                {accessModal.error}
              </div>
            )}

            <form onSubmit={handleGrantUserAccess} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
              <input
                type="text"
                className="admin-input-search"
                style={{ flex: 1 }}
                placeholder="Enter username to grant access…"
                value={accessModal.inputUser || ''}
                onChange={e => setAccessModal(m => ({ ...m, inputUser: e.target.value }))}
                data-testid="input-grant-user"
              />
              <button
                type="submit"
                className="admin-nav-btn primary"
                disabled={!accessModal.inputUser?.trim() || accessModal.saving}
                data-testid="btn-grant-access"
              >
                {accessModal.saving ? 'Granting…' : 'Grant Access'}
              </button>
            </form>

            <div>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-dim)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Users with Access Grants
              </div>

              {accessModal.loading ? (
                <div className="loading-state" style={{ padding: 20 }}>
                  <div className="spinner" />
                  <p>Loading access grants…</p>
                </div>
              ) : accessModal.users.length === 0 ? (
                <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-dim)', background: 'var(--surface)', borderRadius: 8, fontSize: '13px' }} data-testid="empty-access-grants">
                  No users have explicit access grants for this playlist.
                </div>
              ) : (
                <div className="admin-table-container">
                  <table className="admin-table" data-testid="access-grants-table">
                    <thead>
                      <tr>
                        <th>Username</th>
                        <th style={{ textAlign: 'right' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {accessModal.users.map((u, idx) => {
                        const uName = typeof u === 'string' ? u : (u.username || u.user || `User ${idx}`)
                        return (
                          <tr key={uName} data-testid={`access-user-row-${uName}`}>
                            <td>
                              <span style={{ fontWeight: 600 }}>{uName}</span>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <button
                                type="button"
                                className="admin-action-btn delete"
                                onClick={() => handleRevokeUserAccess(uName)}
                                title={`Revoke access for ${uName}`}
                                aria-label={`Revoke access for ${uName}`}
                                data-testid={`btn-revoke-${uName}`}
                              >
                                <span>Revoke</span>
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="modal-btn-row" style={{ marginTop: 20 }}>
              <button
                type="button"
                className="admin-nav-btn"
                onClick={() => setAccessModal(m => ({ ...m, open: false }))}
                data-testid="btn-close-access-modal"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
