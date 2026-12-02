import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import TrackList from '../components/TrackList.jsx'
import DiscoverView from '../components/DiscoverView.jsx'

describe('List Virtualization (@tanstack/react-virtual) & Filter Chips', () => {
  it('virtualizes TrackList when 1,000+ tracks are rendered instead of mounting 1,000 DOM rows', () => {
    const bigTracks = Array.from({ length: 1000 }, (_, i) => ({
      id: `trk-${i}`,
      name: `Track Number ${i}`,
      artist: `Artist ${i % 20}`,
      playlist: 'Mega Library',
      path: `Mega/track_${i}.mp3`,
      duration: 180,
    }))

    render(
      <TrackList
        tracks={bigTracks}
        currentIndex={0}
        isPlaying={false}
        onPlayTrack={vi.fn()}
        token="tok"
      />
    )

    const virtualContainer = screen.getByTestId('track-list-virtualized')
    expect(virtualContainer).toBeInTheDocument()

    const renderedRows = virtualContainer.querySelectorAll('[role="row"]')
    expect(renderedRows.length).toBeGreaterThan(0)
    expect(renderedRows.length).toBeLessThan(60)
    expect(screen.getByText('Track Number 0')).toBeInTheDocument()
  })

  it('virtualizes DiscoverView song matches for 1,000+ tracks and supports filter chips', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] })

    const bigMetadata = {}
    for (let i = 0; i < 600; i++) {
      bigMetadata[`Folder/Mega Song ${i}.mp3`] = {
        title: `Mega Song ${i}`,
        artist: 'Mega Artist',
        format: 'mp3',
        has_lyrics: i % 2 === 0,
        play_count: i === 0 ? 10 : 0,
      }
    }
    bigMetadata['Folder/Acoustic Jam.m4a'] = {
      title: 'Acoustic Jam',
      artist: 'Indie Star',
      format: 'm4a',
      has_lyrics: true,
      play_count: 0,
    }

    render(
      <DiscoverView
        token="tok"
        playlists={{}}
        trackMetadata={bigMetadata}
        favorites={['Folder/Acoustic Jam.m4a']}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('discover-view')).toBeInTheDocument()
    })

    // Filter by M4A chip
    fireEvent.click(screen.getByTestId('discover-chip-format-m4a'))
    expect(screen.getByTestId('discover-songs-section')).toBeInTheDocument()
    expect(screen.getByText('Acoustic Jam')).toBeInTheDocument()
    expect(screen.queryByText('Mega Song 0')).not.toBeInTheDocument()

    // Reset to All Formats and search "Mega Song" -> virtualized list renders < 60 rows out of 600
    fireEvent.click(screen.getByTestId('discover-chip-format-all'))
    fireEvent.change(screen.getByTestId('discover-search-input'), { target: { value: 'Mega Song' } })

    const songsList = screen.getByTestId('discover-songs-list')
    const renderedSongRows = songsList.querySelectorAll('.discover-song-row')
    expect(renderedSongRows.length).toBeGreaterThan(0)
    expect(renderedSongRows.length).toBeLessThan(60)
  })
})
