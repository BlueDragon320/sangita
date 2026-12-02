import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';

const SYNC_URL = import.meta.env.VITE_SYNC_URL || '/';

function getOrCreateDeviceId() {
  let id = sessionStorage.getItem('sangita_device_id');
  if (!id) {
    id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
    sessionStorage.setItem('sangita_device_id', id);
  }
  return id;
}

function detectDeviceName() {
  const ua = navigator.userAgent;
  let browser = 'Browser';
  if (ua.includes('Edg/'))                                    browser = 'Edge';
  else if (ua.includes('OPR/'))                               browser = 'Opera';
  else if (ua.includes('Chrome/') && !ua.includes('Chromium/')) browser = 'Chrome';
  else if (ua.includes('Firefox/'))                           browser = 'Firefox';
  else if (ua.includes('Safari/') && !ua.includes('Chrome/')) browser = 'Safari';
  const isMobile = /Mobi|Android/i.test(ua) && !/iPad|Tablet/i.test(ua);
  const isTablet = /iPad|Tablet|PlayBook/i.test(ua);
  const platform = isMobile ? 'Mobile' : isTablet ? 'Tablet' : 'Desktop';
  let os = '';
  if (/Windows/i.test(ua))         os = ' · Windows';
  else if (/Mac OS X/i.test(ua))   os = ' · Mac';
  else if (/Linux/i.test(ua))      os = ' · Linux';
  else if (/Android/i.test(ua))    os = ' · Android';
  else if (/iPhone|iPad/i.test(ua)) os = ' · iOS';
  return `${browser} on ${platform}${os}`;
}

function detectDeviceType() {
  const ua = navigator.userAgent;
  if (/iPad|Tablet|PlayBook/i.test(ua)) return 'tablet';
  if (/Mobi|Android/i.test(ua))         return 'mobile';
  return 'desktop';
}

export function useDeviceSync({ token, audioRef, isPlaying, onRemoteCommand, getTrackId }) {
  const [devices,        setDevices]        = useState([]);
  const [isActiveDevice, setIsActiveDevice] = useState(true);
  const [syncState,      setSyncState]      = useState(null);

  const [isConnecting,   setIsConnecting]   = useState(Boolean(token));
  const [isConnected,    setIsConnected]    = useState(false);
  const [connectError,   setConnectError]   = useState(null);
  const [transferStatus, setTransferStatus] = useState('idle'); // 'idle' | 'transferring' | 'failed'
  const [pendingTargetDeviceId, setPendingTargetDeviceId] = useState(null);

  const socketRef          = useRef(null);
  const isActiveRef        = useRef(true);
  const syncStateRef       = useRef(null);
  const posReportRef       = useRef(null);
  const heartbeatRef       = useRef(null);
  const transferTimeoutRef = useRef(null);
  const pendingTransferRef = useRef(null);
  const transferSeqRef     = useRef(0);
  const failedTargetRef    = useRef(null);
  const lastTargetRef      = useRef(null);
  const deviceId           = useRef(getOrCreateDeviceId());
  const onRemoteCmdRef     = useRef(onRemoteCommand);
  const getTrackIdRef      = useRef(getTrackId);
  getTrackIdRef.current    = getTrackId;

  useEffect(() => { onRemoteCmdRef.current = onRemoteCommand; }, [onRemoteCommand]);
  useEffect(() => { isActiveRef.current    = isActiveDevice;  }, [isActiveDevice]);
  useEffect(() => { syncStateRef.current   = syncState;       }, [syncState]);

  useEffect(() => {
    if (!token) {
      setIsConnecting(false);
      setIsConnected(false);
      setConnectError(null);
      setDevices([]);
      setSyncState(null);
      setIsActiveDevice(true);
      isActiveRef.current = true;
      setTransferStatus('idle');
      setPendingTargetDeviceId(null);
      if (transferTimeoutRef.current) {
        clearTimeout(transferTimeoutRef.current);
        transferTimeoutRef.current = null;
      }
      pendingTransferRef.current = null;
      failedTargetRef.current = null;
      lastTargetRef.current = null;
      return;
    }
    setIsConnecting(true);
    setConnectError(null);

    const socket = io(SYNC_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnecting(false);
      setIsConnected(true);
      setConnectError(null);
      socket.emit('REGISTER_DEVICE', {
        deviceId  : deviceId.current,
        deviceName: detectDeviceName(),
        deviceType: detectDeviceType(),
      });
    });
    socket.on('connect_error', (err) => {
      console.warn('[Sync] connect error:', err.message);
      // Don't immediately surface the error — socket.io will auto-retry.
      // Keep isConnecting=true while retries are in-flight so the banner
      // stays hidden until all attempts are exhausted (reconnect_failed).
      setIsConnected(false);
      setIsConnecting(true);
    });
    socket.on('disconnect', (reason) => {
      setIsConnected(false);
      // If socket.io will auto-reconnect, stay in "connecting" state so the
      // error banner doesn't flash during the brief reconnect window.
      const willAutoReconnect =
        reason !== 'io server disconnect' &&
        reason !== 'io client disconnect';
      if (willAutoReconnect) {
        setIsConnecting(true);
        setConnectError(null);
      } else {
        setIsConnecting(false);
        setConnectError('Disconnected from sync server');
      }
    });
    // socket.io auto-reconnect events
    socket.io.on('reconnect_attempt', () => {
      setIsConnecting(true);
      setConnectError(null);
    });
    socket.io.on('reconnect', () => {
      // Successful reconnect — clear any lingering error state.
      setIsConnecting(false);
      setIsConnected(true);
      setConnectError(null);
    });
    socket.io.on('reconnect_failed', () => {
      // All retry attempts exhausted — now show the banner.
      console.warn('[Sync] All reconnection attempts failed');
      setIsConnecting(false);
      setIsConnected(false);
      setConnectError('Reconnection failed after multiple attempts');
    });
    socket.on('DEVICE_LIST_UPDATED', ({ devices: list }) => {
      const curList = list || [];
      setDevices(curList);
      setSyncState(prev => {
        if (!prev) return prev;
        if (pendingTransferRef.current) return prev;
        const activeOnline = prev.activeDeviceId && curList.some(d => d.deviceId === prev.activeDeviceId);
        if (!activeOnline && curList.length > 0 && curList[0].deviceId === deviceId.current) {
          setIsActiveDevice(true);
          isActiveRef.current = true;
          return { ...prev, activeDeviceId: deviceId.current, updatedAt: Date.now() };
        }
        return prev;
      });
    });
    socket.on('TRANSFER_FAILED', (errData) => {
      const pending = pendingTransferRef.current;
      if (!pending) return;
      if (errData?.targetDeviceId && errData.targetDeviceId !== pending.targetDeviceId) {
        return;
      }
      const incomingAttemptId =
        typeof errData?.attemptId === 'string' && errData.attemptId.trim().length > 0
          ? errData.attemptId.trim()
          : null;
      if (incomingAttemptId && incomingAttemptId !== pending.attemptId) {
        return;
      }
      if (transferTimeoutRef.current) {
        clearTimeout(transferTimeoutRef.current);
        transferTimeoutRef.current = null;
      }
      const { targetDeviceId } = pending;
      pendingTransferRef.current = null;
      failedTargetRef.current = targetDeviceId;
      setPendingTargetDeviceId(null);
      setIsActiveDevice(isActiveRef.current);
      setTransferStatus('failed');
    });

    socket.on('PLAYBACK_STATE_CHANGED', (state) => {
      // Only confirm pending transfer when server reports a transfer handoff for the
      // requested targetDeviceId with a matching attemptId or (legacy) our originDeviceId.
      const pending = pendingTransferRef.current;
      const incomingAttemptId =
        typeof state?.attemptId === 'string' && state.attemptId.trim().length > 0
          ? state.attemptId.trim()
          : null;
      const isTransferHandoff = Boolean(state?.isTransferHandoff);
      const attemptMatches = incomingAttemptId
        ? incomingAttemptId === pending?.attemptId
        : state?.originDeviceId === deviceId.current;
      if (pending && isTransferHandoff && state?.activeDeviceId === pending.targetDeviceId && attemptMatches) {
        if (transferTimeoutRef.current) {
          clearTimeout(transferTimeoutRef.current);
          transferTimeoutRef.current = null;
        }
        pendingTransferRef.current = null;
        failedTargetRef.current = null;
        setPendingTargetDeviceId(null);
        setTransferStatus('success');
      }

      // The server also sends the authoritative handoff to the requester.
      // Ordinary echoes can be ignored, but skipping this one loses the song
      // or leaves the sender displaying stale playback information.
      if (state?.originDeviceId === deviceId.current && !state?.isTransferHandoff) return;
      setSyncState(prev => (prev && state) ? { ...prev, ...state, trackId: state.trackId || prev.trackId } : state);
      const amActive = !state?.activeDeviceId || state.activeDeviceId === deviceId.current;
      setIsActiveDevice(amActive);
      isActiveRef.current = amActive;
      if (!amActive && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    });
    socket.on('POSITION_SYNC', (state) => {
      if (state.originDeviceId === deviceId.current) return;
      if (!isActiveRef.current) {
        setSyncState(prev => prev ? {
          ...prev,
          ...state,
          trackId: state.trackId || prev.trackId,
          isTransferHandoff: false
        } : state);
      }
    });
    const handleCmd = (command) => {
      if (command?.targetDeviceId && command.targetDeviceId !== deviceId.current) return;
      if (onRemoteCmdRef.current) onRemoteCmdRef.current(command);
    };
    socket.on('REMOTE_COMMAND', handleCmd);
    socket.on('REMOTE_CONTROL', handleCmd);

    heartbeatRef.current = setInterval(() => {
      socket.emit('HEARTBEAT', { deviceId: deviceId.current });
    }, 25_000);

    return () => {
      if (transferTimeoutRef.current) {
        clearTimeout(transferTimeoutRef.current);
        transferTimeoutRef.current = null;
      }
      clearInterval(heartbeatRef.current);
      clearInterval(posReportRef.current);
      socket.io.off('reconnect_attempt');
      socket.io.off('reconnect');
      socket.io.off('reconnect_failed');
      socket.disconnect();
      socketRef.current = null;
    };
  }, [token]); 

  useEffect(() => {
    clearInterval(posReportRef.current);
    if (!isActiveDevice || !isPlaying || !socketRef.current) return;
    posReportRef.current = setInterval(() => {
      if (!socketRef.current || !audioRef.current) return;
      socketRef.current.emit('POSITION_REPORT', {
        trackId: getTrackIdRef.current?.(),
        isPlaying: !audioRef.current.paused && !audioRef.current.ended && audioRef.current.readyState >= 3,
        isBuffering: !audioRef.current.paused && audioRef.current.readyState < 3,
        positionMs: Math.floor(audioRef.current.currentTime * 1000),
        durationMs: isFinite(audioRef.current.duration) ? Math.floor(audioRef.current.duration * 1000) : 0,
      });
    }, 1_000);
    return () => clearInterval(posReportRef.current);
  }, [isActiveDevice, isPlaying]); 

  const broadcastState   = useCallback((state) => {
    if (socketRef.current && (isActiveRef.current || state.forceClaim))
      socketRef.current.emit('PLAYBACK_STATE_CHANGED', {
        ...state,
        originDeviceId: deviceId.current,
      });
  }, []);
  const transferPlayback = useCallback((targetDeviceId, targetTrackId) => {
    console.log('[transferPlayback] target:', targetDeviceId, 'myId:', deviceId.current, 'trackId:', targetTrackId);
    lastTargetRef.current = targetDeviceId;
    failedTargetRef.current = null;

    // Save rollback snapshot
    const wasActive = isActiveRef.current;
    const previousSyncState = syncStateRef.current;
    const requestId = ++transferSeqRef.current;
    const attemptId = `${deviceId.current}-${requestId}-${Date.now()}`;

    if (transferTimeoutRef.current) {
      clearTimeout(transferTimeoutRef.current);
      transferTimeoutRef.current = null;
    }

    pendingTransferRef.current = {
      targetDeviceId,
      requestId,
      attemptId,
      rollbackState: {
        wasActive,
        previousSyncState,
      },
    };
    setPendingTargetDeviceId(targetDeviceId);
    setTransferStatus('transferring');

    // Preserve current active ownership until server confirmation arrives
    setIsActiveDevice(wasActive);
    isActiveRef.current = wasActive;

    // Extract exact current playback position if this device was active
    let currentPosMs = undefined;
    let currentDurMs = undefined;
    if (audioRef.current && wasActive) {
      if (!isNaN(audioRef.current.currentTime) && audioRef.current.currentTime >= 0) {
        currentPosMs = Math.floor(audioRef.current.currentTime * 1000);
      }
      if (isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
        currentDurMs = Math.floor(audioRef.current.duration * 1000);
      }
    }

    const currentTrackId = targetTrackId || (wasActive ? getTrackIdRef.current?.() : syncStateRef.current?.trackId);

    if (socketRef.current) {
      socketRef.current.emit('TRANSFER_PLAYBACK', {
        targetDeviceId,
        attemptId,
        positionMs: currentPosMs,
        durationMs: currentDurMs,
        trackId: currentTrackId,
      });
      setSyncState(prev => {
        const confirmedActiveDeviceId = prev?.activeDeviceId ?? (wasActive ? deviceId.current : null);
        const base = prev || {
          activeDeviceId: confirmedActiveDeviceId,
          trackId: currentTrackId || null,
          positionMs: currentPosMs ?? 0,
          durationMs: currentDurMs ?? 0,
          isPlaying: false,
          volume: 0.8,
          isLoop: false,
          isShuffle: false,
        };
        const updatedPos = currentPosMs !== undefined ? currentPosMs : base.positionMs;
        return {
          ...base,
          activeDeviceId: confirmedActiveDeviceId,
          trackId: currentTrackId || base.trackId,
          positionMs: updatedPos,
          durationMs: currentDurMs ?? base.durationMs,
          isPlaying: wasActive && audioRef.current ? !audioRef.current.paused && !audioRef.current.ended : base.isPlaying,
          updatedAt: Date.now(),
        };
      });
    }

    // 6-second transfer timeout if confirmation is not received
    if (
      pendingTransferRef.current?.attemptId === attemptId &&
      pendingTransferRef.current?.requestId === requestId
    ) {
      transferTimeoutRef.current = setTimeout(() => {
        if (
          pendingTransferRef.current &&
          pendingTransferRef.current.attemptId === attemptId &&
          pendingTransferRef.current.requestId === requestId
        ) {
          const { targetDeviceId: timedOutTarget } = pendingTransferRef.current;
          pendingTransferRef.current = null;
          failedTargetRef.current = timedOutTarget;
          setPendingTargetDeviceId(null);
          setIsActiveDevice(isActiveRef.current);
          setTransferStatus('failed');
        }
        transferTimeoutRef.current = null;
      }, 6000);
    }
  }, [audioRef]);

  const sendRemoteControl = useCallback((command) => {
    if (socketRef.current) {
      socketRef.current.emit('REMOTE_CONTROL', {
        ...command,
        originDeviceId: deviceId.current,
      });
    }
  }, [audioRef]);
  const claimActiveDevice = useCallback((explicitTrackId) => {
    transferPlayback(deviceId.current, explicitTrackId);
  }, [transferPlayback]);
  const retryTransfer = useCallback(() => {
    const target = failedTargetRef.current || lastTargetRef.current;
    if (target) {
      transferPlayback(target);
    }
  }, [transferPlayback]);
  const getMyDeviceId = useCallback(() => deviceId.current, []);

  const reconnect = useCallback(() => {
    if (socketRef.current) {
      setIsConnecting(true);
      setConnectError(null);
      if (typeof socketRef.current.connect === 'function') {
        socketRef.current.connect();
      }
    }
  }, []);

  return {
    devices, isActiveDevice, setIsActiveDevice, syncState, setSyncState,
    broadcastState, transferPlayback, sendRemoteControl,
    claimActiveDevice, getMyDeviceId,
    isConnecting, isConnected, connectError,
    transferStatus, pendingTargetDeviceId, retryTransfer,
    reconnect,
  };
}
