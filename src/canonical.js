'use strict';

/**
 * Byte-exact re-implementation of the C++ canonical encodings used for
 * Ed25519 signatures. Keep this in lockstep with `src/common/canonical.cpp`
 * in the bhoaneyes project; a mismatch rejects every batch.
 */

const crypto = require('crypto');

const CONNECT_DOMAIN = 'SKELETON-CONNECT-V1';
const BATCH_DOMAIN = 'SKELETON-BATCH-V1';

/** Ed25519 SPKI DER prefix for a raw 32-byte public key. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
/** Ed25519 PKCS8 DER prefix for a raw 32-byte private key. */
const ED25519_PKCS8_PREFIX = Buffer.from(
  '302e020100300506032b657004220420',
  'hex'
);

function u8(value) {
  return Buffer.from([Number(value) & 0xff]);
}

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(Number(value) >>> 0, 0);
  return buffer;
}

function u64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value), 0);
  return buffer;
}

function i64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigInt64LE(BigInt(value), 0);
  return buffer;
}

function f32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeFloatLE(Number(value), 0);
  return buffer;
}

function lengthPrefixed(str) {
  const bytes = Buffer.from(String(str == null ? '' : str), 'utf8');
  return Buffer.concat([u32(bytes.length), bytes]);
}

/** Canonical bytes for the Ed25519 handshake signature. */
function connectSigningPayload(deviceId, timestampMs, nonce) {
  return Buffer.from(
    `${CONNECT_DOMAIN}|${deviceId}|${timestampMs}|${nonce}`,
    'utf8'
  );
}

/** Canonical bytes for the Ed25519 batch signature. */
function batchSigningBytes(batch) {
  const parts = [lengthPrefixed(BATCH_DOMAIN)];
  parts.push(lengthPrefixed(batch.batch_id));
  parts.push(lengthPrefixed(batch.device_id));
  parts.push(lengthPrefixed(batch.session_id));
  parts.push(u64(batch.batch_seq));
  parts.push(i64(batch.window_start_ts_ns));
  parts.push(i64(batch.window_end_ts_ns));

  const transform = batch.coord_transform || {};
  parts.push(u32(transform.norm_width || 0));
  parts.push(u32(transform.norm_height || 0));
  parts.push(u32(transform.target_width || 0));
  parts.push(u32(transform.target_height || 0));
  parts.push(u8(transform.letterboxed ? 1 : 0));

  const frames = batch.frames || [];
  parts.push(u32(frames.length));
  for (const frame of frames) {
    parts.push(u64(frame.frame_seq));
    parts.push(i64(frame.capture_ts_ns));
    parts.push(f32(frame.bbox_confidence || 0));
    const keypoints = frame.keypoints || [];
    parts.push(u32(keypoints.length));
    for (const keypoint of keypoints) {
      parts.push(u32(keypoint.joint_id || 0));
      parts.push(f32(keypoint.x || 0));
      parts.push(f32(keypoint.y || 0));
      parts.push(f32(keypoint.confidence || 0));
    }
  }
  return Buffer.concat(parts);
}

/** Verifies an Ed25519 signature given hex public key + message + signature. */
function ed25519Verify(publicKeyHex, message, signature) {
  const raw = Buffer.from(publicKeyHex, 'hex');
  if (raw.length !== 32) return false;
  const key = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
  const sig = Buffer.isBuffer(signature) ? signature : Buffer.from(signature);
  if (sig.length !== 64) return false;
  return crypto.verify(null, Buffer.from(message), key, sig);
}

/** Signs bytes with a raw 32-byte Ed25519 private key (for test senders). */
function ed25519Sign(privateKeyHex, message) {
  const raw = Buffer.from(privateKeyHex, 'hex');
  const key = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]),
    format: 'der',
    type: 'pkcs8',
  });
  return crypto.sign(null, Buffer.from(message), key);
}

/** @returns {string} The raw public key hex for a raw private key hex. */
function publicFromPrivate(privateKeyHex) {
  const raw = Buffer.from(privateKeyHex, 'hex');
  const key = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = crypto
    .createPublicKey(key)
    .export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32).toString('hex');
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isUuidV7(value) {
  if (!isValidUuid(value)) return false;
  return value[14].toLowerCase() === '7';
}

/** Generates a UUIDv7-ish identifier (time-ordered prefix + randomness). */
function uuidV7() {
  const ms = BigInt(Date.now());
  const hex = ms.toString(16).padStart(12, '0');
  const random = crypto.randomBytes(10);
  const rand = random.toString('hex');
  const b = rand.split('');
  // version 7
  b[3] = '7';
  // variant 10xx
  const variant = (parseInt(b[4], 16) & 0x3) | 0x8;
  b[4] = variant.toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${b[0]}${b[1]}${b[2]}${b[3]}-${
    b[4]
  }${b[5]}${b[6]}${b[7]}-${b.slice(8, 20).join('')}`;
}

/** Generates a raw Ed25519 key pair as hex strings. */
function generateEd25519KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privateRaw = privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .subarray(-32);
  const publicRaw = publicKey
    .export({ format: 'der', type: 'spki' })
    .subarray(-32);
  return {
    privateKeyHex: privateRaw.toString('hex'),
    publicKeyHex: publicRaw.toString('hex'),
  };
}

module.exports = {
  connectSigningPayload,
  batchSigningBytes,
  ed25519Verify,
  ed25519Sign,
  generateEd25519KeyPair,
  publicFromPrivate,
  isValidUuid,
  isUuidV7,
  uuidV7,
};
