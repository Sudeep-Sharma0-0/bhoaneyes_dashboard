'use strict';

/**
 * Edge control panel backend: builds and runs the bhoaneyes_edge command,
 * captures its output, and reports edge-specific diagnostics (binary, HEF,
 * key, camera devices, Hailo runtime and build support).
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const configModule = require('./config');
const diagnostics = require('./diagnostics');
const registry = require('./registry');

let state = {
  running: false,
  pid: null,
  command: null,
  cwd: null,
  startedAt: null,
  exit: null,
  child: null,
};

function logPath() {
  return path.join(configModule.logsDir(), 'edge.log');
}

/** Quotes one argument for a POSIX shell. */
function shellQuote(value) {
  const text = String(value);
  if (text === '') return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Builds the edge argument list from request parameters. */
function buildArgs(params) {
  const args = [];
  const push = (flag, value) => {
    if (value === undefined || value === null || value === '') return;
    args.push(flag, String(value));
  };

  if (params.replay) {
    push('--keypoints', params.keypointsFile || 'keypoints.txt');
  }
  push('--server', params.server || '127.0.0.1:50051');
  push('--device-id', params.deviceId);
  push('--private-key', params.privateKey || 'keys/edge.key');
  if (!params.replay) {
    push('--model', params.model || 'models/yolov8.hef');
    push('--camera', params.camera || '/dev/video0');
    push('--width', params.width);
    push('--height', params.height);
    push('--fps', params.fps);
    push('--jpeg', params.jpeg === false || params.jpeg === '0' ? '0' : '1');
    push('--confidence', params.confidence);
    push('--nms', params.nms);
    push('--keypoint-count', params.keypoints);
  }
  push('--batch-frames', params.batchFrames);
  push('--batch-window-ms', params.batchWindowMs);
  push('--target-width', params.targetWidth);
  push('--target-height', params.targetHeight);
  push('--max-batches', params.maxBatches);
  return args;
}

/** @returns {string} A copy-pasteable command line. */
function buildCommand(params) {
  const binary = params.binary || './build/bhoaneyes_edge';
  return [binary, ...buildArgs(params)].map(shellQuote).join(' ');
}

function status() {
  return {
    running: state.running && state.child !== null,
    pid: state.pid,
    command: state.command,
    cwd: state.cwd,
    startedAt: state.startedAt,
    exit: state.exit,
    logFile: logPath(),
  };
}

/** Starts the edge. @returns {object} result with pid + command. */
function start(config, project, params) {
  if (state.running && state.child) {
    return { ok: false, error: 'edge already running', pid: state.pid };
  }
  if (config.allowRun === false) {
    return { ok: false, error: 'running commands is disabled in settings' };
  }
  if (!project) return { ok: false, error: 'unknown project' };

  const binaryPath = path.join(project.root, 'build', 'bhoaneyes_edge');
  if (!fs.existsSync(binaryPath)) {
    return { ok: false, error: `edge binary not found: ${binaryPath}` };
  }

  const command = buildCommand(params);
  const stream = fs.createWriteStream(logPath(), { flags: 'a' });
  stream.write(`\n===== ${new Date().toISOString()} run: ${command} =====\n`);

  const child = spawn('bash', ['-lc', command], {
    cwd: project.root,
    env: process.env,
  });
  child.stdout.pipe(stream, { end: false });
  child.stderr.pipe(stream, { end: false });

  state = {
    running: true,
    pid: child.pid,
    command,
    cwd: project.root,
    startedAt: new Date().toISOString(),
    exit: null,
    child,
  };

  child.on('exit', (code, signal) => {
    stream.write(
      `===== ${new Date().toISOString()} exit code=${code} signal=${signal} =====\n`
    );
    stream.end();
    state.running = false;
    state.pid = null;
    state.child = null;
    state.exit = { code, signal, at: new Date().toISOString() };
  });

  return { ok: true, pid: child.pid, command, cwd: project.root, logFile: logPath() };
}

/** Stops the running edge. */
function stop() {
  if (!state.running || !state.child) {
    return { ok: false, error: 'edge is not running' };
  }
  const child = state.child;
  child.kill('SIGTERM');
  setTimeout(() => {
    if (!child.killed) child.kill('SIGKILL');
  }, 4000);
  return { ok: true };
}

/** Lists /dev/video* capture devices. */
function cameraDevices() {
  try {
    return fs
      .readdirSync('/dev')
      .filter((name) => /^video\d+$/.test(name))
      .sort()
      .map((name) => `/dev/${name}`);
  } catch {
    return [];
  }
}

/** Lists Hailo device nodes (/dev/hailo*). */
function hailoDevices() {
  try {
    return fs
      .readdirSync('/dev')
      .filter((name) => name.startsWith('hailo'))
      .sort()
      .map((name) => `/dev/${name}`);
  } catch {
    return [];
  }
}

/** Detects whether the edge was compiled with Hailo support. */
function hailoBuildSupport(project) {
  const flags = path.join(
    project.root,
    'build',
    'CMakeFiles',
    'bhoaneyes_processing.dir',
    'flags.make'
  );
  try {
    return fs.readFileSync(flags, 'utf8').includes('BHOANEYES_HAVE_HAILO');
  } catch {
    return null;
  }
}

function fileExists(project, relative) {
  return fs.existsSync(path.join(project.root, relative));
}

/** Edge-specific diagnostics for the panel. */
async function info(config, project, params) {
  if (!project) return { error: 'unknown project' };

  const edgeBinary = path.join(project.root, 'build', 'bhoaneyes_edge');
  const keyFile = path.join(
    project.root,
    params && params.privateKey ? params.privateKey : 'keys/edge.key'
  );
  const modelRelative = (params && params.model) || 'models/yolov8.hef';
  const modelPath = path.isAbsolute(modelRelative)
    ? modelRelative
    : path.join(project.root, modelRelative);

  const registryPath = configModule.resolveIn(project, project.registry);
  const parsed = registry.read(registryPath);
  const deviceId = (params && params.deviceId) || '';
  const registered = parsed.entries.some((e) => e.deviceId === deviceId);

  const [hailortCli, v4l2] = await Promise.all([
    diagnostics.run('bash', ['-lc', 'command -v hailortcli']),
    diagnostics.run('bash', ['-lc', 'command -v v4l2-ctl']),
  ]);

  return {
    project: { id: project.id, name: project.name, root: project.root },
    binary: { path: edgeBinary, exists: fs.existsSync(edgeBinary) },
    model: { path: modelPath, exists: fs.existsSync(modelPath) },
    key: { path: keyFile, exists: fs.existsSync(keyFile) },
    registry: {
      path: registryPath,
      exists: parsed.exists,
      devices: parsed.entries.length,
      deviceRegistered: registered,
    },
    camera: { devices: cameraDevices(), v4l2ctl: v4l2.ok && v4l2.stdout.trim() !== '' },
    hailo: {
      devices: hailoDevices(),
      cli: hailortCli.ok && hailortCli.stdout.trim() !== '',
      buildSupport: hailoBuildSupport(project),
    },
    command: buildCommand(Object.assign({}, params, { binary: './build/bhoaneyes_edge' })),
    logFile: logPath(),
  };
}

module.exports = { buildCommand, buildArgs, status, start, stop, info };
