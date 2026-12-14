'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

/** Running children keyed by service id. */
const running = new Map();

/** @returns {string} Log file path for a service. */
function logPath(id) {
  return path.join(require('./config').logsDir(), `${id}.log`);
}

/** @returns {object|undefined} Service definition by id. */
function find(config, id) {
  return (config.services || []).find((service) => service.id === id);
}

/** @returns {object} Runtime + definition status for every service. */
function status(config) {
  return (config.services || []).map((service) => {
    const state = running.get(service.id);
    return {
      id: service.id,
      name: service.name,
      projectId: service.projectId,
      command: service.command,
      loggingTo: logPath(service.id),
      running: Boolean(state && state.child && !state.child.killed),
      pid: state ? state.pid : null,
      startedAt: state ? state.startedAt : null,
    };
  });
}

/**
 * Starts a configured service.
 * @returns {{ok: boolean, error?: string, pid?: number}}
 */
function start(config, projectResolver, id) {
  if (config.allowRun === false) {
    return { ok: false, error: 'running commands is disabled in settings' };
  }
  const service = find(config, id);
  if (!service) return { ok: false, error: 'unknown service' };
  const existing = running.get(id);
  if (existing && existing.child && !existing.child.killed) {
    return { ok: false, error: 'service already running', pid: existing.pid };
  }

  const project = projectResolver(config, service.projectId);
  const cwd = project ? project.root : require('./config').root();
  const destination = logPath(id);
  const stream = fs.createWriteStream(destination, { flags: 'a' });

  stream.write(
    `\n===== ${new Date().toISOString()} start: ${service.command} =====\n`
  );

  const child = spawn('bash', ['-lc', service.command], {
    cwd,
    env: process.env,
  });
  child.stdout.pipe(stream, { end: false });
  child.stderr.pipe(stream, { end: false });

  running.set(id, {
    child,
    pid: child.pid,
    startedAt: new Date().toISOString(),
    stream,
  });

  child.on('exit', (code, signal) => {
    stream.write(
      `===== ${new Date().toISOString()} exit code=${code} signal=${signal} =====\n`
    );
    stream.end();
    running.delete(id);
  });

  return { ok: true, pid: child.pid };
}

/** Stops a running service with SIGTERM, then SIGKILL. */
function stop(id) {
  const state = running.get(id);
  if (!state || !state.child || state.child.killed) {
    return { ok: false, error: 'service is not running' };
  }
  const { child } = state;
  child.kill('SIGTERM');
  setTimeout(() => {
    if (!child.killed) child.kill('SIGKILL');
  }, 4000);
  return { ok: true };
}

/** Stops every tracked service (used on dashboard shutdown). */
function stopAll() {
  for (const id of running.keys()) stop(id);
}

module.exports = { status, start, stop, stopAll, logPath };
