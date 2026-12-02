import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'
import React from 'react'
import App from '../App.jsx'

vi.mock('../hooks/useDeviceSync.js', () => ({
  useDeviceSync: () => ({
    devices: [],
    isActiveDevice: true,
    setIsActiveDevice: vi.fn(),
    syncState: null,
    setSyncState: vi.fn(),
    broadcastState: vi.fn(),
    transferPlayback: vi.fn(),
    sendRemoteControl: vi.fn(),
    claimActiveDevice: vi.fn(),
    getMyDeviceId: () => 'web',
    transferStatus: 'idle',
    retryTransfer: vi.fn(),
    isConnected: true,
    isConnecting: false,
    connectError: null,
    reconnect: vi.fn(),
  }),
}))

function createDeferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  promise.catch(() => {})
  return { promise, resolve, reject }
}

describe('Phase 3: Web Account Isolation on Sign-out and Sign-in', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    vi.restoreAllMocks()
  })

  it('signs out of account A with pending initial requests, signs in to B, delivers late responses (including 401s); B stays signed in and sees only B data', async () => {
    // 1. Setup account A in localStorage
    localStorage.setItem('sangita_token', 'token-A')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    const deferredMeA = createDeferred()
    const deferredPlaylistsA = createDeferred()
    const deferredFavoritesA = createDeferred()
    const deferredStatsA = createDeferred()

    global.fetch = vi.fn().mockImplementation((url, options = {}) => {
      const authHeader = options.headers?.Authorization || ''

      // Account A requests (token-A)
      if (authHeader.includes('token-A')) {
        if (url.includes('/api/me')) {
          return deferredMeA.promise
        }
        if (url.includes('/api/favorites')) {
          return deferredFavoritesA.promise
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return deferredPlaylistsA.promise
        }
        if (url.includes('/api/user/stats')) {
          return deferredStatsA.promise
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      // Login request
      if (url.includes('/api/login') || url.includes('/api/auth/login')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            token: 'token-B',
            username: 'bob',
            role: 'user'
          })
        })
      }

      // Account B requests (token-B)
      if (authHeader.includes('token-B')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'bob', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url.includes('/api/favorites')) {
          return Promise.resolve({
            ok: true,
            json: async () => ['Bob/Bob Song 1.mp3']
          })
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              'Bob Playlists': ['Bob/Bob Song 1.mp3']
            })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              'Bob/Bob Song 1.mp3': { title: 'Bob Song 1', artist: 'Bob Artist' }
            })
          })
        }
        if (url.includes('/api/v2/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => [
              {
                id: 'bob-pl-1',
                title: 'Bob Playlists',
                owner: 'bob',
                is_owner: true,
                tracks: [{ path: 'Bob/Bob Song 1.mp3', title: 'Bob Song 1', artist: 'Bob Artist' }]
              }
            ]
          })
        }
        if (url.includes('/api/user/stats')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              username: 'bob',
              top_tracks: [
                { path: 'Bob/Bob Song 1.mp3', name: 'Bob Song 1', artist: 'Bob Artist', playlist: 'Bob Playlists' }
              ]
            })
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      return Promise.resolve({ ok: true, json: async () => ({}) })
    })

    // Render App as Alice (Account A)
    render(<App />)

    // Ensure Alice's initial playlist and favorites requests actually start
    await waitFor(() => {
      const calls = global.fetch.mock.calls.map(c => c[0])
      expect(calls.some(u => u.includes('/api/playlists'))).toBe(true)
      expect(calls.some(u => u.includes('/api/favorites'))).toBe(true)
    })

    // Open User profile dropdown and sign out while A's requests are in-flight
    await waitFor(() => {
      expect(screen.getByTestId('header-user-profile')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('header-user-profile'))
    const logoutBtn = await screen.findByTestId('dropdown-logout-btn')
    fireEvent.click(logoutBtn)

    // Verify App has transitioned to Login screen
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument()
    })

    // Verify auth keys were removed from localStorage
    expect(localStorage.getItem('sangita_token')).toBeNull()

    // Sign in as Bob (Account B)
    const usernameInput = screen.getByTestId('login-username-input')
    const passwordInput = screen.getByTestId('login-password-input')
    fireEvent.change(usernameInput, { target: { value: 'bob' } })
    fireEvent.change(passwordInput, { target: { value: 'password123' } })

    const signInBtn = screen.getByRole('button', { name: /sign in/i })
    fireEvent.click(signInBtn)

    // Wait for Bob's library to load
    await waitFor(() => {
      expect(screen.getAllByText('Bob Playlists').length).toBeGreaterThanOrEqual(1)
    })
    expect(screen.getByText('Bob Song 1')).toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')

    // Now deliver Account A's requests LATE (including 401s)
    await act(async () => {
      const err401 = new Error('401')
      err401.status = 401

      // 401 from A's stale /api/me request
      deferredMeA.reject(err401)

      // 401 from A's stale favorites request
      deferredFavoritesA.reject(err401)

      // Stale stats from A
      deferredStatsA.resolve({
        ok: true,
        json: async () => ({
          username: 'alice',
          top_tracks: [
            { path: 'Alice/secret.mp3', name: 'Alice Private Track', artist: 'Alice Artist' }
          ]
        })
      })

      // Stale playlists from A
      deferredPlaylistsA.resolve({
        ok: true,
        json: async () => ({
          'Alice Secret Playlist': ['Alice/secret.mp3']
        })
      })
    })

    // Advance any pending timers or promise ticks
    await new Promise(r => setTimeout(r, 50))

    // Assertions:
    // 1. Account B must STAY signed in despite A's 401s!
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')

    // 2. Account B must see ONLY B's data: active playlist, tracks, favorites, and queue are untouched
    expect(screen.getAllByText('Bob Playlists').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Bob Song 1')).toBeInTheDocument()
    expect(screen.queryByText('Alice Secret Playlist')).not.toBeInTheDocument()
    expect(screen.queryByText('Alice Private Track')).not.toBeInTheDocument()
    expect(screen.queryByText('Alice/secret.mp3')).not.toBeInTheDocument()
  })

  it('guards playlist detail response when Alice opens playlist, signs out before load, and signs in to B', async () => {
    localStorage.setItem('sangita_token', 'token-A')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    const deferredPlaylistDetailA = createDeferred()

    global.fetch = vi.fn().mockImplementation((url, options = {}) => {
      const authHeader = options.headers?.Authorization || ''

      if (authHeader.includes('token-A')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'alice', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url.includes('/api/favorites')) {
          return Promise.resolve({ ok: true, json: async () => [] })
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Alice Playlist': ['Alice/song.mp3'] })
          })
        }
        if (url === '/api/v2/playlists') {
          return Promise.resolve({
            ok: true,
            json: async () => [{ id: 'alice-detail-pl', title: 'Alice Detail Playlist', owner: 'alice', is_owner: true }]
          })
        }
        if (url.includes('/api/v2/playlists/alice-detail-pl')) {
          return deferredPlaylistDetailA.promise
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      if (url.includes('/api/login') || url.includes('/api/auth/login')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'token-B', username: 'bob', role: 'user' })
        })
      }

      if (authHeader.includes('token-B')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'bob', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url.includes('/api/favorites')) {
          return Promise.resolve({ ok: true, json: async () => ['Bob/Bob Song 1.mp3'] })
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Bob Playlists': ['Bob/Bob Song 1.mp3'] })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Bob/Bob Song 1.mp3': { title: 'Bob Song 1', artist: 'Bob Artist' } })
          })
        }
        if (url.includes('/api/v2/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => [
              {
                id: 'bob-pl-1',
                title: 'Bob Playlists',
                owner: 'bob',
                is_owner: true,
                tracks: [{ path: 'Bob/Bob Song 1.mp3', title: 'Bob Song 1', artist: 'Bob Artist' }]
              }
            ]
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      return Promise.resolve({ ok: true, json: async () => ({}) })
    })

    render(<App />)

    // Wait for Alice's library to load and playlist to be clickable
    const alicePlBtn = await screen.findByText('Alice Detail Playlist')
    fireEvent.click(alicePlBtn)

    // Verify detail request is in-flight
    await waitFor(() => {
      const calls = global.fetch.mock.calls.map(c => c[0])
      expect(calls.some(u => u.includes('/api/v2/playlists/alice-detail-pl'))).toBe(true)
    })

    // Sign Alice out while detail request is in flight
    fireEvent.click(screen.getByTestId('header-user-profile'))
    const logoutBtn = await screen.findByTestId('dropdown-logout-btn')
    fireEvent.click(logoutBtn)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument()
    })

    // Sign Bob in
    fireEvent.change(screen.getByTestId('login-username-input'), { target: { value: 'bob' } })
    fireEvent.change(screen.getByTestId('login-password-input'), { target: { value: 'password123' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    await waitFor(() => {
      expect(screen.getAllByText('Bob Playlists').length).toBeGreaterThanOrEqual(1)
    })
    expect(screen.getByText('Bob Song 1')).toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')

    // Deliver Alice's late detail response (can resolve or reject 401)
    await act(async () => {
      const err401 = new Error('401')
      err401.status = 401
      deferredPlaylistDetailA.reject(err401)
    })

    await new Promise(r => setTimeout(r, 50))

    // Bob stays signed in and queue/tracks/active playlist are untouched
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')
    expect(screen.getAllByText('Bob Playlists').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Bob Song 1')).toBeInTheDocument()
    expect(screen.queryByText('Alice Detail Playlist')).not.toBeInTheDocument()
  })

  it('guards favorite toggle POST when Alice clicks favorite, signs out before response, and Bob signs in viewing Favorites (delayed success)', async () => {
    localStorage.setItem('sangita_token', 'token-A')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    const deferredFavSetA = createDeferred()
    let favSetSignalA = null

    global.fetch = vi.fn().mockImplementation((url, options = {}) => {
      const authHeader = options.headers?.Authorization || ''

      if (authHeader.includes('token-A')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'alice', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url === '/api/favorites') {
          return Promise.resolve({ ok: true, json: async () => [] })
        }
        if (url === '/api/favorites/set') {
          favSetSignalA = options.signal
          return deferredFavSetA.promise
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Alice Playlist': ['Alice/Alice Song.mp3'], Favorites: [] })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Alice/Alice Song.mp3': { title: 'Alice Song', artist: 'Alice Artist' } })
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      if (url.includes('/api/login') || url.includes('/api/auth/login')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'token-B', username: 'bob', role: 'user' })
        })
      }

      if (authHeader.includes('token-B')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'bob', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url === '/api/favorites') {
          return Promise.resolve({ ok: true, json: async () => ['Bob/Bob Fav Song.mp3'] })
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              Favorites: ['Bob/Bob Fav Song.mp3'],
              'Bob Playlist': ['Bob/Bob Fav Song.mp3']
            })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Bob/Bob Fav Song.mp3': { title: 'Bob Fav Song', artist: 'Bob Artist' } })
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      return Promise.resolve({ ok: true, json: async () => ({}) })
    })

    render(<App />)

    // Wait for Alice's track to appear and click favorite via track action menu
    const aliceTrack = await screen.findByText('Alice Song')
    expect(aliceTrack).toBeInTheDocument()
    const moreBtn = await screen.findByTestId('track-more-btn')
    fireEvent.click(moreBtn)
    const favBtn = await screen.findByTestId('track-action-fav')
    fireEvent.click(favBtn)

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/favorites/set',
        expect.objectContaining({
          method: 'POST',
          signal: expect.any(AbortSignal)
        })
      )
    })

    // Alice signs out while favorite POST is pending
    fireEvent.click(screen.getByTestId('header-user-profile'))
    const logoutBtn = await screen.findByTestId('dropdown-logout-btn')
    fireEvent.click(logoutBtn)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument()
    })
    expect(favSetSignalA?.aborted).toBe(true)

    // Bob signs in and opens Favorites
    fireEvent.change(screen.getByTestId('login-username-input'), { target: { value: 'bob' } })
    fireEvent.change(screen.getByTestId('login-password-input'), { target: { value: 'password123' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    const bobFavSidebar = await screen.findByTestId('sidebar-playlist-Favorites')
    fireEvent.click(bobFavSidebar)

    await waitFor(() => {
      expect(screen.getByText('Bob Fav Song')).toBeInTheDocument()
    })

    // Deliver Alice's delayed favorite POST resolution
    await act(async () => {
      deferredFavSetA.resolve({
        ok: true,
        status: 200,
        json: async () => ({ favorites: ['Alice/Alice Song.mp3'] })
      })
    })

    await new Promise(r => setTimeout(r, 50))

    // Bob stays signed in, Favorites queue still shows Bob Fav Song and never Alice Song
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')
    expect(screen.getByText('Bob Fav Song')).toBeInTheDocument()
    expect(screen.queryByText('Alice Song')).not.toBeInTheDocument()
    expect(screen.queryByText('Alice/Alice Song.mp3')).not.toBeInTheDocument()

    // Bob's track should still be favorited
    const bobMoreBtn = await screen.findByTestId('track-more-btn')
    fireEvent.click(bobMoreBtn)
    const bobFavAction = await screen.findByTestId('track-action-fav')
    expect(bobFavAction.getAttribute('title')).toMatch(/Remove from favorites/i)
  })

  it('guards favorite toggle POST 401 when Alice clicks favorite, signs out before 401 arrives, and Bob signs in viewing Favorites', async () => {
    localStorage.setItem('sangita_token', 'token-A')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    const deferredFavSetA = createDeferred()

    global.fetch = vi.fn().mockImplementation((url, options = {}) => {
      const authHeader = options.headers?.Authorization || ''

      if (authHeader.includes('token-A')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'alice', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url === '/api/favorites') {
          return Promise.resolve({ ok: true, json: async () => [] })
        }
        if (url === '/api/favorites/set') {
          return deferredFavSetA.promise
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Alice Playlist': ['Alice/Alice Song.mp3'], Favorites: [] })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Alice/Alice Song.mp3': { title: 'Alice Song', artist: 'Alice Artist' } })
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      if (url.includes('/api/login') || url.includes('/api/auth/login')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'token-B', username: 'bob', role: 'user' })
        })
      }

      if (authHeader.includes('token-B')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'bob', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url === '/api/favorites') {
          return Promise.resolve({ ok: true, json: async () => ['Bob/Bob Fav Song.mp3'] })
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              Favorites: ['Bob/Bob Fav Song.mp3'],
              'Bob Playlist': ['Bob/Bob Fav Song.mp3']
            })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Bob/Bob Fav Song.mp3': { title: 'Bob Fav Song', artist: 'Bob Artist' } })
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      return Promise.resolve({ ok: true, json: async () => ({}) })
    })

    render(<App />)

    await screen.findByText('Alice Song')
    fireEvent.click(await screen.findByTestId('track-more-btn'))
    fireEvent.click(await screen.findByTestId('track-action-fav'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/favorites/set', expect.anything())
    })

    // Alice signs out before 401 arrives
    fireEvent.click(screen.getByTestId('header-user-profile'))
    fireEvent.click(await screen.findByTestId('dropdown-logout-btn'))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument()
    })

    // Bob signs in and views Favorites
    fireEvent.change(screen.getByTestId('login-username-input'), { target: { value: 'bob' } })
    fireEvent.change(screen.getByTestId('login-password-input'), { target: { value: 'password123' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    fireEvent.click(await screen.findByTestId('sidebar-playlist-Favorites'))
    await waitFor(() => {
      expect(screen.getByText('Bob Fav Song')).toBeInTheDocument()
    })

    // Alice's delayed POST resolves with HTTP 401
    await act(async () => {
      deferredFavSetA.resolve({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Unauthorized' })
      })
    })

    await new Promise(r => setTimeout(r, 50))

    // Bob must NOT be logged out and Bob's Favorites queue must remain intact
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')
    expect(screen.getByText('Bob Fav Song')).toBeInTheDocument()
  })

  function setupTwoAccountDiscoverMock({
    deferredSaveA,
    deferredCloneA,
    onSaveCallA,
    onCloneCallA,
    onFallbackPost,
  } = {}) {
    const publicPlaylist = {
      id: 'pub-1',
      title: 'Alice Discover Mix',
      name: 'Alice Discover Mix',
      owner: 'curator',
      curator: 'curator',
      visibility: 'public',
      is_public: true,
      is_saved: false,
      track_count: 1,
      tracks: [{ path: 'Curator/Curator Track.mp3', title: 'Curator Track', artist: 'Curator' }]
    }

    global.fetch = vi.fn().mockImplementation((url, options = {}) => {
      const authHeader = options.headers?.Authorization || ''

      if (authHeader.includes('token-A')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'alice', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url === '/api/favorites') {
          return Promise.resolve({ ok: true, json: async () => [] })
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists?')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Alice Playlist': ['Alice/Alice Song.mp3'], Favorites: [] })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Alice/Alice Song.mp3': { title: 'Alice Song', artist: 'Alice Artist' } })
          })
        }
        if (url === '/api/v2/artists') {
          return Promise.resolve({ ok: true, json: async () => [] })
        }
        if (url === '/api/v2/playlists?discover=true') {
          return Promise.resolve({ ok: true, json: async () => [publicPlaylist] })
        }
        if (url === '/api/v2/playlists/pub-1/save') {
          onSaveCallA?.(options)
          return deferredSaveA ? deferredSaveA.promise : Promise.resolve({ ok: true, json: async () => ({ status: 'saved' }) })
        }
        if (url === '/api/v2/playlists/pub-1/clone') {
          onCloneCallA?.(options)
          return deferredCloneA ? deferredCloneA.promise : Promise.resolve({ ok: true, json: async () => ({ id: 'cloned-1', title: 'Alice Discover Mix' }) })
        }
        if (url === '/api/v2/playlists/pub-1') {
          return Promise.resolve({ ok: true, json: async () => publicPlaylist })
        }
        if ((url === '/api/v2/playlists' || url === '/api/user-playlists/batch') && options.method === 'POST') {
          onFallbackPost?.(url, options)
        }
        if (url === '/api/v2/playlists') {
          return Promise.resolve({
            ok: true,
            json: async () => [{ id: 'alice-pl-1', title: 'Alice Playlist', owner: 'alice', is_owner: true }]
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      if (url.includes('/api/login') || url.includes('/api/auth/login')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'token-B', username: 'bob', role: 'user' })
        })
      }

      if (authHeader.includes('token-B')) {
        if (url.includes('/api/me')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ username: 'bob', role: 'user', rules: { allowed_playlists: ['*'] } })
          })
        }
        if (url === '/api/favorites') {
          return Promise.resolve({ ok: true, json: async () => ['Bob/Bob Song 1.mp3'] })
        }
        if (url === '/api/playlists' || url.startsWith('/api/playlists?')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Bob Playlists': ['Bob/Bob Song 1.mp3'], Favorites: ['Bob/Bob Song 1.mp3'] })
          })
        }
        if (url.includes('/api/track-metadata')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ 'Bob/Bob Song 1.mp3': { title: 'Bob Song 1', artist: 'Bob Artist' } })
          })
        }
        if (url === '/api/v2/playlists') {
          return Promise.resolve({
            ok: true,
            json: async () => [
              {
                id: 'bob-pl-1',
                title: 'Bob Playlists',
                owner: 'bob',
                is_owner: true,
                tracks: [{ path: 'Bob/Bob Song 1.mp3', title: 'Bob Song 1', artist: 'Bob Artist' }]
              }
            ]
          })
        }
        if (url === '/api/v2/playlists?discover=true') {
          return Promise.resolve({ ok: true, json: async () => [] })
        }
        return Promise.resolve({ ok: true, json: async () => ({}) })
      }

      return Promise.resolve({ ok: true, json: async () => ({}) })
    })
  }

  async function signOutAliceAndSignInBob() {
    fireEvent.click(screen.getByTestId('header-user-profile'))
    fireEvent.click(await screen.findByTestId('dropdown-logout-btn'))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument()
    })

    fireEvent.change(screen.getByTestId('login-username-input'), { target: { value: 'bob' } })
    fireEvent.change(screen.getByTestId('login-password-input'), { target: { value: 'password123' } })
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

    await waitFor(() => {
      expect(screen.getAllByText('Bob Playlists').length).toBeGreaterThanOrEqual(1)
    })
    expect(screen.getByText('Bob Song 1')).toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')
  }

  function assertBobIntactWithoutAliceLeak() {
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument()
    expect(localStorage.getItem('sangita_token')).toBe('token-B')
    expect(screen.getAllByText('Bob Playlists').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Bob Song 1')).toBeInTheDocument()
    expect(screen.queryByText('Alice Discover Mix')).not.toBeInTheDocument()
    expect(screen.queryByText('Curator Track')).not.toBeInTheDocument()
    expect(screen.queryByText(/Saved "Alice Discover Mix"/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Added "Alice Discover Mix"/i)).not.toBeInTheDocument()
  }

  it.each([
    ['delayed 200', (d) => d.resolve({ ok: true, status: 200, json: async () => ({ status: 'saved' }) })],
    ['delayed 401', (d) => d.resolve({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) })],
    ['network failure', (d) => d.reject(new TypeError('Network failure'))],
  ])('guards bookmark save (%s) from Hero when Alice signs out and Bob signs in', async (_label, settle) => {
    localStorage.setItem('sangita_token', 'token-A')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    const deferredSaveA = createDeferred()
    let saveSignalA = null
    setupTwoAccountDiscoverMock({
      deferredSaveA,
      onSaveCallA: (opts) => { saveSignalA = opts.signal },
    })

    render(<App />)

    fireEvent.click(await screen.findByTestId('sidebar-discover-btn'))
    fireEvent.click(await screen.findByTestId('public-playlist-card-pub-1'))
    fireEvent.click(await screen.findByTestId('hero-more-btn'))
    fireEvent.click(await screen.findByTestId('hero-menu-save-btn'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v2/playlists/pub-1/save',
        expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) })
      )
    })

    await signOutAliceAndSignInBob()
    expect(saveSignalA?.aborted).toBe(true)

    await act(async () => {
      settle(deferredSaveA)
    })
    await new Promise(r => setTimeout(r, 50))

    assertBobIntactWithoutAliceLeak()
  })

  it.each([
    ['delayed 200', (d) => d.resolve({ ok: true, status: 200, json: async () => ({ status: 'saved' }) })],
    ['delayed 401', (d) => d.resolve({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) })],
    ['network failure', (d) => d.reject(new TypeError('Network failure'))],
  ])('guards DiscoverView bookmark save (%s) when Alice signs out and Bob signs in', async (_label, settle) => {
    localStorage.setItem('sangita_token', 'token-A')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    const deferredSaveA = createDeferred()
    let saveSignalA = null
    setupTwoAccountDiscoverMock({
      deferredSaveA,
      onSaveCallA: (opts) => { saveSignalA = opts.signal },
    })

    render(<App />)

    fireEvent.click(await screen.findByTestId('sidebar-discover-btn'))
    const pubCard = await screen.findByTestId('public-playlist-card-pub-1')
    fireEvent.click(within(pubCard).getByTestId('discover-add-playlist-btn'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v2/playlists/pub-1/save',
        expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) })
      )
    })

    await signOutAliceAndSignInBob()
    expect(saveSignalA?.aborted).toBe(true)

    await act(async () => {
      settle(deferredSaveA)
    })
    await new Promise(r => setTimeout(r, 50))

    assertBobIntactWithoutAliceLeak()
  })

  it.each([
    ['delayed 200', (d) => d.resolve({ ok: true, status: 200, json: async () => ({ id: 'cloned-1', title: 'Alice Discover Mix' }) })],
    ['delayed 401', (d) => d.resolve({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) })],
    ['network failure', (d) => d.reject(new TypeError('Network failure'))],
  ])('guards private copy Save to My Playlists (%s) when Alice signs out and Bob signs in', async (_label, settle) => {
    localStorage.setItem('sangita_token', 'token-A')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    const deferredCloneA = createDeferred()
    let cloneSignalA = null
    const fallbackPostSpy = vi.fn()
    setupTwoAccountDiscoverMock({
      deferredCloneA,
      onCloneCallA: (opts) => { cloneSignalA = opts.signal },
      onFallbackPost: fallbackPostSpy,
    })

    render(<App />)

    fireEvent.click(await screen.findByTestId('sidebar-discover-btn'))
    fireEvent.click(await screen.findByTestId('public-playlist-card-pub-1'))
    fireEvent.click(await screen.findByTestId('hero-more-btn'))
    fireEvent.click(await screen.findByTestId('hero-menu-clone-btn'))

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v2/playlists/pub-1/clone',
        expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) })
      )
    })

    await signOutAliceAndSignInBob()
    expect(cloneSignalA?.aborted).toBe(true)

    await act(async () => {
      settle(deferredCloneA)
    })
    await new Promise(r => setTimeout(r, 50))

    expect(fallbackPostSpy).not.toHaveBeenCalled()
    assertBobIntactWithoutAliceLeak()
  })
})
