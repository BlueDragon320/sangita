import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import React from 'react'
import CommandPalette from '../components/CommandPalette.jsx'

describe('CommandPalette Component', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  const mockPlaylists = {
    'Bollywood Hits': ['Arijit/Kesariya.mp3', 'Arijit/Tum Hi Ho.m4a'],
    'Favorites': ['Arijit/Kesariya.mp3'],
  }

  const mockTrackMetadata = {
    'Arijit/Kesariya.mp3': {
      title: 'Kesariya',
      artist: 'Arijit Singh',
      album: 'Brahmastra',
      format: 'mp3',
      has_lyrics: true,
      play_count: 5,
    },
    'Arijit/Tum Hi Ho.m4a': {
      title: 'Tum Hi Ho',
      artist: 'Arijit Singh',
      album: 'Aashiqui 2',
      format: 'm4a',
      has_lyrics: false,
      play_count: 0,
    },
  }

  it('queries /api/v2/search and /api/v2/search/suggest with 150ms debounce and renders grouped results including lyrics jump', async () => {
    const mockPlay = vi.fn()
    const mockClose = vi.fn()

    global.fetch = vi.fn().mockImplementation((url) => {
      if (url.includes('/api/v2/search/suggest')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ suggestions: ['Kesariya'] }),
        })
      }
      if (url.includes('/api/v2/search/click')) {
        return Promise.resolve({ ok: true, json: async () => ({ ok: true }) })
      }
      if (url.includes('/api/v2/search')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            top_result: { type: 'track', id: 't1', path: 'Arijit/Kesariya.mp3', title: 'Kesariya', artist: 'Arijit Singh', plays: 5 },
            tracks: [
              { id: 't1', path: 'Arijit/Kesariya.mp3', title: 'Kesariya', artist: 'Arijit Singh', plays: 5, matchTier: 1 }
            ],
            artists: [
              { id: 'arijit', name: 'Arijit Singh', track_count: 2 }
            ],
            playlists: [
              { id: 'pl1', title: 'Bollywood Hits', track_count: 2 }
            ],
            lyrics: [
              { path: 'Arijit/Kesariya.mp3', title: 'Kesariya', artist: 'Arijit Singh', snippet: 'Kesariya tera ishq hai piya', start_ms: 42000 }
            ],
          }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({}) })
    })

    render(
      <CommandPalette
        isOpen={true}
        onClose={mockClose}
        token="tok-1"
        username="alice"
        playlists={mockPlaylists}
        trackMetadata={mockTrackMetadata}
        favorites={['Arijit/Kesariya.mp3']}
        onPlayTrack={mockPlay}
        onSelectArtist={vi.fn()}
        onSelectPlaylist={vi.fn()}
      />
    )

    const input = screen.getByTestId('command-palette-input')
    fireEvent.change(input, { target: { value: 'Kesariya' } })

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v2/search?'),
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
      expect(screen.getByTestId('cp-section-top')).toBeInTheDocument()
      expect(screen.getByTestId('cp-section-tracks')).toBeInTheDocument()
      expect(screen.getByTestId('cp-section-artists')).toBeInTheDocument()
      expect(screen.getByTestId('cp-section-playlists')).toBeInTheDocument()
      expect(screen.getByTestId('cp-section-lyrics')).toBeInTheDocument()
    })

    // Clicking lyrics match plays track starting at Math.max(0, (42000 - 2000) / 1000) = 40s
    fireEvent.click(screen.getByTestId('cp-lyrics-item-0'))
    expect(mockPlay).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'Arijit/Kesariya.mp3' }),
      40,
      'search'
    )
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/v2/search/click',
      expect.objectContaining({ method: 'POST' })
    )
    expect(mockClose).toHaveBeenCalled()
  })

  it('falls back to local searchEngine.js ranking when /api/v2/search returns 404 and supports filter chips', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 404 })

    render(
      <CommandPalette
        isOpen={true}
        onClose={vi.fn()}
        token="tok-1"
        username="alice"
        playlists={mockPlaylists}
        trackMetadata={mockTrackMetadata}
        favorites={['Arijit/Kesariya.mp3']}
        onPlayTrack={vi.fn()}
      />
    )

    // Filter by M4A format chip -> shows Tum Hi Ho without Kesariya
    fireEvent.click(screen.getByTestId('cp-chip-format-m4a'))
    await waitFor(() => {
      expect(screen.getAllByText('Tum Hi Ho').length).toBeGreaterThanOrEqual(1)
      expect(screen.queryByText('Kesariya')).not.toBeInTheDocument()
    })

    // Switch back to all and enable Favorites Only + Has Synced Lyrics
    fireEvent.click(screen.getByTestId('cp-chip-format-all'))
    fireEvent.click(screen.getByTestId('cp-chip-favorites'))
    fireEvent.click(screen.getByTestId('cp-chip-lyrics'))

    await waitFor(() => {
      expect(screen.getAllByText('Kesariya').length).toBeGreaterThanOrEqual(1)
      expect(screen.queryByText('Tum Hi Ho')).not.toBeInTheDocument()
    })
  })

  it('persists recent searches per user in localStorage and clears on demand', async () => {
    localStorage.setItem('sangita_recent_searches_alice', JSON.stringify(['Kesariya', 'Arijit']))
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 404 })

    render(
      <CommandPalette
        isOpen={true}
        onClose={vi.fn()}
        token="tok-1"
        username="alice"
        playlists={mockPlaylists}
        trackMetadata={mockTrackMetadata}
      />
    )

    expect(screen.getByTestId('cp-recent-searches')).toBeInTheDocument()
    expect(screen.getByText('Kesariya')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('cp-clear-history'))
    expect(screen.queryByTestId('cp-recent-searches')).not.toBeInTheDocument()
    expect(localStorage.getItem('sangita_recent_searches_alice')).toBeNull()
  })
})

import App from '../App.jsx'

describe('App Global CommandPalette Shortcut Integration', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('opens CommandPalette on Ctrl+K and / (ignoring / when typing in an input)', async () => {
    localStorage.setItem('sangita_token', 'mock-token')
    localStorage.setItem('sangita_user', 'alice')
    localStorage.setItem('sangita_role', 'user')

    global.fetch = vi.fn().mockImplementation((url) => {
      if (url.includes('/api/me')) {
        return Promise.resolve({ ok: true, json: async () => ({ username: 'alice', role: 'user', rules: { allowed_playlists: ['*'] } }) })
      }
      if (url.includes('/api/playlists')) {
        return Promise.resolve({ ok: true, json: async () => ({ Hits: ['Hits/Song.mp3'] }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({}) })
    })

    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('header-command-palette-btn')).toBeInTheDocument()
    })

    // Typing '/' while focused in header search input must NOT open CommandPalette
    const headerInput = screen.getByTestId('header-search-input')
    fireEvent.keyDown(headerInput, { key: '/' })
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument()

    // Pressing '/' on document body opens CommandPalette
    fireEvent.keyDown(document.body, { key: '/' })
    expect(screen.getByTestId('command-palette')).toBeInTheDocument()

    // Pressing Ctrl+K toggles it closed
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument()

    // Clicking header button opens it
    fireEvent.click(screen.getByTestId('header-command-palette-btn'))
    expect(screen.getByTestId('command-palette')).toBeInTheDocument()
  })
})
