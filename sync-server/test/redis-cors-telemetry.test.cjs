'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { io } = require('../../frontend/node_modules/socket.io-client');

function tokenFor(user, secret) {
  const payload = Buffer.from(
    JSON.stringify({ u: user, exp: Math.floor(Date.now() / 1000) + 300 })
  ).toString('base64url');
  return `${payload}.${crypto.createHmac('sha256', secret).update(payload).digest('hex')}`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function onceEvent(socket, event, predicate = () => true, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    const handler = (value) => {
      if (predicate(value)) {
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(value);
      }
    };
    socket.on(event, handler);
  });
}

async function startSyncServer(envOverrides = {}) {
  const port = await freePort();
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      SYNC_PORT: String(port),
      REDIS_URL: 'redis://127.0.0.1:1',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    let output = '';
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Sync server timeout. stderr=${stderr}`)), 10000);
    server.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    server.once('exit', (code) => reject(new Error(`Sync server exited (${code}). stderr=${stderr}`)));
  });

  return { server, port };
}

function connectSocket(port, secret, user, extraOptions = {}) {
  return new Promise((resolve, reject) => {
    const socket = io(`http://127.0.0.1:${port}`, {
      auth: { token: tokenFor(user, secret) },
      transports: ['websocket'],
      reconnection: false,
      ...extraOptions,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => reject(err));
  });
}

function httpGet(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method: 'GET', headers },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, headers: res.headers, json: JSON.parse(body) });
          } catch {
            resolve({ status: res.statusCode, headers: res.headers, body });
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * Lightweight RESP2 TCP Redis mock server for testing real ioredis persistence across restarts.
 */
function createMockRedisServer() {
  const kv = new Map();       // key -> { type: 'string'|'set'|'hash'|'list', value, expiresAt? }
  const sockets = new Set();

  function getEntry(key) {
    const entry = kv.get(key);
    if (!entry) return null;
    if (entry.expiresAt && Date.now() >= entry.expiresAt) {
      kv.delete(key);
      return null;
    }
    return entry;
  }

  function encodeBulk(str) {
    if (str === null || str === undefined) return Buffer.from('$-1\r\n');
    const buf = Buffer.from(String(str), 'utf8');
    return Buffer.concat([Buffer.from(`$${buf.length}\r\n`), buf, Buffer.from('\r\n')]);
  }

  function encodeArray(items) {
    const parts = [Buffer.from(`*${items.length}\r\n`)];
    for (const item of items) parts.push(encodeBulk(item));
    return Buffer.concat(parts);
  }

  function parseRespCommands(buffer) {
    const commands = [];
    let offset = 0;

    while (offset < buffer.length) {
      if (buffer[offset] === 0x2a /* '*' */) {
        const lineEnd = buffer.indexOf('\r\n', offset);
        if (lineEnd < 0) break;
        const count = Number(buffer.slice(offset + 1, lineEnd).toString('utf8'));
        let pos = lineEnd + 2;
        const args = [];
        let incomplete = false;
        for (let i = 0; i < count; i++) {
          if (pos >= buffer.length || buffer[pos] !== 0x24 /* '$' */) {
            incomplete = true;
            break;
          }
          const argLenEnd = buffer.indexOf('\r\n', pos);
          if (argLenEnd < 0) {
            incomplete = true;
            break;
          }
          const len = Number(buffer.slice(pos + 1, argLenEnd).toString('utf8'));
          const argStart = argLenEnd + 2;
          const argEnd = argStart + len;
          if (argEnd + 2 > buffer.length) {
            incomplete = true;
            break;
          }
          args.push(buffer.slice(argStart, argEnd).toString('utf8'));
          pos = argEnd + 2;
        }
        if (incomplete) break;
        commands.push(args);
        offset = pos;
      } else {
        const lineEnd = buffer.indexOf('\r\n', offset);
        if (lineEnd < 0) break;
        const line = buffer.slice(offset, lineEnd).toString('utf8').trim();
        if (line) commands.push(line.split(/\s+/));
        offset = lineEnd + 2;
      }
    }

    return { commands, rest: buffer.slice(offset) };
  }

  function handleCommand(args) {
    const cmd = (args[0] || '').toUpperCase();
    switch (cmd) {
      case 'PING':
        return Buffer.from('+PONG\r\n');
      case 'INFO':
        return encodeBulk('');
      case 'CLIENT':
      case 'SELECT':
        return Buffer.from('+OK\r\n');
      case 'QUIT':
        return Buffer.from('+OK\r\n');
      case 'SET': {
        kv.set(args[1], { type: 'string', value: args[2], expiresAt: null });
        return Buffer.from('+OK\r\n');
      }
      case 'SETEX': {
        const ttlSec = Number(args[2]);
        kv.set(args[1], {
          type: 'string',
          value: args[3],
          expiresAt: Date.now() + ttlSec * 1000,
          ttlSec,
        });
        return Buffer.from('+OK\r\n');
      }
      case 'GET': {
        const e = getEntry(args[1]);
        return encodeBulk(e && e.type === 'string' ? e.value : null);
      }
      case 'DEL': {
        let count = 0;
        for (const k of args.slice(1)) {
          if (kv.delete(k)) count++;
        }
        return Buffer.from(`:${count}\r\n`);
      }
      case 'SADD': {
        let e = getEntry(args[1]);
        if (!e || e.type !== 'set') {
          e = { type: 'set', value: new Set() };
          kv.set(args[1], e);
        }
        let added = 0;
        for (const m of args.slice(2)) {
          if (!e.value.has(m)) {
            e.value.add(m);
            added++;
          }
        }
        return Buffer.from(`:${added}\r\n`);
      }
      case 'SREM': {
        const e = getEntry(args[1]);
        if (!e || e.type !== 'set') return Buffer.from(':0\r\n');
        let removed = 0;
        for (const m of args.slice(2)) {
          if (e.value.delete(m)) removed++;
        }
        return Buffer.from(`:${removed}\r\n`);
      }
      case 'SMEMBERS': {
        const e = getEntry(args[1]);
        return encodeArray(e && e.type === 'set' ? Array.from(e.value) : []);
      }
      case 'HINCRBY': {
        let e = getEntry(args[1]);
        if (!e || e.type !== 'hash') {
          e = { type: 'hash', value: {} };
          kv.set(args[1], e);
        }
        const next = (Number(e.value[args[2]]) || 0) + Number(args[3]);
        e.value[args[2]] = String(next);
        return Buffer.from(`:${next}\r\n`);
      }
      case 'HGETALL': {
        const e = getEntry(args[1]);
        if (!e || e.type !== 'hash') return encodeArray([]);
        const flat = [];
        for (const [k, v] of Object.entries(e.value)) {
          flat.push(k, v);
        }
        return encodeArray(flat);
      }
      case 'LPUSH': {
        let e = getEntry(args[1]);
        if (!e || e.type !== 'list') {
          e = { type: 'list', value: [] };
          kv.set(args[1], e);
        }
        for (const v of args.slice(2)) {
          e.value.unshift(v);
        }
        return Buffer.from(`:${e.value.length}\r\n`);
      }
      case 'LTRIM': {
        const e = getEntry(args[1]);
        if (e && e.type === 'list') {
          const start = Number(args[2]);
          const stop = Number(args[3]);
          const s = start < 0 ? Math.max(0, e.value.length + start) : start;
          const end = stop < 0 ? e.value.length + 1 + stop : stop + 1;
          e.value = e.value.slice(s, end);
        }
        return Buffer.from('+OK\r\n');
      }
      case 'LRANGE': {
        const e = getEntry(args[1]);
        if (!e || e.type !== 'list') return encodeArray([]);
        const start = Number(args[2]);
        const stop = Number(args[3]);
        const s = start < 0 ? Math.max(0, e.value.length + start) : start;
        const end = stop < 0 ? e.value.length + 1 + stop : stop + 1;
        return encodeArray(e.value.slice(s, end));
      }
      case 'KEYS': {
        const escaped = (args[1] || '*').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
        const regex = new RegExp(`^${escaped}$`);
        const matches = [];
        for (const k of Array.from(kv.keys())) {
          if (getEntry(k) && regex.test(k)) matches.push(k);
        }
        return encodeArray(matches);
      }
      default:
        return Buffer.from(`-ERR unknown command '${cmd}'\r\n`);
    }
  }

  const tcpServer = net.createServer((socket) => {
    sockets.add(socket);
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = parseRespCommands(buf);
      buf = parsed.rest;
      for (const args of parsed.commands) {
        socket.write(handleCommand(args));
        if ((args[0] || '').toUpperCase() === 'QUIT') {
          socket.end();
        }
      }
    });
    socket.on('close', () => sockets.delete(socket));
  });

  return {
    kv,
    async listen() {
      const port = await freePort();
      await new Promise((resolve) => tcpServer.listen(port, '127.0.0.1', resolve));
      return port;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => tcpServer.close(resolve));
    },
  };
}

test('Redis-backed session & device TTL persistence survives sync-server restart', async () => {
  const mockRedis = createMockRedisServer();
  const redisPort = await mockRedis.listen();
  const redisUrl = `redis://127.0.0.1:${redisPort}`;
  const secret = 'redis-persistence-test-secret';

  let instance1;
  let instance2;
  const sockets = [];

  try {
    instance1 = await startSyncServer({ SECRET_KEY: secret, REDIS_URL: redisUrl });

    const health1 = await httpGet(instance1.port, '/health');
    assert.equal(health1.status, 200);
    assert.equal(health1.json.status, 'ok');
    assert.equal(health1.json.redis, 'connected');
    assert.equal(health1.json.active_devices, 0);

    const web1 = await connectSocket(instance1.port, secret, 'alice');
    sockets.push(web1);
    const registered = onceEvent(web1, 'DEVICE_LIST_UPDATED', (v) =>
      v.devices.some((d) => d.deviceId === 'web-player')
    );
    web1.emit('REGISTER_DEVICE', {
      deviceId: 'web-player',
      deviceName: 'Chrome Web',
      deviceType: 'desktop',
    });
    await registered;

    // Emit playback state & heartbeat
    const stateSaved = onceEvent(web1, 'PLAYBACK_STATE_CHANGED', (s) => s.trackId === 'Classical/Bhairavi.flac');
    web1.emit('PLAYBACK_STATE_CHANGED', {
      trackId: 'Classical/Bhairavi.flac',
      positionMs: 45000,
      durationMs: 300000,
      isPlaying: true,
      isBuffering: false,
      volume: 0.7,
    });
    await stateSaved;

    web1.emit('HEARTBEAT', { deviceId: 'web-player' });
    await new Promise((r) => setTimeout(r, 100));

    // Verify TTL=120s stored on device key in Redis
    const devEntry = mockRedis.kv.get('sangita:device:alice:web-player');
    assert.ok(devEntry, 'Device record must be stored in Redis');
    assert.equal(devEntry.ttlSec, 120, 'Device TTL must be 120s via setex');

    const telemetry1 = await httpGet(instance1.port, '/telemetry');
    assert.equal(telemetry1.status, 200);
    assert.equal(telemetry1.json.active_devices, 1);
    assert.equal(telemetry1.json.active_sessions, 1);

    // Simulate abrupt sync-server restart
    await new Promise((resolve) => {
      instance1.server.once('exit', resolve);
      instance1.server.kill('SIGKILL');
    });
    web1.close();

    // Start new sync-server instance connected to the same Redis
    instance2 = await startSyncServer({ SECRET_KEY: secret, REDIS_URL: redisUrl });

    const telemetryBeforeReconnect = await httpGet(instance2.port, '/telemetry');
    assert.equal(telemetryBeforeReconnect.json.active_sessions, 1, 'Session survives restart in Redis');

    // Reconnect client and verify snapshot restoration from Redis
    const web2 = await connectSocket(instance2.port, secret, 'alice');
    sockets.push(web2);
    const restoredPromise = onceEvent(
      web2,
      'PLAYBACK_STATE_CHANGED',
      (s) => s.trackId === 'Classical/Bhairavi.flac'
    );
    web2.emit('REGISTER_DEVICE', {
      deviceId: 'web-player',
      deviceName: 'Chrome Web',
      deviceType: 'desktop',
    });
    const restored = await restoredPromise;
    assert.equal(restored.activeDeviceId, 'web-player');
    assert.equal(restored.positionMs, 45000);
    assert.equal(restored.durationMs, 300000);
    assert.equal(restored.volume, 0.7);
    assert.equal(restored.isPlaying, true);
  } finally {
    sockets.forEach((s) => s.disconnect());
    if (instance1) instance1.server.kill();
    if (instance2) instance2.server.kill();
    await mockRedis.close();
  }
});

test('CORS_ORIGIN comma-separated allowlist parsing and enforcement for HTTP and Socket.IO', async () => {
  const secret = 'cors-allowlist-test-secret';
  const { server, port } = await startSyncServer({
    SECRET_KEY: secret,
    CORS_ORIGIN: ' http://localhost:5050 , https://music.sangita.local , ',
  });
  const sockets = [];

  try {
    // Allowed HTTP origins get Access-Control-Allow-Origin echoed
    const res1 = await httpGet(port, '/health', { Origin: 'http://localhost:5050' });
    assert.equal(res1.status, 200);
    assert.equal(res1.headers['access-control-allow-origin'], 'http://localhost:5050');

    const res2 = await httpGet(port, '/telemetry', { Origin: 'https://music.sangita.local' });
    assert.equal(res2.status, 200);
    assert.equal(res2.headers['access-control-allow-origin'], 'https://music.sangita.local');

    // Disallowed HTTP origin must NOT receive Access-Control-Allow-Origin
    const resDisallowed = await httpGet(port, '/health', { Origin: 'https://evil.example.com' });
    assert.equal(resDisallowed.headers['access-control-allow-origin'], undefined);

    // Allowed Socket.IO Origin connects cleanly
    const allowedSocket = await connectSocket(port, secret, 'alice', {
      extraHeaders: { Origin: 'https://music.sangita.local' },
    });
    sockets.push(allowedSocket);
    assert.equal(allowedSocket.connected, true);

    // Disallowed Socket.IO Origin is rejected
    await assert.rejects(
      () =>
        connectSocket(port, secret, 'alice', {
          extraHeaders: { Origin: 'https://evil.example.com' },
        }),
      (err) => Boolean(err)
    );

    // Same-host proxied Origin (e.g. LAN IP or Cloudflare Tunnel via Nginx) connects cleanly
    const sameHostSocket = await connectSocket(port, secret, 'alice', {
      extraHeaders: {
        Origin: 'https://tunnel.sangita.local',
        Host: 'tunnel.sangita.local',
      },
    });
    sockets.push(sameHostSocket);
    assert.equal(sameHostSocket.connected, true);
  } finally {
    sockets.forEach((s) => s.disconnect());
    server.kill();
  }
});

test('TRANSFER_PLAYBACK success & failure telemetry, /health memory mode, and 200-entry ring buffer cap', async () => {
  const secret = 'telemetry-handoff-test-secret';
  const { server, port } = await startSyncServer({
    SECRET_KEY: secret,
    REDIS_URL: 'redis://127.0.0.1:1',
  });
  const sockets = [];

  try {
    const health = await httpGet(port, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.redis, 'memory');
    assert.equal(health.json.active_devices, 0);

    const web = await connectSocket(port, secret, 'alice');
    sockets.push(web);
    web.emit('REGISTER_DEVICE', { deviceId: 'web-1', deviceName: 'Web', deviceType: 'desktop' });
    await onceEvent(web, 'DEVICE_LIST_UPDATED', (v) => v.devices.length === 1);

    const phone = await connectSocket(port, secret, 'alice');
    sockets.push(phone);
    phone.emit('REGISTER_DEVICE', { deviceId: 'phone-1', deviceName: 'Phone', deviceType: 'mobile' });
    await onceEvent(phone, 'DEVICE_LIST_UPDATED', (v) => v.devices.length === 2);

    const healthActive = await httpGet(port, '/health');
    assert.equal(healthActive.json.active_devices, 2);

    // 2 successful handoffs
    const h1 = onceEvent(phone, 'PLAYBACK_STATE_CHANGED', (s) => s.isTransferHandoff && s.activeDeviceId === 'phone-1');
    web.emit('TRANSFER_PLAYBACK', { targetDeviceId: 'phone-1', trackId: 'TrackA.mp3', positionMs: 1000 });
    await h1;

    const h2 = onceEvent(web, 'PLAYBACK_STATE_CHANGED', (s) => s.isTransferHandoff && s.activeDeviceId === 'web-1');
    phone.emit('TRANSFER_PLAYBACK', { targetDeviceId: 'web-1', trackId: 'TrackB.mp3', positionMs: 2000 });
    await h2;

    // 1 failed handoff to offline device
    const fail1 = onceEvent(web, 'TRANSFER_FAILED', (e) => e.targetDeviceId === 'offline-speaker');
    web.emit('TRANSFER_PLAYBACK', { targetDeviceId: 'offline-speaker', trackId: 'TrackB.mp3', attemptId: 'att-1' });
    await fail1;

    const tel = await httpGet(port, '/telemetry');
    assert.equal(tel.status, 200);
    assert.equal(tel.json.active_devices, 2);
    assert.equal(tel.json.active_sessions, 1);
    assert.equal(tel.json.handoff_stats.success, 2);
    assert.equal(tel.json.handoff_stats.failed, 1);
    assert.equal(tel.json.handoff_stats.total, 3);
    assert.equal(tel.json.handoff_stats.success_rate, 66.67);
    assert.equal(tel.json.handoff_stats.recent.length, 3);
    assert.equal(tel.json.handoff_stats.recent[0].status, 'failed');
    assert.equal(tel.json.handoff_stats.recent[0].targetDeviceId, 'offline-speaker');
    assert.equal(tel.json.handoff_stats.recent[0].attemptId, 'att-1');
    assert.equal(tel.json.handoff_stats.recent[1].status, 'success');
    assert.equal(tel.json.handoff_stats.recent[2].status, 'success');

    // Verify 200-entry ring buffer cap by emitting 202 more failed transfers
    let failCount = 0;
    const allFailed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Only got ${failCount} failures`)), 5000);
      web.on('TRANSFER_FAILED', () => {
        failCount++;
        if (failCount === 202) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    for (let i = 0; i < 202; i++) {
      web.emit('TRANSFER_PLAYBACK', { targetDeviceId: `offline-${i}`, trackId: 'TrackB.mp3' });
    }
    await allFailed;

    const telCapped = await httpGet(port, '/telemetry');
    assert.equal(telCapped.json.handoff_stats.success, 2);
    assert.equal(telCapped.json.handoff_stats.failed, 203);
    assert.equal(telCapped.json.handoff_stats.total, 205);
    assert.equal(telCapped.json.handoff_stats.recent.length, 200, 'Ring buffer must be capped at 200 entries');
  } finally {
    sockets.forEach((s) => s.disconnect());
    server.kill();
  }
});
