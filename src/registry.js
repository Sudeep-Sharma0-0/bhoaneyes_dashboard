'use strict';

const fs = require('fs');
const path = require('path');

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[0-9a-f]{64}$/i;

/** @returns {boolean} Whether value is a canonical UUID. */
function isValidUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** @returns {boolean} Whether value is a 32-byte hex public key. */
function isValidPublicKey(value) {
  return typeof value === 'string' && KEY_RE.test(value);
}

/**
 * Parses a devices.conf registry.
 * Format: one `<device-uuid> <public-key-hex>` per line; `#` starts a comment.
 */
function parse(text) {
  const entries = [];
  const problems = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 2) {
      problems.push({ line: index + 1, message: 'expected two fields' });
      return;
    }
    const [deviceId, publicKey] = parts;
    if (!isValidUuid(deviceId)) {
      problems.push({ line: index + 1, message: 'invalid device id UUID' });
      return;
    }
    if (!isValidPublicKey(publicKey)) {
      problems.push({ line: index + 1, message: 'invalid public key' });
      return;
    }
    entries.push({ deviceId, publicKey });
  });
  return { entries, problems };
}

/** Serialises registry entries, preserving header comments. */
function serialize(entries) {
  const header = [
    '# Managed by bhoaneyes_dashboard.',
    '# Format: <device-uuid> <ed25519-public-key-hex>',
    '',
  ];
  const lines = entries.map((e) => `${e.deviceId} ${e.publicKey}`);
  return header.concat(lines).join('\n') + (lines.length ? '\n' : '');
}

/**
 * Reads a registry file.
 * @returns {{path: string, exists: boolean, entries: Array, problems: Array}}
 */
function read(registryPath) {
  if (!registryPath) {
    return { path: '', exists: false, entries: [], problems: [] };
  }
  if (!fs.existsSync(registryPath)) {
    return { path: registryPath, exists: false, entries: [], problems: [] };
  }
  const text = fs.readFileSync(registryPath, 'utf8');
  const parsed = parse(text);
  return {
    path: registryPath,
    exists: true,
    entries: parsed.entries,
    problems: parsed.problems,
  };
}

/**
 * Adds or replaces one entry and writes the file.
 * @returns {{ok: boolean, error?: string, entries?: Array}}
 */
function add(registryPath, deviceId, publicKey) {
  if (!isValidUuid(deviceId)) return { ok: false, error: 'invalid device id' };
  if (!isValidPublicKey(publicKey)) {
    return { ok: false, error: 'public key must be 64 hex characters' };
  }
  const current = read(registryPath);
  const entries = current.entries.filter((e) => e.deviceId !== deviceId);
  entries.push({ deviceId, publicKey });
  entries.sort((a, b) => a.deviceId.localeCompare(b.deviceId));
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  fs.writeFileSync(registryPath, serialize(entries));
  return { ok: true, entries };
}

/** Removes one entry by device id. @returns {{ok: boolean, entries: Array}} */
function remove(registryPath, deviceId) {
  const current = read(registryPath);
  const entries = current.entries.filter((e) => e.deviceId !== deviceId);
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  fs.writeFileSync(registryPath, serialize(entries));
  return { ok: true, entries };
}

module.exports = {
  isValidUuid,
  isValidPublicKey,
  parse,
  serialize,
  read,
  add,
  remove,
};
