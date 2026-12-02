import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDeviceSync } from '../hooks/useDeviceSync.js'

const wire = vi.hoisted(() => ({
  handlers: {},
  managerHandlers: {},
  emit: vi.fn(),
  disconnect: vi.fn(),
}))
vi.mock('socket.io-client', () => ({
  io: () => ({
    on: (name, handler) => { wire.handlers[name] = handler },
    off: (name) => { delete wire.handlers[name] },
    emit: wire.emit,
    disconnect: wire.disconnect,
    io: {
      on: (name, fn) => { wire.managerHandlers[name] = fn },
      off: (name) => { delete wire.managerHandlers[name] },
    },
  }),
}))

describe('device sync session snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    wire.handlers = {}
    wire.managerHandlers = {}
    wire.emit.mockClear()
    sessionStorage.setItem('sangita_device_id', 'web')
  })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  const audioRef = () => ({ current: {
    currentTime: 10, duration: 180, paused: false, ended: false, readyState: 4, pause: vi.fn(),
  } })

  it('reports the loaded identity together with the actual playback position and readiness', () => {
    renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: true,
      getTrackId: () => 'Second/new.mp3' }))
    act(() => vi.advanceTimersByTime(1000))
    expect(wire.emit).toHaveBeenCalledWith('POSITION_REPORT', expect.objectContaining({
      trackId: 'Second/new.mp3', positionMs: 10000, durationMs: 180000,
      isPlaying: true, isBuffering: false,
    }))
  })

  it('updates remote identity and position atomically from a full progress snapshot', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({ activeDeviceId: 'phone', originDeviceId: 'phone',
      trackId: 'First/old.mp3', positionMs: 50000 }))
    act(() => wire.handlers.POSITION_SYNC({ activeDeviceId: 'phone', originDeviceId: 'phone',
      trackId: 'Second/new.mp3', positionMs: 5000, durationMs: 180000, isPlaying: true, isBuffering: false }))
    expect(result.current.syncState).toEqual(expect.objectContaining({
      trackId: 'Second/new.mp3', positionMs: 5000, isPlaying: true, isBuffering: false,
    }))
  })

  it('taking over from the phone does not send the inactive browser position', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({ activeDeviceId: 'phone', originDeviceId: 'phone',
      trackId: 'Second/new.mp3', positionMs: 80000 }))
    act(() => result.current.transferPlayback('web'))
    expect(wire.emit).toHaveBeenCalledWith('TRANSFER_PLAYBACK', {
      targetDeviceId: 'web', attemptId: expect.any(String), positionMs: undefined, durationMs: undefined, trackId: 'Second/new.mp3',
    })
  })

  it('transferring away sends the position of the previously active browser', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))
    act(() => result.current.transferPlayback('phone'))
    expect(wire.emit).toHaveBeenCalledWith('TRANSFER_PLAYBACK', {
      targetDeviceId: 'phone', attemptId: expect.any(String), positionMs: 10000, durationMs: 180000, trackId: undefined,
    })
  })

  it('keeps the current browser song visible while transferring and accepts the server handoff', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: true,
      getTrackId: () => 'Playlist/current.mp3' }))
    act(() => result.current.transferPlayback('phone'))
    expect(result.current.pendingTargetDeviceId).toBe('phone')
    expect(result.current.syncState).toEqual(expect.objectContaining({
      activeDeviceId: 'web', trackId: 'Playlist/current.mp3', positionMs: 10000, isPlaying: true,
    }))
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'phone', originDeviceId: 'web', isTransferHandoff: true,
      trackId: 'Playlist/authoritative.mp3', positionMs: 11000, isPlaying: true,
    }))
    expect(result.current.pendingTargetDeviceId).toBeNull()
    expect(result.current.transferStatus).toBe('success')
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState).toEqual(expect.objectContaining({
      activeDeviceId: 'phone', trackId: 'Playlist/authoritative.mp3', positionMs: 11000,
    }))
  })

  it('tracks connection lifecycle: isConnecting, isConnected, and connectError', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))
    expect(result.current.isConnecting).toBe(true)
    expect(result.current.isConnected).toBe(false)
    expect(result.current.connectError).toBeNull()

    // On connect
    act(() => wire.handlers.connect())
    expect(result.current.isConnecting).toBe(false)
    expect(result.current.isConnected).toBe(true)
    expect(result.current.connectError).toBeNull()

    // On reconnect attempt
    act(() => wire.managerHandlers.reconnect_attempt?.())
    expect(result.current.isConnecting).toBe(true)
    expect(result.current.connectError).toBeNull()

    // When all reconnection attempts fail
    act(() => wire.managerHandlers.reconnect_failed?.())
    expect(result.current.isConnecting).toBe(false)
    expect(result.current.isConnected).toBe(false)
    expect(result.current.connectError).toBe('Reconnection failed after multiple attempts')
  })

  it('manages transferStatus, 6-second rollback timeout, confirmation and retryTransfer', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))
    expect(result.current.transferStatus).toBe('idle')
    expect(result.current.isActiveDevice).toBe(true)

    // Initiate transfer to phone
    act(() => result.current.transferPlayback('phone'))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.isActiveDevice).toBe(true)

    // Advance 5 seconds - still transferring and still active device
    act(() => vi.advanceTimersByTime(5000))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.isActiveDevice).toBe(true)

    // Advance 1 more second (6s total) - times out and rolls back
    act(() => vi.advanceTimersByTime(1000))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.isActiveDevice).toBe(true)

    // retryTransfer retries transfer to 'phone'
    wire.emit.mockClear()
    act(() => result.current.retryTransfer())
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.isActiveDevice).toBe(true)
    expect(wire.emit).toHaveBeenCalledWith('TRANSFER_PLAYBACK', expect.objectContaining({
      targetDeviceId: 'phone',
    }))

    // Confirmation received before timeout
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'phone',
      originDeviceId: 'web',
      isTransferHandoff: true,
    }))
    expect(result.current.transferStatus).toBe('success')
    expect(result.current.isActiveDevice).toBe(false)
  })

  it('immediately rolls back and sets transferStatus to failed when TRANSFER_FAILED event is received', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: true }))
    expect(result.current.isActiveDevice).toBe(true)

    // Initiate transfer to offline device
    act(() => result.current.transferPlayback('offline-speaker'))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.isActiveDevice).toBe(true)

    // Server immediately reports transfer failure
    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'offline-speaker',
      error: 'Target device is offline or unavailable',
      retryable: true,
    }))

    // Should immediately roll back without waiting 6 seconds
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.isActiveDevice).toBe(true)
  })

  it('preserves remote-control ownership (isActiveDevice === false) and last server-confirmed activeDeviceId during pending transfer, TRANSFER_FAILED, DEVICE_LIST_UPDATED, and timeout', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))

    // Establish remote speaker-1 as active owner so browser acts as passive remote control
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-1',
      originDeviceId: 'speaker-1',
      trackId: 'Song/remote.mp3',
      positionMs: 12000,
      isPlaying: true,
    }))
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    // Request transfer to speaker-2 while passive
    act(() => result.current.transferPlayback('speaker-2'))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.isActiveDevice).toBe(false)

    // DEVICE_LIST_UPDATED without speaker-2 must NOT auto-promote web while transfer is pending
    act(() => wire.handlers.DEVICE_LIST_UPDATED({
      devices: [{ deviceId: 'web', deviceName: 'Browser' }, { deviceId: 'speaker-1', deviceName: 'Speaker 1' }],
    }))
    expect(result.current.isActiveDevice).toBe(false)

    // Server reports TRANSFER_FAILED -> restores speaker-1 and keeps isActiveDevice === false
    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'speaker-2',
      error: 'Target unavailable',
    }))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    // Duplicate/out-of-band TRANSFER_FAILED when no pending transfer must still preserve isActiveDevice === false
    act(() => wire.handlers.TRANSFER_FAILED({ targetDeviceId: 'speaker-2', error: 'Still offline' }))
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    // Now test 6-second timeout rollback from passive remote control
    act(() => result.current.transferPlayback('speaker-2'))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.isActiveDevice).toBe(false)

    act(() => vi.advanceTimersByTime(6000))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')
  })

  it('ignores unrelated handoff for a different device without confirming requested target and ignores late TRANSFER_FAILED after cleared/superseded', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))

    // Speaker-1 is already playing (passive controller)
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-1',
      originDeviceId: 'speaker-1',
      trackId: 'Song/remote.mp3',
      positionMs: 12000,
      isPlaying: true,
    }))
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    // Request transfer to speaker-2
    act(() => result.current.transferPlayback('speaker-2'))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-2')
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    // Unrelated handoff to speaker-3 arrives -> updates displayed owner to speaker-3 WITHOUT confirming speaker-2
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-3',
      originDeviceId: 'speaker-3',
      isTransferHandoff: true,
      trackId: 'Song/speaker3.mp3',
      positionMs: 3000,
      isPlaying: true,
    }))
    expect(result.current.syncState.activeDeviceId).toBe('speaker-3')
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-2')

    // Now suppose speaker-2 is superseded by a new transfer to speaker-4 (or confirmed)
    act(() => result.current.transferPlayback('speaker-4'))
    expect(result.current.pendingTargetDeviceId).toBe('speaker-4')
    expect(result.current.transferStatus).toBe('transferring')

    // Late TRANSFER_FAILED for speaker-2 is ignored completely
    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'speaker-2',
      error: 'Late failure for speaker-2',
    }))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-4')
    expect(result.current.syncState.activeDeviceId).toBe('speaker-3')

    // Confirm speaker-4, then verify a late TRANSFER_FAILED for speaker-4 after cleared is also ignored
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-4',
      originDeviceId: 'web',
      isTransferHandoff: true,
      trackId: 'Song/speaker4.mp3',
      positionMs: 1000,
      isPlaying: true,
    }))
    expect(result.current.transferStatus).toBe('success')
    expect(result.current.pendingTargetDeviceId).toBeNull()

    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'speaker-4',
      error: 'Late failure after completion',
    }))
    expect(result.current.transferStatus).toBe('success')
    expect(result.current.syncState.activeDeviceId).toBe('speaker-4')
  })

  it('keeps speaker-1 as displayed owner and isActiveDevice === false on matched TRANSFER_FAILED, and retryTransfer retries speaker-2', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: false }))

    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-1',
      originDeviceId: 'speaker-1',
      trackId: 'Song/remote.mp3',
      positionMs: 12000,
      isPlaying: true,
    }))
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    act(() => result.current.transferPlayback('speaker-2'))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-2')
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'speaker-2',
      error: 'Speaker 2 unreachable',
    }))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.pendingTargetDeviceId).toBeNull()
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-1')

    wire.emit.mockClear()
    act(() => result.current.retryTransfer())
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-2')
    expect(wire.emit).toHaveBeenCalledWith('TRANSFER_PLAYBACK', expect.objectContaining({
      targetDeviceId: 'speaker-2',
    }))
  })

  it('ignores stale TRANSFER_FAILED from timed-out attempt #1 when retrying same target speaker-A', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: true }))

    // Attempt #1 to speaker-A
    act(() => result.current.transferPlayback('speaker-A'))
    const attempt1Payload = wire.emit.mock.calls.filter(([evt]) => evt === 'TRANSFER_PLAYBACK').at(-1)?.[1]
    expect(attempt1Payload?.targetDeviceId).toBe('speaker-A')
    expect(typeof attempt1Payload?.attemptId).toBe('string')
    expect(attempt1Payload.attemptId.length).toBeGreaterThan(0)
    expect(result.current.transferStatus).toBe('transferring')

    // Advance 6000ms -> times out
    act(() => vi.advanceTimersByTime(6000))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.pendingTargetDeviceId).toBeNull()

    // Retry speaker-A -> Attempt #2
    act(() => result.current.retryTransfer())
    const attempt2Payload = wire.emit.mock.calls.filter(([evt]) => evt === 'TRANSFER_PLAYBACK').at(-1)?.[1]
    expect(attempt2Payload?.targetDeviceId).toBe('speaker-A')
    expect(typeof attempt2Payload?.attemptId).toBe('string')
    expect(attempt2Payload.attemptId).not.toBe(attempt1Payload.attemptId)
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-A')

    // Late TRANSFER_FAILED with attemptId #1 arrives -> MUST be ignored
    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'speaker-A',
      attemptId: attempt1Payload.attemptId,
      error: 'Attempt 1 timed out on server',
    }))
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-A')

    // Attempt #2's own result arrives -> completes cleanly
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-A',
      originDeviceId: 'web',
      isTransferHandoff: true,
      attemptId: attempt2Payload.attemptId,
      trackId: 'Song/retry-success.mp3',
      positionMs: 12000,
      isPlaying: true,
    }))
    expect(result.current.transferStatus).toBe('success')
    expect(result.current.pendingTargetDeviceId).toBeNull()
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState).toEqual(expect.objectContaining({
      activeDeviceId: 'speaker-A',
      trackId: 'Song/retry-success.mp3',
      positionMs: 12000,
    }))
  })

  it('applies authoritative state from late PLAYBACK_STATE_CHANGED (attempt #1) without resolving retry #2 until attempt #2 completes', () => {
    const audio = audioRef()
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audio, isPlaying: true,
      getTrackId: () => 'Song/initial.mp3' }))

    // Attempt #1 to speaker-A
    act(() => result.current.transferPlayback('speaker-A'))
    const attempt1Payload = wire.emit.mock.calls.filter(([evt]) => evt === 'TRANSFER_PLAYBACK').at(-1)?.[1]
    expect(typeof attempt1Payload?.attemptId).toBe('string')

    // Time out after 6000ms
    act(() => vi.advanceTimersByTime(6000))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.pendingTargetDeviceId).toBeNull()

    // Retry speaker-A -> Attempt #2
    act(() => result.current.retryTransfer())
    const attempt2Payload = wire.emit.mock.calls.filter(([evt]) => evt === 'TRANSFER_PLAYBACK').at(-1)?.[1]
    expect(attempt2Payload.attemptId).not.toBe(attempt1Payload.attemptId)
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-A')

    // Late PLAYBACK_STATE_CHANGED success from attempt #1 arrives
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-A',
      originDeviceId: 'web',
      isTransferHandoff: true,
      attemptId: attempt1Payload.attemptId,
      trackId: 'Song/authoritative-from-1.mp3',
      positionMs: 14500,
      isPlaying: true,
    }))

    // Authoritative playback state updates immediately, BUT retry #2 stays transferring
    expect(result.current.syncState).toEqual(expect.objectContaining({
      activeDeviceId: 'speaker-A',
      trackId: 'Song/authoritative-from-1.mp3',
      positionMs: 14500,
    }))
    expect(result.current.isActiveDevice).toBe(false)
    expect(audio.current.pause).toHaveBeenCalled()
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-A')

    // Retry #2's own result arrives (attemptId #2) -> completes cleanly
    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'speaker-A',
      attemptId: attempt2Payload.attemptId,
      error: 'Attempt 2 failed',
    }))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.pendingTargetDeviceId).toBeNull()
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState.activeDeviceId).toBe('speaker-A')
  })

  it('maintains backward compatibility when legacy server omits attemptId on PLAYBACK_STATE_CHANGED and TRANSFER_FAILED', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: true }))

    // Legacy success without attemptId
    act(() => result.current.transferPlayback('speaker-legacy-ok'))
    expect(result.current.transferStatus).toBe('transferring')
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-legacy-ok',
      originDeviceId: 'web',
      isTransferHandoff: true,
      trackId: 'Song/legacy.mp3',
      positionMs: 5000,
      isPlaying: true,
    }))
    expect(result.current.transferStatus).toBe('success')
    expect(result.current.pendingTargetDeviceId).toBeNull()
    expect(result.current.isActiveDevice).toBe(false)

    // Legacy failure without attemptId
    act(() => result.current.transferPlayback('speaker-legacy-fail'))
    expect(result.current.transferStatus).toBe('transferring')
    act(() => wire.handlers.TRANSFER_FAILED({
      targetDeviceId: 'speaker-legacy-fail',
      error: 'Legacy offline error',
    }))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.pendingTargetDeviceId).toBeNull()
  })

  it('does not complete retry #2 on ordinary untagged PLAYBACK_STATE_CHANGED or handoff from another requester, and completes on attempt #2 ack', () => {
    const { result } = renderHook(() => useDeviceSync({ token: 'test', audioRef: audioRef(), isPlaying: true }))

    // Attempt #1 to speaker-A
    act(() => result.current.transferPlayback('speaker-A'))
    const attempt1Payload = wire.emit.mock.calls.filter(([evt]) => evt === 'TRANSFER_PLAYBACK').at(-1)?.[1]
    expect(typeof attempt1Payload?.attemptId).toBe('string')
    expect(result.current.transferStatus).toBe('transferring')

    // Advance 6000ms to time out
    act(() => vi.advanceTimersByTime(6000))
    expect(result.current.transferStatus).toBe('failed')
    expect(result.current.pendingTargetDeviceId).toBeNull()

    // Retry speaker-A -> Attempt #2
    act(() => result.current.retryTransfer())
    const attempt2Payload = wire.emit.mock.calls.filter(([evt]) => evt === 'TRANSFER_PLAYBACK').at(-1)?.[1]
    expect(attempt2Payload?.targetDeviceId).toBe('speaker-A')
    expect(typeof attempt2Payload?.attemptId).toBe('string')
    expect(attempt2Payload.attemptId).not.toBe(attempt1Payload.attemptId)
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-A')

    // Ordinary untagged PLAYBACK_STATE_CHANGED naming speaker-A (no attemptId, isTransferHandoff: false)
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-A',
      originDeviceId: 'speaker-A',
      isTransferHandoff: false,
      trackId: 'Song/ordinary-update.mp3',
      positionMs: 22000,
      isPlaying: true,
    }))
    expect(result.current.syncState).toEqual(expect.objectContaining({
      activeDeviceId: 'speaker-A',
      trackId: 'Song/ordinary-update.mp3',
      positionMs: 22000,
    }))
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-A')

    // Untagged handoff from a different requester ('tablet') naming speaker-A
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-A',
      originDeviceId: 'tablet',
      isTransferHandoff: true,
      trackId: 'Song/tablet-handoff.mp3',
      positionMs: 25000,
      isPlaying: true,
    }))
    expect(result.current.syncState).toEqual(expect.objectContaining({
      activeDeviceId: 'speaker-A',
      trackId: 'Song/tablet-handoff.mp3',
      positionMs: 25000,
    }))
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.transferStatus).toBe('transferring')
    expect(result.current.pendingTargetDeviceId).toBe('speaker-A')

    // Attempt #2's matching acknowledgement arrives -> completes cleanly
    act(() => wire.handlers.PLAYBACK_STATE_CHANGED({
      activeDeviceId: 'speaker-A',
      originDeviceId: 'web',
      isTransferHandoff: true,
      attemptId: attempt2Payload.attemptId,
      trackId: 'Song/attempt2-ack.mp3',
      positionMs: 26000,
      isPlaying: true,
    }))
    expect(result.current.transferStatus).toBe('success')
    expect(result.current.pendingTargetDeviceId).toBeNull()
    expect(result.current.isActiveDevice).toBe(false)
    expect(result.current.syncState).toEqual(expect.objectContaining({
      activeDeviceId: 'speaker-A',
      trackId: 'Song/attempt2-ack.mp3',
      positionMs: 26000,
    }))
  })
})
