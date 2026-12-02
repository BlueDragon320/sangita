import React, { useState, useEffect, useCallback, useMemo, useRef, useContext } from 'react'
import { QueryClientContext, QueryClientProvider } from '@tanstack/react-query'
import { createSangitaQueryClient } from '../utils/queryClient.js'
import SangitaLogo from './SangitaLogo.jsx'
import ThemeSelector from './ThemeSelector.jsx'
import OverviewTab from './admin/OverviewTab.jsx'
import MusicTab from './admin/MusicTab.jsx'
import ActivityTab from './admin/ActivityTab.jsx'
import UsersTab, { UserDetailProfile } from './admin/UsersTab.jsx'
import LibraryOrgTab from './admin/LibraryOrgTab.jsx'
import LyricsTab from './admin/LyricsTab.jsx'
import SystemHealthTab from './admin/SystemHealthTab.jsx'
import AdminModals from './admin/AdminModals.jsx'
import {
  BackIcon,
  UsersIcon,
  DeviceIcon,
  MusicIcon,
  DownloadIcon,
  RefreshIcon,
  FlameIcon,
  ActivityIcon,
  LyricsDocIcon,
  FolderIcon,
} from './admin/AdminUtils.jsx'
import './AdminDashboard.css'

const TABS = [
  { id: 'analytics', label: 'Overview', icon: <ActivityIcon />, testId: 'admin-tab-analytics' },
  { id: 'music', label: 'Music', icon: <MusicIcon />, testId: 'admin-tab-music' },
  { id: 'live', label: 'Activity', icon: <FlameIcon />, testId: 'admin-tab-live' },
  { id: 'users', label: 'Users', icon: <UsersIcon />, testId: 'admin-tab-users' },
  { id: 'library-org', label: 'Library Organization', icon: <FolderIcon />, testId: 'admin-tab-library-org' },
  { id: 'lyrics', label: 'Lyrics', icon: <LyricsDocIcon />, testId: 'admin-tab-lyrics' },
  { id: 'system', label: 'System', icon: <DeviceIcon />, testId: 'admin-tab-system' },
]

function AdminDashboardInner({
  token,
  playlists,
  onLogout,
  theme,
  onCycleTheme,
  ThemeIcon,
  onBackToPlayer,
  onSelectTheme,
  setTheme
}) {
  const [activeTab, setActiveTab] = useState('analytics')
  const tabRefs = useRef({})
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  // Timezone State
  const [timezone, setTimezone] = useState(() => localStorage.getItem('sangita_timezone') || 'Asia/Kolkata')
  const browserTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata'
    } catch {
      return 'Asia/Kolkata'
    }
  }, [])
  const effectiveTz = timezone === 'auto' ? browserTz : (timezone || 'Asia/Kolkata')

  useEffect(() => {
    localStorage.setItem('sangita_timezone', timezone)
  }, [timezone])

  // Analytics State
  const [timeframe, setTimeframe] = useState('7d')
  const [customStartDate, setCustomStartDate] = useState('')
  const [customEndDate, setCustomEndDate] = useState('')
  const [analytics, setAnalytics] = useState(null)
  const [analyticsLoading, setAnalyticsLoading] = useState(true)
  const [analyticsMetric, setAnalyticsMetric] = useState('seconds')

  // Users State
  const [users, setUsers] = useState([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [userSearchQuery, setUserSearchQuery] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [sortBy, setSortBy] = useState('username')

  // User Detail Profile State
  const [selectedUser, setSelectedUser] = useState(null)
  const [userDetailStats, setUserDetailStats] = useState(null)
  const [detailTimeframe, setDetailTimeframe] = useState('7d')
  const [detailStartDate, setDetailStartDate] = useState('')
  const [detailEndDate, setDetailEndDate] = useState('')

  // Add/Edit User Modal State
  const [showUserModal, setShowUserModal] = useState(false)
  const [isEditingUser, setIsEditingUser] = useState(false)
  const [formUsername, setFormUsername] = useState('')
  const [formPassword, setFormPassword] = useState('')
  const [formRole, setFormRole] = useState('user')
  const [formAllowedAll, setFormAllowedAll] = useState(true)
  const [formAllowedPlaylists, setFormAllowedPlaylists] = useState([])

  // Activity Logs State
  const [logs, setLogs] = useState([])
  const [logsLoading, setLogsLoading] = useState(false)
  const [logsPage, setLogsPage] = useState(1)
  const [logsTotalPages, setLogsTotalPages] = useState(1)
  const [logsTotalCount, setLogsTotalCount] = useState(0)
  const [logsSearch, setLogsSearch] = useState('')
  const [logsUserFilter, setLogsUserFilter] = useState('')

  // Lyrics Engine State
  const [lyricsStatus, setLyricsStatus] = useState(null)
  const [lyricsLogs, setLyricsLogs] = useState([])
  const [lyricsLogsLoading, setLyricsLogsLoading] = useState(false)
  const [internalPlaylists, setInternalPlaylists] = useState({})
  const [lyricsConfig, setLyricsConfig] = useState({
    scope: 'all',
    playlist: '',
    song: '',
    model: 'small',
    language: 'auto',
    cores: 2,
    max_ram_mb: 2048,
    demucs: false,
    api: true,
    force: false,
    limit: 0,
    remote_whisper_enabled: false,
    remote_whisper_url: '',
    only_remote_gpu: false,
    model_source: 'online',
    ephemeral_ram: true,
    pc_cpu_threads: 4,
    pc_max_ram_mb: 8192,
    pc_cooldown_sec: 0.5,
    pc_compute_type: 'auto',
    pc_low_priority: true
  })
  const hasLoadedLyricsNodeConfigRef = useRef(false)
  const [remoteModelModalOpen, setRemoteModelModalOpen] = useState(false)
  const [remoteGpuTestLoading, setRemoteGpuTestLoading] = useState(false)
  const [remoteGpuTestResult, setRemoteGpuTestResult] = useState(null)
  const [connectedPcTelemetry, setConnectedPcTelemetry] = useState(null)
  const [connectedPcLoading, setConnectedPcLoading] = useState(false)
  const [nodeOpStatus, setNodeOpStatus] = useState(null)
  const [lyricsActionLoading, setLyricsActionLoading] = useState(false)
  const [lyricsEditModal, setLyricsEditModal] = useState({
    open: false,
    filepath: '',
    content: '',
    loading: false,
    saving: false
  })
  const [lyricsLogFilter, setLyricsLogFilter] = useState('all')
  const [lyricsLogSearch, setLyricsLogSearch] = useState('')

  // Library Organization State
  const [folders, setFolders] = useState([])
  const [foldersLoading, setFoldersLoading] = useState(false)
  const [foldersError, setFoldersError] = useState(null)

  const [adminPlaylists, setAdminPlaylists] = useState([])
  const [playlistsLoading, setPlaylistsLoading] = useState(false)
  const [playlistsError, setPlaylistsError] = useState(null)
  const [playlistSearch, setPlaylistSearch] = useState('')
  const [playlistVisibilityFilter, setPlaylistVisibilityFilter] = useState('all')

  const [artists, setArtists] = useState([])
  const [artistsLoading, setArtistsLoading] = useState(false)
  const [artistsError, setArtistsError] = useState(null)

  const [classifyModal, setClassifyModal] = useState({
    open: false,
    folder: '',
    classification: 'unclassified',
    display_name: '',
    mapped_artist: '',
    mapped_artist_id: null,
    saving: false,
    error: null
  })

  const [artistModal, setArtistModal] = useState({
    open: false,
    name: '',
    bio: '',
    saving: false,
    error: null
  })

  const [deletePlaylistDialog, setDeletePlaylistDialog] = useState({
    open: false,
    playlist: null,
    deleting: false,
    error: null
  })

  const [accessModal, setAccessModal] = useState({
    open: false,
    playlist: null,
    users: [],
    loading: false,
    saving: false,
    revokingUser: null,
    error: null,
    inputUser: ''
  })

  // Notifications & Errors
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [analyticsError, setAnalyticsError] = useState(null)
  const [usersError, setUsersError] = useState(null)
  const [logsError, setLogsError] = useState(null)
  const [retryAction, setRetryAction] = useState(null)

  const playlistNames = Object.keys(playlists || {})
  const analyticsRequestIdRef = useRef(0)

  const handleTabKeyDown = useCallback((e) => {
    const tabIds = TABS.map(t => t.id)
    const currentIndex = tabIds.indexOf(activeTab)
    if (currentIndex === -1) return

    let nextIndex = -1
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      nextIndex = (currentIndex + 1) % tabIds.length
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      nextIndex = (currentIndex - 1 + tabIds.length) % tabIds.length
    } else if (e.key === 'Home') {
      e.preventDefault()
      nextIndex = 0
    } else if (e.key === 'End') {
      e.preventDefault()
      nextIndex = tabIds.length - 1
    }

    if (nextIndex !== -1) {
      const nextTabId = tabIds[nextIndex]
      setActiveTab(nextTabId)
      setSelectedUser(null)
      setError('')
      setRetryAction(null)
      tabRefs.current[nextTabId]?.focus()
    }
  }, [activeTab])

  // Fetch Functions
  const fetchFolders = useCallback(async () => {
    if (!token) return
    setFoldersLoading(true)
    setFoldersError(null)
    try {
      const res = await fetch('/api/admin/library/folders', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) throw new Error('Failed to load source folders')
      const data = await res.json()
      if (!isMountedRef.current) return
      setFolders(Array.isArray(data) ? data : (data.folders || []))
    } catch (err) {
      if (!isMountedRef.current) return
      setFoldersError(err.message || 'Failed to load folders')
    } finally {
      if (isMountedRef.current) setFoldersLoading(false)
    }
  }, [token])

  const fetchAdminPlaylists = useCallback(async () => {
    if (!token) return
    setPlaylistsLoading(true)
    setPlaylistsError(null)
    try {
      const res = await fetch('/api/admin/library/playlists', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) throw new Error('Failed to load playlist inventory')
      const data = await res.json()
      if (!isMountedRef.current) return
      setAdminPlaylists(Array.isArray(data) ? data : (data.playlists || []))
    } catch (err) {
      if (!isMountedRef.current) return
      setPlaylistsError(err.message || 'Failed to load playlists')
    } finally {
      if (isMountedRef.current) setPlaylistsLoading(false)
    }
  }, [token])

  const fetchArtists = useCallback(async () => {
    if (!token) return
    setArtistsLoading(true)
    setArtistsError(null)
    try {
      const res = await fetch('/api/admin/library/artists', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) throw new Error('Failed to load catalog artists')
      const data = await res.json()
      if (!isMountedRef.current) return
      setArtists(Array.isArray(data) ? data : (data.artists || []))
    } catch (err) {
      if (!isMountedRef.current) return
      setArtistsError(err.message || 'Failed to load artists')
    } finally {
      if (isMountedRef.current) setArtistsLoading(false)
    }
  }, [token])

  useEffect(() => {
    if ((activeTab === 'library-org' || activeTab === 'music') && token) {
      if (activeTab === 'library-org') {
        fetchFolders()
        fetchArtists()
      }
      fetchAdminPlaylists()
    }
  }, [activeTab, token, fetchFolders, fetchAdminPlaylists, fetchArtists])

  const fetchAnalytics = useCallback(async () => {
    if (!token) return
    const requestId = ++analyticsRequestIdRef.current
    setAnalyticsLoading(true)
    setAnalytics(null)
    setAnalyticsError(null)
    try {
      let url = `/api/admin/analytics?timeframe=${timeframe}&tz=${encodeURIComponent(effectiveTz)}`
      if (timeframe === 'custom' && customStartDate && customEndDate) {
        url += `&start_date=${customStartDate}&end_date=${customEndDate}`
      }
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) throw new Error('Failed to load analytics')
      const data = await res.json()
      if (!isMountedRef.current || requestId !== analyticsRequestIdRef.current) return
      setAnalytics(data)
    } catch (err) {
      if (!isMountedRef.current || requestId !== analyticsRequestIdRef.current) return
      setAnalyticsError(err.message || 'Failed to fetch analytics data')
    } finally {
      if (isMountedRef.current && requestId === analyticsRequestIdRef.current) {
        setAnalyticsLoading(false)
      }
    }
  }, [token, timeframe, customStartDate, customEndDate, effectiveTz])

  const fetchUsers = useCallback(async () => {
    if (!token) return
    setUsersLoading(true)
    setUsersError(null)
    try {
      const res = await fetch('/api/admin/users', { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) throw new Error('Failed to load users')
      const data = await res.json()
      if (!isMountedRef.current) return
      setUsers(Array.isArray(data) ? data : [])
      setUsersError(null)
    } catch (err) {
      if (!isMountedRef.current) return
      setUsersError(err.message || 'Failed to load user accounts')
    } finally {
      if (isMountedRef.current) setUsersLoading(false)
    }
  }, [token])

  const fetchLogs = useCallback(async (page = 1) => {
    if (!token) return
    setLogsLoading(true)
    setLogsError(null)
    try {
      let url = `/api/admin/logs?page=${page}&limit=25`
      if (logsSearch) url += `&search=${encodeURIComponent(logsSearch)}`
      if (logsUserFilter) url += `&username=${encodeURIComponent(logsUserFilter)}`
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) throw new Error('Failed to load audit logs')
      const data = await res.json()
      if (!isMountedRef.current) return
      setLogs(data.events || [])
      setLogsPage(data.page || 1)
      setLogsTotalPages(data.total_pages || 1)
      setLogsTotalCount(data.total || 0)
      setLogsError(null)
    } catch (err) {
      if (!isMountedRef.current) return
      setLogsError(err.message || 'Failed to load audit logs')
    } finally {
      if (isMountedRef.current) setLogsLoading(false)
    }
  }, [token, logsSearch, logsUserFilter])

  const fetchUserDetailStats = useCallback(async (username, tf = '7d', start = '', end = '') => {
    if (!token || !username) return
    setAnalyticsLoading(true)
    try {
      let url = `/api/admin/users/${encodeURIComponent(username)}/stats?timeframe=${tf}&tz=${encodeURIComponent(effectiveTz)}`
      if (tf === 'custom' && start && end) {
        url += `&start_date=${start}&end_date=${end}`
      }
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) throw new Error('Failed to load user profile stats')
      const data = await res.json()
      if (!isMountedRef.current) return
      setUserDetailStats(data)
    } catch (err) {
      if (!isMountedRef.current) return
      setError(err.message || 'Failed to load user details')
      setRetryAction({ run: () => fetchUserDetailStats(username, tf, start, end) })
    } finally {
      if (isMountedRef.current) setAnalyticsLoading(false)
    }
  }, [token, effectiveTz])

  useEffect(() => {
    fetchAnalytics()
    fetchUsers()
  }, [fetchAnalytics, fetchUsers])

  useEffect(() => {
    if (activeTab === 'live') {
      fetchLogs(1)
    }
  }, [activeTab, fetchLogs])

  useEffect(() => {
    if (selectedUser) {
      fetchUserDetailStats(selectedUser, detailTimeframe, detailStartDate, detailEndDate)
    }
  }, [selectedUser, detailTimeframe, detailStartDate, detailEndDate, fetchUserDetailStats])

  // Playlist Access & Visibility Handlers
  const handleOpenAccessModal = async (pl) => {
    setAccessModal({
      open: true,
      playlist: pl,
      users: [],
      loading: true,
      saving: false,
      revokingUser: null,
      error: null,
      inputUser: ''
    })
    try {
      const res = await fetch(`/api/v2/admin/playlists/${pl.id}/access`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const data = await res.json()
        const usersList = Array.isArray(data) ? data : (data.users || data.access_grants || data.granted_users || [])
        setAccessModal(m => ({ ...m, users: usersList, loading: false }))
      } else {
        setAccessModal(m => ({ ...m, loading: false, error: 'Failed to load access grants' }))
      }
    } catch (err) {
      setAccessModal(m => ({ ...m, loading: false, error: err.message }))
    }
  }

  const handleGrantUserAccess = async (e) => {
    e?.preventDefault()
    const usernameToGrant = accessModal.inputUser?.trim()
    if (!usernameToGrant || !accessModal.playlist) return
    setAccessModal(m => ({ ...m, saving: true, error: null }))
    try {
      const res = await fetch(`/api/v2/admin/playlists/${accessModal.playlist.id}/access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ grant_user: usernameToGrant })
      })
      if (res.ok) {
        setAccessModal(m => ({
          ...m,
          saving: false,
          inputUser: '',
          users: m.users.some(u => (typeof u === 'string' ? u : u.username) === usernameToGrant)
            ? m.users
            : [...m.users, usernameToGrant]
        }))
      } else {
        const errData = await res.json().catch(() => ({}))
        setAccessModal(m => ({ ...m, saving: false, error: errData.error || 'Failed to grant access' }))
      }
    } catch (err) {
      setAccessModal(m => ({ ...m, saving: false, error: err.message }))
    }
  }

  const handleRevokeUserAccess = async (userToRevoke) => {
    if (!accessModal.playlist) return
    setAccessModal(m => ({ ...m, revokingUser: userToRevoke, error: null }))
    try {
      const res = await fetch(`/api/v2/admin/playlists/${accessModal.playlist.id}/access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ revoke_user: userToRevoke })
      })
      if (res.ok) {
        setAccessModal(m => ({
          ...m,
          revokingUser: null,
          users: m.users.filter(u => (typeof u === 'string' ? u : u.username) !== userToRevoke)
        }))
      } else {
        const errData = await res.json().catch(() => ({}))
        setAccessModal(m => ({ ...m, revokingUser: null, error: errData.error || 'Failed to revoke access' }))
      }
    } catch (err) {
      setAccessModal(m => ({ ...m, revokingUser: null, error: err.message }))
    }
  }

  const handleToggleAdminPlaylistVisibility = async (pl) => {
    const newVisibility = pl.visibility === 'public' ? 'private' : 'public'
    try {
      const res = await fetch(`/api/v2/admin/playlists/${pl.id}/visibility`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ visibility: newVisibility })
      })
      if (res.ok) {
        setAdminPlaylists(prev => prev.map(p => p.id === pl.id ? { ...p, visibility: newVisibility } : p))
      }
    } catch (err) {
      console.error('Failed to toggle visibility:', err)
    }
  }

  const handleOpenClassifyModal = (f) => {
    setClassifyModal({
      open: true,
      folder: f.folder,
      classification: f.classification || 'unclassified',
      display_name: f.display_name || f.folder,
      mapped_artist: f.mapped_artist || '',
      mapped_artist_id: f.mapped_artist_id || null,
      saving: false,
      error: null
    })
  }

  const handleSaveClassification = async (e) => {
    e.preventDefault()
    if (!classifyModal.folder) return
    setClassifyModal(m => ({ ...m, saving: true, error: null }))
    try {
      const res = await fetch('/api/admin/library/folders/classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          folder: classifyModal.folder,
          classification: classifyModal.classification,
          display_name: classifyModal.display_name,
          mapped_artist: classifyModal.mapped_artist || undefined,
          mapped_artist_id: classifyModal.mapped_artist_id || undefined
        })
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.error || 'Failed to update folder classification')
      }
      setClassifyModal(m => ({ ...m, open: false, saving: false }))
      fetchFolders()
      fetchAdminPlaylists()
      fetchArtists()
    } catch (err) {
      setClassifyModal(m => ({ ...m, saving: false, error: err.message }))
    }
  }

  const handleCreateArtist = async (e) => {
    e.preventDefault()
    if (!artistModal.name.trim()) return
    setArtistModal(m => ({ ...m, saving: true, error: null }))
    try {
      const res = await fetch('/api/admin/library/artists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: artistModal.name.trim(),
          bio: artistModal.bio.trim()
        })
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.error || 'Failed to create artist')
      }
      setArtistModal({ open: false, name: '', bio: '', saving: false, error: null })
      fetchArtists()
    } catch (err) {
      setArtistModal(m => ({ ...m, saving: false, error: err.message }))
    }
  }

  const handleOpenDeletePlaylist = (playlist) => {
    setDeletePlaylistDialog({ open: true, playlist, deleting: false, error: null })
  }

  const handleConfirmDeletePlaylist = async () => {
    if (!deletePlaylistDialog.playlist) return
    setDeletePlaylistDialog(d => ({ ...d, deleting: true, error: null }))
    try {
      const res = await fetch(`/api/admin/library/playlists/${deletePlaylistDialog.playlist.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.error || 'Failed to delete playlist')
      }
      setDeletePlaylistDialog({ open: false, playlist: null, deleting: false, error: null })
      fetchAdminPlaylists()
    } catch (err) {
      setDeletePlaylistDialog(d => ({ ...d, deleting: false, error: err.message }))
    }
  }

  // Modal Escape & Focus Trap
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (showUserModal) { e.stopPropagation(); setShowUserModal(false) }
        else if (lyricsEditModal.open) { e.stopPropagation(); setLyricsEditModal(m => ({ ...m, open: false })) }
        else if (remoteModelModalOpen) { e.stopPropagation(); setRemoteModelModalOpen(false) }
        else if (classifyModal.open) { e.stopPropagation(); setClassifyModal(m => ({ ...m, open: false })) }
        else if (artistModal.open) { e.stopPropagation(); setArtistModal(m => ({ ...m, open: false })) }
        else if (deletePlaylistDialog.open) { e.stopPropagation(); setDeletePlaylistDialog({ open: false, playlist: null, deleting: false, error: null }) }
        else if (accessModal.open) { e.stopPropagation(); setAccessModal(m => ({ ...m, open: false })) }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showUserModal, lyricsEditModal.open, remoteModelModalOpen, classifyModal.open, artistModal.open, deletePlaylistDialog.open, accessModal.open])

  const hasOpenModal = showUserModal || lyricsEditModal.open || remoteModelModalOpen || classifyModal.open || artistModal.open || deletePlaylistDialog.open || accessModal.open
  useEffect(() => {
    if (!hasOpenModal) return
    const prevFocus = document.activeElement
    const timer = setTimeout(() => {
      const activeModal = document.querySelector('.admin-modal-backdrop[role="dialog"]')
      if (!activeModal) return
      const focusable = activeModal.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      if (focusable.length > 0) focusable[0].focus()
    }, 0)

    const handleModalTab = (e) => {
      if (e.key !== 'Tab') return
      const activeModal = document.querySelector('.admin-modal-backdrop[role="dialog"]')
      if (!activeModal) return
      const focusable = Array.from(activeModal.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault(); last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus()
      }
    }

    window.addEventListener('keydown', handleModalTab)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', handleModalTab)
      if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus()
    }
  }, [hasOpenModal])

  // Computed helpers
  const filteredPlaylists = useMemo(() => {
    return adminPlaylists.filter(pl => {
      if (playlistVisibilityFilter !== 'all' && pl.visibility !== playlistVisibilityFilter) return false
      if (playlistSearch.trim()) {
        const query = playlistSearch.trim().toLowerCase()
        return (pl.title || '').toLowerCase().includes(query) || (pl.owner || '').toLowerCase().includes(query)
      }
      return true
    })
  }, [adminPlaylists, playlistVisibilityFilter, playlistSearch])

  const folderStats = useMemo(() => ({
    total: folders.length,
    artists: folders.filter(f => f.classification === 'artist').length,
    playlists: folders.filter(f => f.classification === 'playlist').length,
    unclassified: folders.filter(f => f.classification === 'unclassified').length,
    totalTracks: folders.reduce((sum, f) => sum + (f.track_count || 0), 0)
  }), [folders])

  useEffect(() => {
    if ((!playlists || Object.keys(playlists).length === 0) && token) {
      fetch('/api/playlists', { headers: { Authorization: `Bearer ${token}` } })
        .then(r => r.json())
        .then(data => {
          if (data && typeof data === 'object') setInternalPlaylists(data)
        })
        .catch(() => {})
    }
  }, [playlists, token])

  const availablePlaylists = useMemo(() => {
    const plSource = (playlists && Object.keys(playlists).length > 0) ? playlists : internalPlaylists
    if (!plSource) return []
    if (Array.isArray(plSource)) {
      return plSource.map(p => ({
        name: typeof p === 'string' ? p : p.name,
        count: Array.isArray(p.tracks) ? p.tracks.length : 0
      })).filter(p => p.name)
    }
    return Object.entries(plSource).map(([name, tracks]) => ({
      name,
      count: Array.isArray(tracks) ? tracks.length : 0
    })).filter(p => p.count > 0)
  }, [playlists, internalPlaylists])

  const availableSongList = useMemo(() => {
    const plSource = (playlists && Object.keys(playlists).length > 0) ? playlists : internalPlaylists
    if (!plSource) return []
    const list = []
    const seen = new Set()
    const addTrack = (rawPath, plName) => {
      const path = typeof rawPath === 'string' ? rawPath : rawPath?.path || rawPath?.filepath
      if (path && !seen.has(path)) {
        seen.add(path)
        const filename = path.split('/').pop().replace(/\.[^/.]+$/, '')
        list.push({ path, title: filename, playlist: plName })
      }
    }
    if (Array.isArray(plSource)) {
      plSource.forEach(pl => (pl.tracks || []).forEach(t => addTrack(t, pl.name || '')))
    } else {
      Object.entries(plSource).forEach(([plName, tracks]) => {
        if (Array.isArray(tracks)) tracks.forEach(t => addTrack(t, plName))
      })
    }
    return list.sort((a, b) => a.title.localeCompare(b.title))
  }, [playlists, internalPlaylists])

  // Lyrics Engine Callbacks
  const fetchConnectedPcTelemetry = useCallback(async (targetUrl = null) => {
    const urlToUse = targetUrl || lyricsConfig.remote_whisper_url
    if (!urlToUse || !token) return
    try {
      setConnectedPcLoading(true)
      const res = await fetch(`/api/admin/lyrics/remote-telemetry?url=${encodeURIComponent(urlToUse)}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const data = await res.json()
        if (data.online) {
          setConnectedPcTelemetry(data)
          setRemoteGpuTestResult(prev => prev ? { ...prev, ...data } : data)
        } else {
          setConnectedPcTelemetry(prev => prev ? { ...prev, online: false, error: data.error } : { online: false, error: data.error })
        }
      }
    } catch (err) {
      console.warn('Error fetching connected PC telemetry:', err)
    } finally {
      setConnectedPcLoading(false)
    }
  }, [token, lyricsConfig.remote_whisper_url])

  const fetchLyricsStatus = useCallback(async () => {
    if (!token) return
    try {
      const res = await fetch('/api/admin/lyrics/status', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const data = await res.json()
        setLyricsStatus(data)
        if (!hasLoadedLyricsNodeConfigRef.current) {
          hasLoadedLyricsNodeConfigRef.current = true
          if (data.remote_whisper_url) {
            fetchConnectedPcTelemetry(data.remote_whisper_url)
          }
          setLyricsConfig(c => {
            const next = { ...c }
            if (!c.remote_whisper_url && data.remote_whisper_url) {
              next.remote_whisper_url = data.remote_whisper_url
              next.remote_whisper_enabled = true
            }
            if (data.only_remote_gpu !== undefined) next.only_remote_gpu = Boolean(data.only_remote_gpu)
            if (data.model_source !== undefined) next.model_source = data.model_source
            if (data.ephemeral_ram !== undefined) next.ephemeral_ram = Boolean(data.ephemeral_ram)
            if (data.model) next.model = data.model
            if (data.compute_type) next.pc_compute_type = data.compute_type
            if (data.cooldown_sec !== undefined) next.pc_cooldown_sec = data.cooldown_sec
            if (data.cpu_threads !== undefined) next.pc_cpu_threads = data.cpu_threads
            if (data.max_ram_mb !== undefined) next.pc_max_ram_mb = data.max_ram_mb
            if (data.low_priority !== undefined) next.pc_low_priority = data.low_priority
            if (data.remote_settings) {
              if (data.remote_settings.cpu_threads !== undefined) next.pc_cpu_threads = data.remote_settings.cpu_threads
              if (data.remote_settings.max_ram_mb !== undefined) next.pc_max_ram_mb = data.remote_settings.max_ram_mb
              if (data.remote_settings.cooldown_sec !== undefined) next.pc_cooldown_sec = data.remote_settings.cooldown_sec
              if (data.remote_settings.compute_type !== undefined) next.pc_compute_type = data.remote_settings.compute_type
              if (data.remote_settings.low_priority !== undefined) next.pc_low_priority = data.remote_settings.low_priority
            }
            return next
          })
        }
      }
    } catch (err) {
      console.warn('Error fetching lyrics status:', err)
    }
  }, [token, fetchConnectedPcTelemetry])

  const fetchLyricsLogs = useCallback(async () => {
    if (!token) return
    try {
      setLyricsLogsLoading(true)
      const res = await fetch('/api/admin/lyrics/logs?limit=100', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) {
        const data = await res.json()
        setLyricsLogs(data.logs || [])
      }
    } catch (err) {
      console.warn('Error fetching lyrics logs:', err)
    } finally {
      setLyricsLogsLoading(false)
    }
  }, [token])

  useEffect(() => {
    if (activeTab === 'lyrics') {
      fetchLyricsStatus()
      fetchLyricsLogs()
      if (lyricsConfig.remote_whisper_url) {
        fetchConnectedPcTelemetry(lyricsConfig.remote_whisper_url)
      }
      const pollRate = lyricsStatus?.job?.state === 'running' ? 1000 : 3000
      const interval = setInterval(() => {
        fetchLyricsStatus()
        if (lyricsStatus?.job?.state === 'running') fetchLyricsLogs()
        if (lyricsConfig.remote_whisper_url) fetchConnectedPcTelemetry(lyricsConfig.remote_whisper_url)
      }, pollRate)
      return () => clearInterval(interval)
    }
  }, [activeTab, fetchLyricsStatus, fetchLyricsLogs, fetchConnectedPcTelemetry, lyricsStatus?.job?.state, lyricsConfig.remote_whisper_url])

  const handleTestRemoteGpu = async () => {
    if (!lyricsConfig.remote_whisper_url) return
    setRemoteGpuTestLoading(true)
    setRemoteGpuTestResult(null)
    try {
      const res = await fetch('/api/admin/lyrics/test-remote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ url: lyricsConfig.remote_whisper_url })
      })
      const data = await res.json()
      setRemoteGpuTestResult(data)
      if (data.online) {
        setConnectedPcTelemetry(data)
      }
    } catch (err) {
      setRemoteGpuTestResult({ online: false, error: err.message })
    } finally {
      setRemoteGpuTestLoading(false)
    }
  }

  const handleRemotePrime = async () => {
    if (!lyricsConfig.remote_whisper_url) return
    setLyricsActionLoading(true)
    setNodeOpStatus({ type: 'info', msg: `Pre-warming & loading '${lyricsConfig.model}' model into remote PC RAM/GPU...` })
    try {
      const res = await fetch('/api/admin/lyrics/remote-prime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          url: lyricsConfig.remote_whisper_url,
          model: lyricsConfig.model,
          source: lyricsConfig.model_source,
          compute_type: lyricsConfig.pc_compute_type || 'auto',
          ram_mode: lyricsConfig.ephemeral_ram !== false
        })
      })
      const data = await res.json()
      setNodeOpStatus(res.ok && data.success !== false
        ? { type: 'success', msg: `Model '${lyricsConfig.model}' primed successfully.` }
        : { type: 'error', msg: `Failed to prime model: ${data.error || res.statusText}` })
    } catch (err) {
      setNodeOpStatus({ type: 'error', msg: `Error priming node: ${err.message}` })
    } finally {
      setLyricsActionLoading(false)
      setTimeout(() => setNodeOpStatus(null), 8000)
    }
  }

  const handleRemotePurge = async () => {
    if (!lyricsConfig.remote_whisper_url) return
    if (!window.confirm('Purge remote node memory?')) return
    setLyricsActionLoading(true)
    try {
      const res = await fetch('/api/admin/lyrics/remote-purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ url: lyricsConfig.remote_whisper_url })
      })
      const data = await res.json()
      setNodeOpStatus(res.ok && data.success !== false
        ? { type: 'success', msg: 'Remote memory purged.' }
        : { type: 'error', msg: `Failed to purge node: ${data.error || res.statusText}` })
    } catch (err) {
      setNodeOpStatus({ type: 'error', msg: `Error purging node: ${err.message}` })
    } finally {
      setLyricsActionLoading(false)
      setTimeout(() => setNodeOpStatus(null), 8000)
    }
  }

  const handleSyncRemoteSettings = async () => {
    if (!lyricsConfig.remote_whisper_url) return
    setLyricsActionLoading(true)
    try {
      const res = await fetch('/api/admin/lyrics/remote-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          url: lyricsConfig.remote_whisper_url,
          cpu_threads: lyricsConfig.pc_cpu_threads,
          max_ram_mb: lyricsConfig.pc_max_ram_mb,
          cooldown_sec: lyricsConfig.pc_cooldown_sec,
          low_priority: lyricsConfig.pc_low_priority,
          compute_type: lyricsConfig.pc_compute_type
        })
      })
      const data = await res.json()
      setNodeOpStatus(res.ok && data.success !== false
        ? { type: 'success', msg: 'Hardware safeguards synchronized.' }
        : { type: 'error', msg: `Failed to sync settings: ${data.error || res.statusText}` })
    } catch (err) {
      setNodeOpStatus({ type: 'error', msg: `Error saving settings: ${err.message}` })
    } finally {
      setLyricsActionLoading(false)
      setTimeout(() => setNodeOpStatus(null), 6000)
    }
  }

  const handleStartLyricsWorker = async (overrideParams = null) => {
    try {
      setLyricsActionLoading(true)
      const payload = overrideParams ? { ...lyricsConfig, ...overrideParams } : { ...lyricsConfig }
      if (!payload.remote_whisper_enabled) {
        delete payload.remote_whisper_url
        delete payload.only_remote_gpu
        delete payload.model_source
        delete payload.ephemeral_ram
      }
      if (payload.scope === 'playlist') payload.song = null
      else if (payload.scope === 'song') payload.playlist = null
      else { payload.playlist = null; payload.song = null }

      const res = await fetch('/api/admin/lyrics/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload)
      })
      if (res.ok) setTimeout(fetchLyricsStatus, 500)
    } finally {
      setLyricsActionLoading(false)
    }
  }

  const handleStopLyricsWorker = async () => {
    if (!window.confirm('Are you sure you want to stop the lyrics generation process?')) return
    try {
      setLyricsActionLoading(true)
      const res = await fetch('/api/admin/lyrics/stop', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      })
      if (res.ok) setTimeout(fetchLyricsStatus, 500)
    } finally {
      setLyricsActionLoading(false)
    }
  }

  const handleRetrySong = (filepath, withDemucs = false) => {
    handleStartLyricsWorker({ song: filepath, demucs: withDemucs, force: true })
  }

  const handleOpenEditLyrics = async (filepath) => {
    setLyricsEditModal({ open: true, filepath, content: '', loading: true, saving: false })
    try {
      const res = await fetch(`/api/lyrics/${encodeURIComponent(filepath)}?token=${encodeURIComponent(token)}`)
      if (res.ok) {
        const data = await res.json()
        setLyricsEditModal(prev => ({ ...prev, content: data.raw || '', loading: false }))
      } else {
        setLyricsEditModal(prev => ({ ...prev, loading: false }))
      }
    } catch {
      setLyricsEditModal(prev => ({ ...prev, loading: false }))
    }
  }

  const handleSaveLyrics = async (e) => {
    if (e) e.preventDefault()
    try {
      setLyricsEditModal(prev => ({ ...prev, saving: true }))
      const res = await fetch('/api/admin/lyrics/edit', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ filepath: lyricsEditModal.filepath, content: lyricsEditModal.content })
      })
      if (res.ok) {
        setLyricsEditModal({ open: false, filepath: '', content: '', loading: false, saving: false })
        fetchLyricsLogs()
        fetchLyricsStatus()
      } else {
        setLyricsEditModal(prev => ({ ...prev, saving: false }))
      }
    } catch {
      setLyricsEditModal(prev => ({ ...prev, saving: false }))
    }
  }

  // User CRUD Helpers
  const getUserLiveStatus = useCallback((username) => {
    if (!analytics?.live_sessions) return false
    return analytics.live_sessions.some(s => s.username === username)
  }, [analytics?.live_sessions])

  const filteredUsers = useMemo(() => {
    if (!Array.isArray(users)) return []
    return users
      .filter(u => {
        const matchSearch = u.username.toLowerCase().includes(userSearchQuery.toLowerCase())
        const matchRole = roleFilter === 'all' || u.role === roleFilter
        const isLive = getUserLiveStatus(u.username)
        const matchStatus = statusFilter === 'all' || (statusFilter === 'active' && isLive) || (statusFilter === 'offline' && !isLive)
        return matchSearch && matchRole && matchStatus
      })
      .sort((a, b) => {
        if (sortBy === 'username') return a.username.localeCompare(b.username)
        if (sortBy === 'role') return a.role.localeCompare(b.role)
        if (sortBy === 'status') return (getUserLiveStatus(b.username) ? 1 : 0) - (getUserLiveStatus(a.username) ? 1 : 0)
        return 0
      })
  }, [users, userSearchQuery, roleFilter, statusFilter, sortBy, getUserLiveStatus])

  const openAddUserModal = () => {
    setIsEditingUser(false); setFormUsername(''); setFormPassword(''); setFormRole('user')
    setFormAllowedAll(true); setFormAllowedPlaylists([]); setError(''); setRetryAction(null); setSuccess('')
    setShowUserModal(true)
  }

  const openEditUserModal = (user) => {
    setIsEditingUser(true); setFormUsername(user.username); setFormPassword(''); setFormRole(user.role)
    const allowed = user.rules?.allowed_playlists || ['*']
    if (allowed.includes('*')) {
      setFormAllowedAll(true); setFormAllowedPlaylists([])
    } else {
      setFormAllowedAll(false); setFormAllowedPlaylists(allowed)
    }
    setError(''); setRetryAction(null); setSuccess('')
    setShowUserModal(true)
  }

  const handlePlaylistCheckbox = (plName) => {
    setFormAllowedPlaylists(prev => prev.includes(plName) ? prev.filter(p => p !== plName) : [...prev, plName])
  }

  const handleSaveUser = async (e) => {
    e.preventDefault()
    setError(''); setRetryAction(null); setSuccess('')
    if (!formUsername.trim()) { setError('Username is required'); return }
    if (!isEditingUser && !formPassword) { setError('Password is required'); return }
    const payload = {
      username: formUsername.trim(),
      role: formRole,
      rules: { allowed_playlists: formAllowedAll ? ['*'] : formAllowedPlaylists }
    }
    if (formPassword) payload.password = formPassword
    try {
      const url = isEditingUser ? `/api/admin/users/${encodeURIComponent(formUsername)}` : '/api/admin/users'
      const method = isEditingUser ? 'PUT' : 'POST'
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload)
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Operation failed')
      setSuccess(isEditingUser ? 'User updated successfully!' : 'User created successfully!')
      setTimeout(() => setShowUserModal(false), 700)
      fetchUsers()
      if (selectedUser) fetchUserDetailStats(selectedUser, detailTimeframe, detailStartDate, detailEndDate)
    } catch (err) {
      setError(err.message || 'An error occurred')
    }
  }

  const handleDeleteUser = async (username) => {
    if (!window.confirm(`Are you sure you want to permanently delete user "${username}"?`)) return
    setError(''); setRetryAction(null); setSuccess('')
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(username)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Delete failed')
      setSuccess('User deleted successfully!')
      fetchUsers()
      if (selectedUser === username) setSelectedUser(null)
    } catch (err) {
      setError(err.message || 'Failed to delete user')
    }
  }

  const handleExportCSV = () => {
    window.open(`/api/admin/export?token=${encodeURIComponent(token)}&tz=${encodeURIComponent(effectiveTz)}`, '_blank')
  }

  const connectedPcStats = connectedPcTelemetry || remoteGpuTestResult
  const detectedCores = connectedPcStats?.specs?.total_cores || connectedPcStats?.limits?.total_cores || 16
  const detectedRamMb = connectedPcStats?.specs?.total_ram_mb || connectedPcStats?.ram?.total_mb || connectedPcStats?.limits?.total_ram_mb || 32768
  const detectedGpuName = connectedPcStats?.specs?.gpu_name || connectedPcStats?.gpu?.name || remoteGpuTestResult?.gpu_name || 'NVIDIA CUDA'
  const detectedCpuModel = connectedPcStats?.specs?.cpu_model || connectedPcStats?.cpu?.model || 'PC Multi-Core Processor'

  return (
    <div className="admin-layout" data-theme={theme}>
      {/* Top Navigation Bar */}
      <header className="admin-navbar">
        <div className="admin-brand">
          <div className="admin-brand-icon">
            <SangitaLogo size={28} />
          </div>
          <div>
            <div className="admin-brand-title">Sangita Admin Console</div>
          </div>
          <div className="admin-live-pill">
            <span className="live-dot-pulse" />
            <span>Active Telemetry</span>
          </div>
        </div>

        <div className="admin-navbar-actions">
          <button className="admin-nav-btn primary" onClick={onBackToPlayer} title="Return to Music Player" data-testid="admin-back-btn">
            <BackIcon />
            <span>Back to Player</span>
          </button>
          <ThemeSelector
            theme={theme}
            onSelectTheme={onSelectTheme || setTheme}
            onCycleTheme={onCycleTheme}
            ThemeIcon={ThemeIcon}
          />
          <button className="admin-nav-btn" onClick={onLogout} title="Sign Out">
            <span>Logout</span>
          </button>
        </div>
      </header>

      {/* Subheader Navigation & Toolbar */}
      <div className="admin-controls-bar">
        <nav className="admin-tabs-nav" aria-label="Admin Navigation">
          <div
            className="admin-tabs-list"
            role="tablist"
            aria-label="Admin Sections"
            onKeyDown={handleTabKeyDown}
          >
            {TABS.map((tab) => {
              const isSelected = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  ref={el => (tabRefs.current[tab.id] = el)}
                  role="tab"
                  id={`admin-tab-${tab.id}`}
                  aria-controls={`admin-panel-${tab.id}`}
                  aria-selected={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  className={`admin-tab-btn ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab(tab.id)
                    setSelectedUser(null)
                    setError('')
                    setRetryAction(null)
                  }}
                  data-testid={tab.testId}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </div>
        </nav>

        {(activeTab === 'analytics' || activeTab === 'music') && !selectedUser && (
          <div className="admin-timeframe-toolbar" role="toolbar" aria-label="Analytics Filters Toolbar">
            <div className="timeframe-pill-group" role="group" aria-label="Timeframe selection">
              {['24h', '7d', '30d', '90d', 'all', 'custom'].map((tf) => (
                <button
                  key={tf}
                  className={`timeframe-pill ${timeframe === tf ? 'active' : ''}`}
                  onClick={() => setTimeframe(tf)}
                  data-testid={`timeframe-btn-${tf}`}
                  aria-pressed={timeframe === tf}
                >
                  {tf === '24h' ? '24 Hours' : tf === '7d' ? '7 Days' : tf === '30d' ? '30 Days' : tf === '90d' ? '90 Days' : tf === 'all' ? 'All Time' : 'Custom'}
                </button>
              ))}
            </div>

            {timeframe === 'custom' && (
              <div className="custom-range-inputs">
                <input type="date" value={customStartDate} onChange={e => setCustomStartDate(e.target.value)} title="Start Date" aria-label="Start Date" />
                <span>to</span>
                <input type="date" value={customEndDate} onChange={e => setCustomEndDate(e.target.value)} title="End Date" aria-label="End Date" />
                <button className="admin-nav-btn" onClick={fetchAnalytics}>Apply</button>
              </div>
            )}

            <div className="admin-tz-wrapper">
              <label htmlFor="admin-tz-select" className="admin-tz-label">TZ:</label>
              <select
                id="admin-tz-select"
                value={timezone}
                onChange={e => setTimezone(e.target.value)}
                className="admin-select-input admin-tz-select"
                title="Select Timezone (Default: IST / Asia/Kolkata)"
                aria-label="Select Timezone"
                data-testid="admin-tz-select"
              >
                <option value="Asia/Kolkata">IST · Kolkata (+5:30)</option>
                <option value="UTC">UTC · GMT (0:00)</option>
                <option value="auto">Auto (Browser: {browserTz})</option>
                <option value="America/New_York">EST · New York</option>
                <option value="America/Los_Angeles">PST · Los Angeles</option>
                <option value="America/Chicago">CST · Chicago</option>
                <option value="Europe/London">GMT/BST · London</option>
                <option value="Europe/Paris">CET · Paris</option>
                <option value="Europe/Berlin">CET · Berlin</option>
                <option value="Asia/Dubai">GST · Dubai (+4:00)</option>
                <option value="Asia/Singapore">SGT · Singapore (+8:00)</option>
                <option value="Asia/Tokyo">JST · Tokyo (+9:00)</option>
                <option value="Australia/Sydney">AEST · Sydney (+10:00)</option>
              </select>
            </div>

            <button className="admin-nav-btn" onClick={fetchAnalytics} title="Refresh Telemetry" aria-label="Refresh Telemetry">
              <RefreshIcon />
            </button>
            <button className="admin-nav-btn" onClick={handleExportCSV} title="Export CSV Report" aria-label="Export CSV Report" data-testid="admin-export-btn">
              <DownloadIcon />
              <span>Export CSV</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      <main className="admin-content" role="tabpanel" id={`admin-panel-${activeTab}`} aria-labelledby={`admin-tab-${activeTab}`} tabIndex={0}>
        {!selectedUser && (
          <div className="admin-page-header">
            <div className="admin-page-header-text">
              <h1 className="admin-page-title">
                {activeTab === 'analytics' && 'Overview'}
                {activeTab === 'library-org' && 'Library Organization'}
                {activeTab === 'music' && 'Music & Catalog'}
                {activeTab === 'live' && 'Activity'}
                {activeTab === 'users' && 'Users'}
                {activeTab === 'lyrics' && 'Lyrics Engine'}
                {activeTab === 'system' && 'System Health'}
              </h1>
              <p className="admin-page-desc">
                {activeTab === 'analytics' && 'Monitor key listening trends, session activity, and audience metrics.'}
                {activeTab === 'library-org' && 'Classify source audio folders, manage catalog artists, and audit global playlists.'}
                {activeTab === 'music' && 'Inspect top tracks, artists, playlists, and library engagement.'}
                {activeTab === 'live' && 'Inspect real-time listening sessions, active streams, and audit logs.'}
                {activeTab === 'users' && 'Create, edit, and manage user accounts and access permissions.'}
                {activeTab === 'lyrics' && 'Configure and run automated Whisper lyrics generation jobs.'}
                {activeTab === 'system' && 'Inspect server health, storage, audio codecs, and technical diagnostics.'}
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="alert-banner error" role="alert">
            <span>{error}</span>
            {retryAction?.run && (
              <button
                className="admin-retry-btn"
                onClick={() => {
                  const fn = retryAction.run
                  setRetryAction(null); setError(''); fn()
                }}
              >
                Retry
              </button>
            )}
          </div>
        )}
        {success && <div className="alert-banner success" role="status">{success}</div>}

        {selectedUser ? (
          <UserDetailProfile
            selectedUser={selectedUser}
            userDetailStats={userDetailStats}
            onBack={() => { setSelectedUser(null); setUserDetailStats(null) }}
            getUserLiveStatus={getUserLiveStatus}
            openEditUserModal={openEditUserModal}
            detailTimeframe={detailTimeframe}
            setDetailTimeframe={setDetailTimeframe}
            effectiveTz={effectiveTz}
          />
        ) : activeTab === 'analytics' ? (
          <OverviewTab
            analytics={analytics}
            analyticsLoading={analyticsLoading}
            analyticsError={analyticsError}
            analyticsMetric={analyticsMetric}
            setAnalyticsMetric={setAnalyticsMetric}
            fetchAnalytics={fetchAnalytics}
            timeframe={timeframe}
            effectiveTz={effectiveTz}
          />
        ) : activeTab === 'library-org' ? (
          <LibraryOrgTab
            folders={folders}
            foldersLoading={foldersLoading}
            foldersError={foldersError}
            folderStats={folderStats}
            fetchFolders={fetchFolders}
            handleOpenClassifyModal={handleOpenClassifyModal}
            users={users}
            adminPlaylists={adminPlaylists}
            filteredPlaylists={filteredPlaylists}
            playlistsLoading={playlistsLoading}
            playlistsError={playlistsError}
            playlistSearch={playlistSearch}
            setPlaylistSearch={setPlaylistSearch}
            playlistVisibilityFilter={playlistVisibilityFilter}
            setPlaylistVisibilityFilter={setPlaylistVisibilityFilter}
            fetchAdminPlaylists={fetchAdminPlaylists}
            handleOpenDeletePlaylist={handleOpenDeletePlaylist}
            artists={artists}
            artistsLoading={artistsLoading}
            artistsError={artistsError}
            fetchArtists={fetchArtists}
            setArtistModal={setArtistModal}
            timezone={timezone}
          />
        ) : activeTab === 'music' ? (
          <MusicTab
            analytics={analytics}
            analyticsLoading={analyticsLoading}
            analyticsError={analyticsError}
            fetchAnalytics={fetchAnalytics}
            adminPlaylists={adminPlaylists}
            playlistsLoading={playlistsLoading}
            playlistsError={playlistsError}
            fetchAdminPlaylists={fetchAdminPlaylists}
            handleToggleAdminPlaylistVisibility={handleToggleAdminPlaylistVisibility}
            handleOpenAccessModal={handleOpenAccessModal}
            effectiveTz={effectiveTz}
            timeframe={timeframe}
          />
        ) : activeTab === 'live' ? (
          <ActivityTab
            analytics={analytics}
            analyticsLoading={analyticsLoading}
            analyticsError={analyticsError}
            fetchAnalytics={fetchAnalytics}
            logs={logs}
            logsLoading={logsLoading}
            logsError={logsError}
            logsPage={logsPage}
            logsTotalPages={logsTotalPages}
            logsTotalCount={logsTotalCount}
            logsSearch={logsSearch}
            setLogsSearch={setLogsSearch}
            logsUserFilter={logsUserFilter}
            setLogsUserFilter={setLogsUserFilter}
            users={users}
            fetchLogs={fetchLogs}
            handleExportCSV={handleExportCSV}
            effectiveTz={effectiveTz}
            timeframe={timeframe}
          />
        ) : activeTab === 'users' ? (
          <UsersTab
            analytics={analytics}
            usersLoading={usersLoading}
            usersError={usersError}
            filteredUsers={filteredUsers}
            userSearchQuery={userSearchQuery}
            setUserSearchQuery={setUserSearchQuery}
            roleFilter={roleFilter}
            setRoleFilter={setRoleFilter}
            statusFilter={statusFilter}
            setStatusFilter={setStatusFilter}
            sortBy={sortBy}
            setSortBy={setSortBy}
            fetchUsers={fetchUsers}
            openAddUserModal={openAddUserModal}
            openEditUserModal={openEditUserModal}
            handleDeleteUser={handleDeleteUser}
            getUserLiveStatus={getUserLiveStatus}
            onSelectUser={(uname) => { setSelectedUser(uname); setDetailTimeframe('7d') }}
            timeframe={timeframe}
          />
        ) : activeTab === 'lyrics' ? (
          <LyricsTab
            lyricsStatus={lyricsStatus}
            lyricsConfig={lyricsConfig}
            setLyricsConfig={setLyricsConfig}
            lyricsActionLoading={lyricsActionLoading}
            handleStartLyricsWorker={handleStartLyricsWorker}
            handleStopLyricsWorker={handleStopLyricsWorker}
            availablePlaylists={availablePlaylists}
            availableSongList={availableSongList}
            lyricsLogs={lyricsLogs}
            lyricsLogsLoading={lyricsLogsLoading}
            lyricsLogSearch={lyricsLogSearch}
            setLyricsLogSearch={setLyricsLogSearch}
            lyricsLogFilter={lyricsLogFilter}
            setLyricsLogFilter={setLyricsLogFilter}
            fetchLyricsLogs={fetchLyricsLogs}
            handleRetrySong={handleRetrySong}
            handleOpenEditLyrics={handleOpenEditLyrics}
            remoteGpuTestLoading={remoteGpuTestLoading}
            remoteGpuTestResult={remoteGpuTestResult}
            handleTestRemoteGpu={handleTestRemoteGpu}
            connectedPcStats={connectedPcStats}
            connectedPcLoading={connectedPcLoading}
            fetchConnectedPcTelemetry={fetchConnectedPcTelemetry}
            detectedCores={detectedCores}
            detectedRamMb={detectedRamMb}
            detectedGpuName={detectedGpuName}
            detectedCpuModel={detectedCpuModel}
            nodeOpStatus={nodeOpStatus}
            handleRemotePrime={handleRemotePrime}
            handleRemotePurge={handleRemotePurge}
            handleSyncRemoteSettings={handleSyncRemoteSettings}
            effectiveTz={effectiveTz}
          />
        ) : (
          <SystemHealthTab
            token={token}
            analytics={analytics}
            lyricsStatus={lyricsStatus}
            onRefreshAnalytics={fetchAnalytics}
          />
        )}
      </main>

      <AdminModals
        showUserModal={showUserModal}
        setShowUserModal={setShowUserModal}
        isEditingUser={isEditingUser}
        formUsername={formUsername}
        setFormUsername={setFormUsername}
        formPassword={formPassword}
        setFormPassword={setFormPassword}
        formRole={formRole}
        setFormRole={setFormRole}
        formAllowedAll={formAllowedAll}
        setFormAllowedAll={setFormAllowedAll}
        formAllowedPlaylists={formAllowedPlaylists}
        playlistNames={playlistNames}
        handlePlaylistCheckbox={handlePlaylistCheckbox}
        handleSaveUser={handleSaveUser}
        lyricsEditModal={lyricsEditModal}
        setLyricsEditModal={setLyricsEditModal}
        handleSaveLyrics={handleSaveLyrics}
        remoteModelModalOpen={remoteModelModalOpen}
        setRemoteModelModalOpen={setRemoteModelModalOpen}
        lyricsConfig={lyricsConfig}
        setLyricsConfig={setLyricsConfig}
        lyricsActionLoading={lyricsActionLoading}
        handleStartLyricsWorker={handleStartLyricsWorker}
        classifyModal={classifyModal}
        setClassifyModal={setClassifyModal}
        artists={artists}
        handleSaveClassification={handleSaveClassification}
        artistModal={artistModal}
        setArtistModal={setArtistModal}
        handleCreateArtist={handleCreateArtist}
        deletePlaylistDialog={deletePlaylistDialog}
        setDeletePlaylistDialog={setDeletePlaylistDialog}
        handleConfirmDeletePlaylist={handleConfirmDeletePlaylist}
        accessModal={accessModal}
        setAccessModal={setAccessModal}
        handleGrantUserAccess={handleGrantUserAccess}
        handleRevokeUserAccess={handleRevokeUserAccess}
      />
    </div>
  )
}

export default function AdminDashboard(props) {
  const existingClient = useContext(QueryClientContext)
  const fallbackClientRef = useRef(null)
  if (!existingClient && !fallbackClientRef.current) {
    fallbackClientRef.current = createSangitaQueryClient()
  }

  if (existingClient) {
    return <AdminDashboardInner {...props} />
  }
  return (
    <QueryClientProvider client={fallbackClientRef.current}>
      <AdminDashboardInner {...props} />
    </QueryClientProvider>
  )
}
