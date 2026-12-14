'use strict';

/**
 * Keypoints receiver: a gRPC backend that authenticates edges exactly like the
 * C++ backend/tester, verifies batch signatures with the Node equivalent of
 * the canonical encoding, and streams accepted frames to the browser.
 */

const fs = require('fs');
const path = require('path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');

const canonical = require('./canonical');
const configModule = require('./config');
const registry = require('./registry');

const MAX_FRAMES = 400;
const MAX_LOGS = 800;
const CLOCK_SKEW_MS = 60_000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** Live receiver state. */
let state = freshState();
let server = null;

function freshState() {
  return {
    running: false,
    host: null,
    port: null,
    protoPath: null,
    requireSignature: true,
    startedAt: null,
    error: null,
    handshakes: 0,
    handshakeFailures: 0,
    batchesAccepted: 0,
    batchesRejected: 0,
    framesReceived: 0,
    lastDevice: null,
    lastBatchSeq: null,
    lastBatchId: null,
    lastError: null,
    lastFrameAt: null,
    sessions: new Map(),
    nonces: new Map(),
    trusted: new Map(),
    frames: [],
    logs: [],
    clients: new Set(),
  };
}

function log(message, level) {
  const entry = {
    at: new Date().toISOString(),
    level: level || 'info',
    message,
  };
  state.logs.push(entry);
  if (state.logs.length > MAX_LOGS) state.logs.splice(0, state.logs.length - MAX_LOGS);
  broadcast('log', entry);
  return entry;
}

function broadcast(event, data) {
  for (const client of state.clients) {
    try {
      client.write(`event: ${event}\n`);
      client.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch {
      state.clients.delete(client);
    }
  }
}

function statsSnapshot() {
  return {
    running: state.running,
    host: state.host,
    port: state.port,
    requireSignature: state.requireSignature,
    startedAt: state.startedAt,
    error: state.error,
    handshakes: state.handshakes,
    handshakeFailures: state.handshakeFailures,
    batchesAccepted: state.batchesAccepted,
    batchesRejected: state.batchesRejected,
    framesReceived: state.framesReceived,
    lastDevice: state.lastDevice,
    lastBatchSeq: state.lastBatchSeq,
    lastBatchId: state.lastBatchId,
    lastError: state.lastError,
    lastFrameAt: state.lastFrameAt,
    sessions: state.sessions.size,
    clients: state.clients.size,
    bufferedFrames: state.frames.length,
    deviceCount: state.trusted.size,
  };
}

/** Builds the set of trusted devices from every project registry. */
function buildTrusted(config) {
  const trusted = new Map();
  const sources = [];
  for (const project of config.projects || []) {
    const registryPath = configModule.resolveIn(project, project.registry);
    const parsed = registry.read(registryPath);
    sources.push({ projectId: project.id, path: registryPath, count: parsed.entries.length });
    for (const entry of parsed.entries) trusted.set(entry.deviceId, entry.publicKey);
  }
  return { trusted, sources };
}

/**
 * Re-reads every project registry so devices added while the receiver is
 * running are trusted without a restart.
 */
function reloadTrusted() {
  try {
    const config = configModule.load();
    const { trusted } = buildTrusted(config);
    state.trusted = trusted;
  } catch {
    // Keep the previously loaded keys on a transient read error.
  }
}

function unitRange(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= -1e-5 && n <= 1 + 1e-5;
}

/** Validates a received batch. @returns {string|null} error or null. */
function validateBatch(batch) {
  if (!canonical.isValidUuid(batch.device_id)) return 'device_id must be a UUID';
  if (!canonical.isValidUuid(batch.session_id)) return 'session_id must be a UUID';
  if (!canonical.isUuidV7(batch.batch_id)) return 'batch_id must be a UUIDv7';
  if (BigInt(batch.batch_seq) < 1n) return 'batch_seq must be at least 1';

  const start = BigInt(batch.window_start_ts_ns);
  const end = BigInt(batch.window_end_ts_ns);
  if (start <= 0n || start > end) return 'invalid batch window';

  const transform = batch.coord_transform || {};
  if (
    !transform.norm_width ||
    !transform.norm_height ||
    !transform.target_width ||
    !transform.target_height
  ) {
    return 'invalid coordinate transform';
  }

  const frames = batch.frames || [];
  if (frames.length === 0) return 'batch contains no frames';

  let previous = null;
  for (const frame of frames) {
    const seq = BigInt(frame.frame_seq);
    if (previous !== null && seq <= previous) {
      return 'frame_seq is not strictly increasing';
    }
    previous = seq;

    const ts = BigInt(frame.capture_ts_ns);
    if (ts < start || ts > end) return 'frame timestamp outside the batch window';
    if (!unitRange(frame.bbox_confidence)) return 'bbox_confidence outside [0,1]';

    const keypoints = frame.keypoints || [];
    if (keypoints.length === 0 && Number(frame.bbox_confidence) !== 0) {
      return 'inconsistent detection state';
    }
    if (keypoints.length > 0 && Number(frame.bbox_confidence) <= 0) {
      return 'inconsistent detection state';
    }

    const joints = new Set();
    for (const keypoint of keypoints) {
      if (Number(keypoint.joint_id) > 16) return 'joint_id outside the COCO-17 range';
      if (joints.has(Number(keypoint.joint_id))) return 'duplicate joint_id in a frame';
      joints.add(Number(keypoint.joint_id));
      if (
        !unitRange(keypoint.x) ||
        !unitRange(keypoint.y) ||
        !unitRange(keypoint.confidence)
      ) {
        return 'keypoint value outside [0,1]';
      }
    }
  }
  return null;
}

function verifySignature(batch, publicKeyHex, required) {
  const signature = batch.payload_signature;
  if (!signature || signature.length === 0) {
    return required ? 'signature required' : null;
  }
  if (signature.length !== 64) return 'signature must be 64 bytes';
  if (!publicKeyHex) return 'device is not registered';
  const payload = canonical.batchSigningBytes(batch);
  return canonical.ed25519Verify(publicKeyHex, payload, signature)
    ? null
    : 'signature verification failed';
}

function pruneExpired() {
  const now = Date.now();
  for (const [nonce, expiry] of state.nonces) {
    if (expiry < now) state.nonces.delete(nonce);
  }
  for (const [session, info] of state.sessions) {
    if (info.expiresMs < now) state.sessions.delete(session);
  }
}

function handleHandshake(call, callback) {
  pruneExpired();
  reloadTrusted();
  const request = call.request || {};
  const response = { success: false, session_id: '', message: '' };
  const fail = (message) => {
    state.handshakeFailures += 1;
    state.lastError = message;
    response.message = message;
    log(`handshake rejected: ${message}`, 'error');
    callback(null, response);
  };

  if (!canonical.isValidUuid(request.device_id)) return fail('device_id must be a UUID');
  const nonce = String(request.nonce || '');
  if (!/^[0-9a-f]{16,128}$/i.test(nonce)) return fail('nonce must be 16-128 hex characters');
  const signature = request.signature;
  if (!signature || signature.length !== 64) return fail('signature must be 64 bytes');

  const timestamp = BigInt(request.timestamp_ms);
  const now = Date.now();
  const skew = timestamp - BigInt(now);
  if (skew > CLOCK_SKEW_MS || skew < -CLOCK_SKEW_MS) {
    return fail('timestamp outside the freshness window');
  }

  const publicKey = state.trusted.get(request.device_id);
  if (!publicKey) return fail('unknown device');

  const payload = canonical.connectSigningPayload(
    request.device_id,
    request.timestamp_ms,
    nonce
  );
  if (!canonical.ed25519Verify(publicKey, payload, signature)) {
    return fail('signature verification failed');
  }

  const nonceKey = `${request.device_id}|${nonce}`;
  if (state.nonces.has(nonceKey)) return fail('nonce already used');
  state.nonces.set(nonceKey, now + 2 * CLOCK_SKEW_MS);

  const sessionId = canonical.uuidV7();
  state.sessions.set(sessionId, {
    deviceId: request.device_id,
    expiresMs: now + SESSION_TTL_MS,
  });
  state.handshakes += 1;
  state.lastDevice = request.device_id;

  response.success = true;
  response.session_id = sessionId;
  response.message = 'session established';
  log(`handshake ok device=${request.device_id} session=${sessionId}`);
  broadcast('stats', statsSnapshot());
  callback(null, response);
}

function handleStream(call) {
  call.on('data', (batch) => {
    pruneExpired();
    const ack = {
      device_id: batch.device_id || '',
      session_id: batch.session_id || '',
      batch_id: batch.batch_id || '',
      success: false,
      error: '',
    };

    const reject = (message) => {
      state.batchesRejected += 1;
      state.lastError = message;
      ack.error = message;
      log(`batch rejected id=${batch.batch_id} error=${message}`, 'error');
      call.write(ack);
    };

    const session = state.sessions.get(batch.session_id);
    if (validateBatch(batch) || !session || session.deviceId !== batch.device_id) {
      const message =
        validateBatch(batch) ||
        (session ? 'session is bound to a different device' : 'unknown session');
      return reject(message);
    }

    const publicKey = state.trusted.get(batch.device_id);
    const signatureError = verifySignature(
      batch,
      publicKey,
      state.requireSignature
    );
    if (signatureError) return reject(signatureError);

    state.batchesAccepted += 1;
    state.lastDevice = batch.device_id;
    state.lastBatchSeq = batch.batch_seq;
    state.lastBatchId = batch.batch_id;

    for (const frame of batch.frames || []) {
      const event = {
        receivedAt: new Date().toISOString(),
        deviceId: batch.device_id,
        batchId: batch.batch_id,
        batchSeq: batch.batch_seq,
        windowStart: batch.window_start_ts_ns,
        windowEnd: batch.window_end_ts_ns,
        transform: batch.coord_transform,
        frame,
      };
      state.frames.push(event);
      state.framesReceived += 1;
      state.lastFrameAt = event.receivedAt;
      broadcast('frame', event);
    }
    if (state.frames.length > MAX_FRAMES) {
      state.frames.splice(0, state.frames.length - MAX_FRAMES);
    }

    ack.success = true;
    log(
      `batch accepted device=${batch.device_id} seq=${batch.batch_seq} id=${batch.batch_id} frames=${(batch.frames || []).length}`
    );
    call.write(ack);
    broadcast('stats', statsSnapshot());
  });

  call.on('end', () => call.end());
  call.on('error', (error) => {
    if (error && error.code !== grpc.status.CANCELLED) {
      log(`stream error: ${error.message}`, 'error');
    }
  });
}

/** Starts the receiver. @returns {Promise<object>} status or error. */
function start(config) {
  if (state.running) return Promise.resolve({ ok: false, error: 'already running' });

  const receiver = config.receiver || {};
  const protoPath = path.isAbsolute(receiver.protoPath || '')
    ? receiver.protoPath
    : path.join(configModule.root(), receiver.protoPath || 'proto/skeleton_telemetry.proto');
  if (!fs.existsSync(protoPath)) {
    return Promise.resolve({ ok: false, error: `proto not found: ${protoPath}` });
  }

  const { trusted, sources } = buildTrusted(config);

  let serviceDefinition;
  try {
    const packageDefinition = protoLoader.loadSync(protoPath, {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
      bytes: Buffer,
    });
    const proto = grpc.loadPackageDefinition(packageDefinition);
    serviceDefinition = proto.skeleton.telemetry.SkeletonTelemetryService.service;
  } catch (error) {
    return Promise.resolve({ ok: false, error: `proto load failed: ${error.message}` });
  }

  state = freshState();
  state.host = receiver.host || '0.0.0.0';
  state.port = receiver.port || 50051;
  state.protoPath = protoPath;
  state.requireSignature = receiver.requireSignature !== false;
  state.trusted = trusted;

  server = new grpc.Server();
  server.addService(serviceDefinition, {
    Handshake: handleHandshake,
    StreamKeypointBatches: handleStream,
  });

  const address = `${state.host}:${state.port}`;
  return new Promise((resolve) => {
    server.bindAsync(address, grpc.ServerCredentials.createInsecure(), (error, boundPort) => {
      if (error) {
        state.error = error.message;
        log(`bind failed: ${error.message}`, 'error');
        server = null;
        return resolve({ ok: false, error: error.message });
      }
      state.running = true;
      state.port = boundPort;
      state.startedAt = new Date().toISOString();
      log(
        `listening on ${state.host}:${boundPort} trusted=${trusted.size} requireSignature=${state.requireSignature}`
      );
      log(
        `registry sources: ${sources.map((s) => `${s.projectId}(${s.count})`).join(', ') || 'none'}`
      );
      broadcast('stats', statsSnapshot());
      resolve({ ok: true, ...statsSnapshot() });
    });
  });
}

/** Stops the receiver and resolves once the server has shut down. */
function stop() {
  if (!state.running || !server) {
    return Promise.resolve({ ok: false, error: 'not running' });
  }
  const closing = server;
  server = null;
  return new Promise((resolve) => {
    closing.tryShutdown(() => {
      state.running = false;
      log('receiver stopped');
      broadcast('stats', statsSnapshot());
      resolve({ ok: true });
    });
  });
}

function frames(limit) {
  const count = Math.min(Number(limit) || 60, MAX_FRAMES);
  return state.frames.slice(-count);
}

function logs() {
  return state.logs;
}

function addClient(res) {
  state.clients.add(res);
  res.on('close', () => state.clients.delete(res));
}

module.exports = {
  start,
  stop,
  frames,
  logs,
  stats: statsSnapshot,
  addClient,
  buildTrusted,
};
