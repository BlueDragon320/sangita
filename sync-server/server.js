'use strict';

const express          = require('express');
const cors             = require('cors');
const { createServer } = require('http');
const { Server }       = require('socket.io');
const Redis            = require('ioredis');
const crypto           = require('crypto');
const fs               = require('fs');
const path             = require('path');

function getSecretKey() {
  if (process.env.SECRET_KEY && process.env.SECRET_KEY !== 'change-this-secret') {
    return process.env.SECRET_KEY;
  }
  const candidatePaths = [
    path.join(__dirname, 'data', '.secret_key'),
    path.join(__dirname, '..', 'data', '.secret_key'),
    path.join(__dirname, '..', 'backend', 'data', '.secret_key'),
  ];
  for (const p of candidatePaths) {
    try {
      if (fs.existsSync(p)) {
        const val = fs.readFileSync(p, 'utf8').trim();
        if (val.length >= 32) return val;
      }
    } catch (_) {}
  }
  return null;
}

/**
 * Parse CORS_ORIGIN env value into '*' or a trimmed non-empty origin array.
 */
function parseCorsOrigins(raw) {
  const value = (raw || '*').trim();
  if (!value || value === '*') return '*';
  const origins = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (origins.length === 0 || origins.includes('*')) return '*';
  return origins;
}

/**
 * Check whether an incoming request Origin is allowed by either the configured
 * CORS_ORIGIN allowlist or a same-host match (e.g. behind Nginx / Cloudflare Tunnel).
 */
function isOriginAllowed(req, allowSet) {
  if (!allowSet) return true;
  const reqOrigin = req?.headers?.origin;
  if (!reqOrigin) return true;
  if (allowSet.has(reqOrigin)) return true;
  const rawHost = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
  if (rawHost) {
    const firstHost = String(rawHost).split(',')[0].trim().toLowerCase();
    try {
      const originHost = new URL(reqOrigin).host.toLowerCase();
      if (originHost && originHost === firstHost) {
        return true;
      }
    } catch (_) {}
  }
  return false;
}

/**
 * Build a dynamic cors options delegate for Express and Socket.IO.
 */
function createCorsOptionsDelegate(allowedOrigins) {
  if (allowedOrigins === '*') {
    return (_req, callback) => callback(null, { origin: '*', methods: ['GET', 'POST'] });
  }
  const allowSet = new Set(allowedOrigins);
  return (req, callback) => {
    const allowed = isOriginAllowed(req, allowSet);
    callback(null, { origin: allowed, methods: ['GET', 'POST'] });
  };
}

const REDIS_URL          = process.env.REDIS_URL || 'redis://localhost:6379';
const PORT               = Number(process.env.SYNC_PORT || 3001);
const DEVICE_TTL         = 120; // seconds — refreshed by HEARTBEAT every 25s
const HANDOFF_EVENTS_MAX = 200;
const CORS_ORIGIN        = process.env.CORS_ORIGIN || '*';
const allowedOrigins     = parseCorsOrigins(CORS_ORIGIN);
const allowedOriginSet   = Array.isArray(allowedOrigins) ? new Set(allowedOrigins) : null;
const corsOptionsDelegate = createCorsOptionsDelegate(allowedOrigins);

const app = express();
app.use(cors(corsOptionsDelegate));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

const httpServer = createServer(app);

const io = new Server(httpServer, {
  cors: corsOptionsDelegate,
  allowRequest: (req, callback) => {
    if (isOriginAllowed(req, allowedOriginSet)) {
      return callback(null, true);
    }
    return callback('Origin not allowed by CORS', false);
  },
});

/**
 * In-memory Redis fallback used automatically when a Redis server is unreachable.
 */
class MemoryRedis {
  constructor() {
    this.store = new Map();
    this.ttls = new Map();
  }

  _clearTtl(key) {
    if (this.ttls.has(key)) {
      clearTimeout(this.ttls.get(key));
      this.ttls.delete(key);
    }
  }

  async set(key, value) {
    this.store.set(key, String(value));
    this._clearTtl(key);
  }

  async setex(key, ttl, value) {
    this.store.set(key, String(value));
    this._clearTtl(key);
    const timer = setTimeout(() => {
      this.store.delete(key);
      this.ttls.delete(key);
    }, ttl * 1000);
    if (timer.unref) timer.unref();
    this.ttls.set(key, timer);
  }

  async get(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }

  async del(key) {
    this.store.delete(key);
    this._clearTtl(key);
  }

  async sadd(key, member) {
    let set = this.store.get(key);
    if (!(set instanceof Set)) {
      set = new Set();
      this.store.set(key, set);
    }
    set.add(String(member));
  }

  async srem(key, member) {
    const set = this.store.get(key);
    if (set instanceof Set) {
      set.delete(String(member));
    }
  }

  async smembers(key) {
    const set = this.store.get(key);
    if (set instanceof Set) {
      return Array.from(set);
    }
    return [];
  }

  async hincrby(key, field, increment) {
    let hash = this.store.get(key);
    if (!hash || typeof hash !== 'object' || hash instanceof Set || Array.isArray(hash)) {
      hash = {};
      this.store.set(key, hash);
    }
    const next = (Number(hash[field]) || 0) + Number(increment);
    hash[field] = String(next);
    return next;
  }

  async hgetall(key) {
    const hash = this.store.get(key);
    if (!hash || typeof hash !== 'object' || hash instanceof Set || Array.isArray(hash)) {
      return {};
    }
    return { ...hash };
  }

  async lpush(key, ...values) {
    let list = this.store.get(key);
    if (!Array.isArray(list)) {
      list = [];
      this.store.set(key, list);
    }
    for (const val of values) {
      list.unshift(String(val));
    }
    return list.length;
  }

  async ltrim(key, start, stop) {
    const list = this.store.get(key);
    if (!Array.isArray(list)) return 'OK';
    const s = start < 0 ? Math.max(0, list.length + start) : start;
    const e = stop < 0 ? list.length + 1 + stop : stop + 1;
    this.store.set(key, list.slice(s, e));
    return 'OK';
  }

  async lrange(key, start, stop) {
    const list = this.store.get(key);
    if (!Array.isArray(list)) return [];
    const s = start < 0 ? Math.max(0, list.length + start) : start;
    const e = stop < 0 ? list.length + 1 + stop : stop + 1;
    return list.slice(s, e);
  }

  async keys(pattern) {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const regex = new RegExp(`^${escaped}$`);
    const result = [];
    for (const key of this.store.keys()) {
      if (regex.test(key)) result.push(key);
    }
    return result;
  }
}

/**
 * Wrapper around ioredis with automatic fallback to MemoryRedis when unavailable.
 */
class RedisClientWrapper {
  constructor(url) {
    this.isMock = false;
    this.mock = new MemoryRedis();
    this.client = new Redis(url, {
      lazyConnect: true,
      connectTimeout: 2000,
      maxRetriesPerRequest: 1,
      retryStrategy() {
        return null; // Stop retrying immediately so fallback triggers
      },
    });
    this.client.on('error', (err) => {
      if (!this.isMock) {
        console.error('[Redis] error:', err.message);
      }
    });
  }

  async init() {
    try {
      await this.client.connect();
      console.log('[Redis] connected');
    } catch (err) {
      console.warn('[Redis] Connection failed, falling back to MemoryRedis. Error:', err.message);
      this.isMock = true;
      try {
        this.client.disconnect();
      } catch (_) {}
    }
  }

  get active() {
    return this.isMock ? this.mock : this.client;
  }

  async set(key, value) { return this.active.set(key, value); }
  async setex(key, ttl, value) { return this.active.setex(key, ttl, value); }
  async get(key) { return this.active.get(key); }
  async del(key) { return this.active.del(key); }
  async sadd(key, member) { return this.active.sadd(key, member); }
  async srem(key, member) { return this.active.srem(key, member); }
  async smembers(key) { return this.active.smembers(key); }
  async hincrby(key, field, increment) { return this.active.hincrby(key, field, increment); }
  async hgetall(key) { return this.active.hgetall(key); }
  async lpush(key, ...values) { return this.active.lpush(key, ...values); }
  async ltrim(key, start, stop) { return this.active.ltrim(key, start, stop); }
  async lrange(key, start, stop) { return this.active.lrange(key, start, stop); }
  async keys(pattern) { return this.active.keys(pattern); }
}

const redis = new RedisClientWrapper(REDIS_URL);

const K = {
  device        : (uid, did) => `sangita:device:${uid}:${did}`,
  deviceSet     : (uid)      => `sangita:devices:${uid}`,
  state         : (uid)      => `sangita:state:${uid}`,
  handoffCounts : 'sangita:telemetry:handoff_counts',
  handoffEvents : 'sangita:telemetry:handoff_events',
};

function verifyToken(token) {
  if (!token) return null;
  try {
    const lastDot = token.lastIndexOf('.');
    if (lastDot < 0) return null;
    const b64      = token.substring(0, lastDot);
    const sig      = token.substring(lastDot + 1);
    const secret = getSecretKey();
    if (!secret) return null;
    const expected = crypto.createHmac('sha256', secret).update(b64).digest('hex');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) return null;
    const decoded = Buffer.from(b64, 'base64url').toString('utf8');
    const payload = JSON.parse(decoded);
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload.u || null;
  } catch { return null; }
}

// ============================================================================
// PROCESS-LOCAL LIVE SOCKET REGISTRY & PER-USER SERIALIZATION QUEUE
// ============================================================================
const liveSockets = new Map(); // userId -> Map<deviceId, Socket>
const userQueues  = new Map(); // userId -> Promise

function withUserLock(userId, fn) {
  const prev = userQueues.get(userId) || Promise.resolve();
  const next = prev.then(
    () => fn(),
    () => fn()
  ).catch((err) => {
    console.error(`[Sync] Error in user=${userId} handler:`, err);
  });
  userQueues.set(userId, next);
  next.finally(() => {
    if (userQueues.get(userId) === next) {
      userQueues.delete(userId);
    }
  });
  return next;
}

function setLiveSocket(userId, deviceId, socket) {
  if (!liveSockets.has(userId)) {
    liveSockets.set(userId, new Map());
  }
  liveSockets.get(userId).set(deviceId, socket);
}

function getLiveSocket(userId, deviceId) {
  return liveSockets.get(userId)?.get(deviceId) || null;
}

function removeLiveSocket(userId, deviceId, expectedSocketId = null) {
  const userMap = liveSockets.get(userId);
  if (!userMap) return false;
  const existing = userMap.get(deviceId);
  if (!existing) return false;
  if (expectedSocketId && existing.id !== expectedSocketId) {
    return false;
  }
  userMap.delete(deviceId);
  if (userMap.size === 0) {
    liveSockets.delete(userId);
  }
  return true;
}

function isDeviceLive(userId, deviceId, socketId) {
  const liveSock = getLiveSocket(userId, deviceId);
  if (!liveSock || !socketId) return false;
  if (liveSock.id !== socketId) return false;
  return Boolean(io.sockets.sockets.get(socketId));
}

// ============================================================================
// REDIS-BACKED DEVICE, SESSION & TELEMETRY HELPERS
// ============================================================================
async function getDevice(userId, deviceId) {
  const raw = await redis.get(K.device(userId, deviceId));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveDevice(userId, deviceData) {
  const key = K.device(userId, deviceData.deviceId);
  await redis.setex(key, DEVICE_TTL, JSON.stringify(deviceData));
  await redis.sadd(K.deviceSet(userId), deviceData.deviceId);
}

async function removeDevice(userId, deviceId) {
  await redis.del(K.device(userId, deviceId));
  await redis.srem(K.deviceSet(userId), deviceId);
}

async function getDevices(userId) {
  const ids = await redis.smembers(K.deviceSet(userId));
  if (!ids || ids.length === 0) return [];
  const results = await Promise.all(ids.map((id) => redis.get(K.device(userId, id))));
  const devices = [];
  const expiredIds = [];
  for (let i = 0; i < ids.length; i++) {
    const raw = results[i];
    if (raw) {
      try {
        devices.push(JSON.parse(raw));
      } catch {
        expiredIds.push(ids[i]);
      }
    } else {
      expiredIds.push(ids[i]);
    }
  }
  if (expiredIds.length > 0) {
    await Promise.all(expiredIds.map((id) => redis.srem(K.deviceSet(userId), id)));
  }
  return devices;
}

async function getSession(userId) {
  const raw = await redis.get(K.state(userId));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveSession(userId, session) {
  await redis.set(K.state(userId), JSON.stringify(session));
}

async function deleteSession(userId) {
  await redis.del(K.state(userId));
}

function createDefaultSession(deviceId) {
  return {
    activeDeviceId: deviceId,
    trackId: '',
    positionMs: 0,
    durationMs: 0,
    isPlaying: false,
    isBuffering: false,
    volume: 0.8,
    isLoop: false,
    isShuffle: false,
    originDeviceId: deviceId,
    updatedAt: Date.now(),
  };
}

function normalizeVolume(raw, fallback = 0.8) {
  const vol = raw !== undefined ? Number(raw) : fallback;
  if (isNaN(vol)) return fallback;
  if (vol > 1.0) {
    return Math.max(0, Math.min(100, Math.round(vol)));
  }
  return Math.max(0, Math.min(1.0, vol));
}

async function recordHandoffTelemetry(status, details) {
  const field = status === 'success' ? 'success_count' : 'failed_count';
  const event = {
    status,
    userId: details.userId || null,
    originDeviceId: details.originDeviceId || null,
    targetDeviceId: details.targetDeviceId || null,
    trackId: details.trackId || '',
    ...(details.attemptId ? { attemptId: details.attemptId } : {}),
    ...(details.error ? { error: details.error } : {}),
    timestamp: Date.now(),
  };
  await Promise.all([
    redis.hincrby(K.handoffCounts, field, 1),
    redis.lpush(K.handoffEvents, JSON.stringify(event)).then(() =>
      redis.ltrim(K.handoffEvents, 0, HANDOFF_EVENTS_MAX - 1)
    ),
  ]);
}

async function handleEmptyOrFallbackSession(userId, devices, removedDeviceId = null) {
  const userRoom = `user:${userId}`;
  if (devices.length === 0) {
    await deleteSession(userId);
    console.log(`[Session GC] All devices offline for user=${userId}. Purged session.`);
    return;
  }
  const session = await getSession(userId);
  if (!session) return;
  const needsFallback = removedDeviceId
    ? session.activeDeviceId === removedDeviceId
    : !devices.some((d) => d.deviceId === session.activeDeviceId);
  if (needsFallback) {
    const nextActive = devices.find((d) => isDeviceLive(userId, d.deviceId, d.socketId)) || devices[0];
    session.activeDeviceId = nextActive.deviceId;
    session.isPlaying = false;
    session.updatedAt = Date.now();
    await saveSession(userId, session);
    io.to(userRoom).emit('PLAYBACK_STATE_CHANGED', session);
  }
}

// ============================================================================
// HTTP HEALTH & TELEMETRY ENDPOINTS
// ============================================================================
app.get('/health', async (_req, res) => {
  try {
    const deviceKeys = await redis.keys('sangita:device:*');
    res.json({
      status: 'ok',
      redis: redis.isMock ? 'memory' : 'connected',
      active_devices: deviceKeys.length,
    });
  } catch (_err) {
    res.status(500).json({
      status: 'error',
      redis: redis.isMock ? 'memory' : 'error',
      active_devices: 0,
    });
  }
});

app.get('/telemetry', async (_req, res) => {
  try {
    const [deviceKeys, stateKeys, counts, rawEvents] = await Promise.all([
      redis.keys('sangita:device:*'),
      redis.keys('sangita:state:*'),
      redis.hgetall(K.handoffCounts),
      redis.lrange(K.handoffEvents, 0, HANDOFF_EVENTS_MAX - 1),
    ]);

    const success = Number(counts?.success_count || 0);
    const failed = Number(counts?.failed_count || 0);
    const total = success + failed;
    const successRate = total > 0 ? Number(((success / total) * 100).toFixed(2)) : 0;

    const recent = (rawEvents || [])
      .map((entry) => {
        try {
          return JSON.parse(entry);
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    res.json({
      active_devices: deviceKeys.length,
      active_sessions: stateKeys.length,
      handoff_stats: {
        success,
        failed,
        total,
        success_rate: successRate,
        recent,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to read telemetry' });
  }
});

// ============================================================================
// SOCKET.IO AUTH & EVENT HANDLERS
// ============================================================================
io.use((socket, next) => {
  const token  = socket.handshake.auth?.token || socket.handshake.query?.token;
  const userId = verifyToken(token);
  if (!userId) return next(new Error('Unauthorized'));
  socket.userId = userId;
  next();
});

io.on('connection', (socket) => {
  const { userId } = socket;
  const userRoom   = `user:${userId}`;
  socket.join(userRoom);
  console.log(`[Connect] user=${userId} socket=${socket.id}`);

  socket.on('REGISTER_DEVICE', (data) => {
    if (!data || typeof data !== 'object') return;
    const { deviceId, deviceName, deviceType } = data;
    if (!deviceId) return;

    withUserLock(userId, async () => {
      socket.deviceId = deviceId;
      const now = Date.now();
      const deviceData = {
        deviceId,
        deviceName : deviceName || 'Unknown Device',
        deviceType : deviceType || 'desktop',
        socketId   : socket.id,
        connectedAt: now,
        lastSeen   : now,
      };

      setLiveSocket(userId, deviceId, socket);
      await saveDevice(userId, deviceData);

      const devices = await getDevices(userId);
      io.to(userRoom).emit('DEVICE_LIST_UPDATED', { devices });

      let session = await getSession(userId);
      if (!session) {
        session = createDefaultSession(deviceId);
        await saveSession(userId, session);
        io.to(userRoom).emit('PLAYBACK_STATE_CHANGED', session);
      } else {
        const activeOnline = session.activeDeviceId && devices.some(
          (d) => d.deviceId === session.activeDeviceId && isDeviceLive(userId, d.deviceId, d.socketId)
        );
        if (!session.activeDeviceId || !activeOnline) {
          session.activeDeviceId = deviceId;
          session.updatedAt = Date.now();
          await saveSession(userId, session);
          io.to(userRoom).emit('PLAYBACK_STATE_CHANGED', session);
        } else {
          // Send current running/restored session snapshot immediately to the connecting device
          socket.emit('PLAYBACK_STATE_CHANGED', session);
        }
      }
      console.log(`[Register] user=${userId} device=${deviceId} name="${deviceName}" active=${session.activeDeviceId}`);
    });
  });

  socket.on('HEARTBEAT', (data) => {
    if (!data || typeof data !== 'object') return;
    const { deviceId, deviceName, deviceType } = data;
    if (!deviceId) return;

    withUserLock(userId, async () => {
      const existing = await getDevice(userId, deviceId);
      const now = Date.now();
      if (existing) {
        if (!socket.deviceId) socket.deviceId = deviceId;
        setLiveSocket(userId, deviceId, socket);
        await saveDevice(userId, {
          ...existing,
          lastSeen: now,
          socketId: socket.id,
        });
      } else if (liveSockets.has(userId) || socket.deviceId === deviceId) {
        if (!socket.deviceId) socket.deviceId = deviceId;
        setLiveSocket(userId, deviceId, socket);
        await saveDevice(userId, {
          deviceId,
          deviceName: deviceName || 'Connected Device',
          deviceType: deviceType || 'desktop',
          socketId: socket.id,
          connectedAt: now,
          lastSeen: now,
        });
      }
    });
  });

  socket.on('TRANSFER_PLAYBACK', (data) => {
    if (!data || typeof data !== 'object') return;
    const { targetDeviceId, playImmediately = true, positionMs, durationMs, trackId, attemptId } = data;
    const normalizedAttemptId =
      typeof attemptId === 'string' && attemptId.trim().length > 0 ? attemptId.trim() : null;
    const { deviceId } = socket;
    if (!userId || !targetDeviceId) return;

    withUserLock(userId, async () => {
      const targetDev = await getDevice(userId, targetDeviceId);
      const isLive = Boolean(targetDev && isDeviceLive(userId, targetDeviceId, targetDev.socketId));

      if (!targetDev || !isLive) {
        const errorMsg = 'Target device is offline or unavailable';
        socket.emit('TRANSFER_FAILED', {
          targetDeviceId,
          error: errorMsg,
          retryable: true,
          ...(normalizedAttemptId ? { attemptId: normalizedAttemptId } : {}),
        });
        await recordHandoffTelemetry('failed', {
          userId,
          originDeviceId: deviceId || null,
          targetDeviceId,
          trackId: trackId || '',
          attemptId: normalizedAttemptId,
          error: errorMsg,
        });
        if (targetDev && !isLive) {
          removeLiveSocket(userId, targetDeviceId, targetDev.socketId);
          await removeDevice(userId, targetDeviceId);
          const devices = await getDevices(userId);
          io.to(userRoom).emit('DEVICE_LIST_UPDATED', { devices });
        }
        return;
      }

      const currentSession = (await getSession(userId)) || {};
      const effectiveTrackId = trackId || currentSession.trackId || '';

      let extrapolatedPositionMs = Number(positionMs !== undefined ? positionMs : (currentSession.positionMs || 0));
      if (isNaN(extrapolatedPositionMs)) extrapolatedPositionMs = 0;
      if (positionMs === undefined && currentSession.isPlaying && currentSession.updatedAt) {
        const elapsed = Date.now() - Number(currentSession.updatedAt);
        extrapolatedPositionMs = Math.min(
          Number(currentSession.durationMs || Infinity),
          extrapolatedPositionMs + Math.max(0, elapsed)
        );
      }
      extrapolatedPositionMs = Math.max(0, extrapolatedPositionMs);

      const rawDur = Number(durationMs !== undefined ? durationMs : (currentSession.durationMs || 0));
      const safeDur = isNaN(rawDur) ? 0 : Math.max(0, rawDur);

      const handoffState = {
        ...currentSession,
        trackId: effectiveTrackId,
        positionMs: extrapolatedPositionMs,
        durationMs: safeDur,
        activeDeviceId: targetDeviceId,
        isPlaying: Boolean(playImmediately),
        isBuffering: false,
        volume: currentSession.volume !== undefined ? Number(currentSession.volume) : 0.8,
        isLoop: currentSession.isLoop !== undefined ? Boolean(currentSession.isLoop) : false,
        isShuffle: currentSession.isShuffle !== undefined ? Boolean(currentSession.isShuffle) : false,
        originDeviceId: deviceId,
        isTransferHandoff: true,
        updatedAt: Date.now(),
      };

      await saveSession(userId, handoffState);
      await recordHandoffTelemetry('success', {
        userId,
        originDeviceId: deviceId || null,
        targetDeviceId,
        trackId: handoffState.trackId,
        attemptId: normalizedAttemptId,
      });

      // Broadcast handoff state to entire room (target begins playback, sender pauses)
      // Echo attemptId only on the handoff reply itself so Redis session never stores stale attempt IDs.
      const broadcastHandoff = normalizedAttemptId
        ? { ...handoffState, attemptId: normalizedAttemptId }
        : handoffState;
      io.to(userRoom).emit('PLAYBACK_STATE_CHANGED', broadcastHandoff);
      const devices = await getDevices(userId);
      io.to(userRoom).emit('DEVICE_LIST_UPDATED', { devices });
      console.log(`[Transfer] user=${userId} → device=${targetDeviceId} track="${handoffState.trackId}" pos=${handoffState.positionMs}ms`);
    });
  });

  socket.on('PLAYBACK_STATE_CHANGED', (state) => {
    const { deviceId } = socket;
    if (!userId || !deviceId || !state || typeof state !== 'object') return;

    withUserLock(userId, async () => {
      let currentSession = await getSession(userId);
      if (!currentSession) {
        currentSession = createDefaultSession(deviceId);
      }

      if (
        currentSession.activeDeviceId &&
        currentSession.activeDeviceId !== deviceId &&
        !state.forceClaim
      ) {
        return; // Passive device cannot directly overwrite active state
      }

      const resolvedActiveDeviceId = state.forceClaim
        ? (state.activeDeviceId || deviceId)
        : (state.activeDeviceId || currentSession.activeDeviceId || deviceId);

      const isBuffering = state.isBuffering !== undefined
        ? Boolean(state.isBuffering)
        : Boolean(currentSession.isBuffering);

      const isPlaying = state.isPlaying !== undefined
        ? Boolean(state.isPlaying && !isBuffering)
        : Boolean(currentSession.isPlaying && !isBuffering);

      const rawPos = Number(state.positionMs !== undefined ? state.positionMs : (currentSession.positionMs ?? 0));
      const safePos = isNaN(rawPos) ? (currentSession.positionMs ?? 0) : Math.max(0, rawPos);

      const rawDur = Number(state.durationMs !== undefined ? state.durationMs : (currentSession.durationMs ?? 0));
      const safeDur = isNaN(rawDur) ? (currentSession.durationMs ?? 0) : Math.max(0, rawDur);

      const safeVol = normalizeVolume(state.volume, currentSession.volume ?? 0.8);

      const updatedSession = {
        ...currentSession,
        ...state,
        trackId: state.trackId !== undefined ? state.trackId : (currentSession.trackId || ''),
        positionMs: safePos,
        durationMs: safeDur,
        isPlaying,
        isBuffering,
        volume: safeVol,
        isLoop: state.isLoop !== undefined ? Boolean(state.isLoop) : Boolean(currentSession.isLoop),
        isShuffle: state.isShuffle !== undefined ? Boolean(state.isShuffle) : Boolean(currentSession.isShuffle),
        activeDeviceId: resolvedActiveDeviceId,
        originDeviceId: deviceId,
        isTransferHandoff: false,
        updatedAt: Date.now(),
      };
      delete updatedSession.forceClaim;

      await saveSession(userId, updatedSession);
      io.to(userRoom).emit('PLAYBACK_STATE_CHANGED', updatedSession);
    });
  });

  socket.on('POSITION_REPORT', (report) => {
    if (!report || typeof report !== 'object') return;

    withUserLock(userId, async () => {
      const session = await getSession(userId);
      if (!session || session.activeDeviceId !== socket.deviceId) return;

      const rawPos = Number(report.positionMs !== undefined ? report.positionMs : session.positionMs);
      const safePos = isNaN(rawPos) ? (session.positionMs ?? 0) : Math.max(0, rawPos);

      const rawDur = report.durationMs !== undefined ? Number(report.durationMs) : session.durationMs;
      const safeDur = isNaN(rawDur) ? (session.durationMs ?? 0) : Math.max(0, rawDur);

      // The active player's identity and transport state belong to the same
      // snapshot as its position. This also repairs a missed track-change
      // notification instead of advancing the timestamp of the previous song.
      const updatedSession = {
        ...session,
        trackId: typeof report.trackId === 'string' && report.trackId ? report.trackId : session.trackId,
        positionMs: safePos,
        durationMs: safeDur,
        isPlaying: typeof report.isPlaying === 'boolean' ? report.isPlaying : session.isPlaying,
        isBuffering: typeof report.isBuffering === 'boolean' ? report.isBuffering : session.isBuffering,
        originDeviceId: socket.deviceId,
        isTransferHandoff: false,
        updatedAt: Date.now(),
      };
      await saveSession(userId, updatedSession);

      // Send the complete session so metadata and progress always identify the
      // same track. Older clients can continue reading position/duration alone.
      socket.to(userRoom).emit('POSITION_SYNC', updatedSession);
    });
  });

  socket.on('REMOTE_CONTROL', (data) => {
    if (!data || typeof data !== 'object') return;
    const { action, payload, targetDeviceId } = data;
    const { deviceId } = socket;
    if (!userId || !action) return;

    withUserLock(userId, async () => {
      const session = await getSession(userId);
      const resolvedTargetId = targetDeviceId || session?.activeDeviceId;

      if (!resolvedTargetId || resolvedTargetId === deviceId) return;

      const safePayload = { ...(payload && typeof payload === 'object' ? payload : {}) };
      if (action === 'volume' && safePayload.volume !== undefined) {
        safePayload.volume = normalizeVolume(safePayload.volume, safePayload.volume);
      }

      const commandObj = {
        action,
        payload: safePayload,
        targetDeviceId: resolvedTargetId,
        originDeviceId: deviceId,
        timestamp: Date.now(),
      };

      const targetDev = await getDevice(userId, resolvedTargetId);
      if (targetDev && isDeviceLive(userId, resolvedTargetId, targetDev.socketId)) {
        io.to(targetDev.socketId).emit('REMOTE_COMMAND', commandObj);
      } else {
        // Fallback for a device that has not registered its socket yet or reconnected.
        socket.to(userRoom).emit('REMOTE_COMMAND', commandObj);
      }
    });
  });

  socket.on('disconnect', (reason) => {
    const { deviceId } = socket;
    console.log(`[Disconnect] user=${userId} device=${deviceId} reason=${reason}`);
    if (!deviceId) return;

    withUserLock(userId, async () => {
      const liveSock = getLiveSocket(userId, deviceId);
      const current = await getDevice(userId, deviceId);

      // Stale disconnect guard: do not delete a reconnected device on an older socket
      if ((liveSock && liveSock.id !== socket.id) || (current && current.socketId !== socket.id)) {
        return;
      }
      if (!liveSock && !current) {
        return;
      }

      removeLiveSocket(userId, deviceId, socket.id);
      await removeDevice(userId, deviceId);

      const devices = await getDevices(userId);
      io.to(userRoom).emit('DEVICE_LIST_UPDATED', { devices });
      await handleEmptyOrFallbackSession(userId, devices, deviceId);
    });
  });
});

// ============================================================================
// PERIODIC TTL SWEEPER (S2)
// Removes stale/dead devices that disconnected abruptly without socket events
// ============================================================================
const TTL_SWEEPER_INTERVAL_MS    = 30000;
const DEVICE_INACTIVITY_LIMIT_MS = 90000;

const sweeperInterval = setInterval(async () => {
  try {
    const setKeys = await redis.keys('sangita:devices:*');
    const userIds = new Set(liveSockets.keys());
    for (const key of setKeys) {
      userIds.add(key.slice('sangita:devices:'.length));
    }

    for (const userId of userIds) {
      await withUserLock(userId, async () => {
        const now = Date.now();
        const devices = await getDevices(userId);
        let removed = false;

        for (const dev of devices) {
          const lastActivity = dev.lastSeen || dev.connectedAt || 0;
          const isExpired = (now - lastActivity) > DEVICE_INACTIVITY_LIMIT_MS;
          const isSocketDead = !isDeviceLive(userId, dev.deviceId, dev.socketId);
          if (isExpired && isSocketDead) {
            removeLiveSocket(userId, dev.deviceId, dev.socketId);
            await removeDevice(userId, dev.deviceId);
            removed = true;
            console.log(`[TTL Sweeper] Removed stale device=${dev.deviceId} for user=${userId}`);
          }
        }

        if (removed) {
          const remaining = await getDevices(userId);
          io.to(`user:${userId}`).emit('DEVICE_LIST_UPDATED', { devices: remaining });
          await handleEmptyOrFallbackSession(userId, remaining);
        }
      });
    }
  } catch (err) {
    console.error('[TTL Sweeper] Error:', err.message);
  }
}, TTL_SWEEPER_INTERVAL_MS);
sweeperInterval.unref();

async function startServer() {
  await redis.init();
  httpServer.listen(PORT, () => {
    console.log(`[Sangita Sync] Redis(${redis.isMock ? 'memory' : 'connected'}) Sync Server listening on :${PORT}`);
  });
}

startServer();
