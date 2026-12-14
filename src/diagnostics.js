'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

/** Promisified execFile that never rejects on non-zero exit. */
function run(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: 8000, maxBuffer: 4 * 1024 * 1024, ...options },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error && typeof error.code === 'number' ? error.code : 0,
          stdout: stdout || '',
          stderr: stderr || '',
        });
      }
    );
  });
}

/** @returns {object} Host, OS, uptime, load, and memory information. */
function systemInfo() {
  const load = os.loadavg();
  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    kernel: os.release(),
    uptimeSeconds: Math.round(os.uptime()),
    nodeVersion: process.version,
    cpuCount: os.cpus().length,
    cpuModel: os.cpus()[0] ? os.cpus()[0].model : 'unknown',
    loadavg: load,
    memory: {
      total: os.totalmem(),
      free: os.freemem(),
      used: os.totalmem() - os.freemem(),
    },
  };
}

/** @returns {Array} Non-internal IPv4/IPv6 addresses with interface names. */
function networkInfo() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses || []) {
      if (address.internal) continue;
      result.push({
        interface: name,
        family: address.family,
        address: address.address,
        netmask: address.netmask,
        mac: address.mac,
      });
    }
  }
  return result;
}

/** Parses `ss -ltnp` output into listening sockets. */
async function listeners() {
  const sockets = [];
  const ss = await run('ss', ['-ltnpH']);
  if (ss.ok && ss.stdout.trim()) {
    for (const line of ss.stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const columns = trimmed.split(/\s+/);
      const local = columns[3] || '';
      const processMatch = trimmed.match(/users:\(\((.*?)\)\)/);
      const proc = processMatch ? processMatch[1].split('","')[0] : '';
      const procName = proc.replace(/"/g, '');
      const addrPort = local.split(':');
      const port = addrPort.pop();
      const address = addrPort.join(':') || '*';
      sockets.push({
        address,
        port: Number(port),
        process: procName || null,
      });
    }
    sockets.sort((a, b) => a.port - b.port);
    return { source: 'ss', sockets };
  }

  // Fallback: parse /proc/net/tcp and /proc/net/tcp6.
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n').slice(1);
    for (const line of lines) {
      const columns = line.trim().split(/\s+/);
      if (columns.length < 4) continue;
      if (columns[3] !== '0A') continue; // 0A = LISTEN
      const [hexAddress, hexPort] = columns[1].split(':');
      sockets.push({
        address:
          hexAddress.length === 8
            ? hexAddress
                .match(/../g)
                .reverse()
                .join('')
                .replace(/(..)/g, '$1')
            : '::',
        port: parseInt(hexPort, 16),
        process: null,
      });
    }
  }
  sockets.sort((a, b) => a.port - b.port);
  return { source: 'proc', sockets };
}

/** Tests a TCP connection. @returns {Promise<object>} */
function portCheck(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new net.Socket();
    let settled = false;
    const finish = (open, error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        host,
        port: Number(port),
        open,
        elapsedMs: Date.now() - started,
        error: error || null,
      });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true, null));
    socket.once('timeout', () => finish(false, 'timeout'));
    socket.once('error', (err) => finish(false, err.code || err.message));
    socket.connect(Number(port), host);
  });
}

/** @returns {Promise<Array>} Availability of common tools. */
async function tools() {
  const names = [
    'node',
    'cmake',
    'g++',
    'make',
    'pkg-config',
    'ss',
    'firewall-cmd',
    'sqlite3',
    'gst-inspect-1.0',
    'v4l2-ctl',
    'protoc',
    'git',
  ];
  const checks = await Promise.all(
    names.map(async (name) => {
      const result = await run('bash', ['-lc', `command -v ${name}`]);
      return {
        name,
        available: result.ok && result.stdout.trim() !== '',
        path: result.stdout.trim() || null,
      };
    })
  );
  return checks;
}

/** @returns {Promise<object>} Firewall state and relevant zones. */
async function firewall() {
  const state = await run('firewall-cmd', ['--state']);
  if (!state.ok && state.stderr.includes('not running')) {
    return { available: true, running: false };
  }
  if (!state.ok) {
    return {
      available: false,
      running: false,
      error: state.stderr.trim() || 'firewall-cmd not available',
    };
  }
  const zones = await run('firewall-cmd', ['--get-active-zones']);
  const ports = await run('firewall-cmd', ['--list-ports']);
  return {
    available: true,
    running: state.stdout.trim() === 'running',
    activeZones: zones.stdout.trim() || '',
    openPorts: (ports.stdout.trim() || '').split(/\s+/).filter(Boolean),
  };
}

/** Checks expected build artifacts inside a project. */
function artifacts(project) {
  if (!project) return { root: null, items: [] };
  const candidates = [
    ['build/bhoaneyes_edge', 'file'],
    ['build/bhoaneyes_keygen', 'file'],
    ['models', 'dir'],
    ['proto/skeleton_telemetry.proto', 'file'],
    ['CMakeLists.txt', 'file'],
    ['keys/edge.key', 'file'],
  ];
  const items = candidates.map(([relative, kind]) => {
    const absolute = path.join(project.root, relative);
    let exists = false;
    try {
      const stat = fs.statSync(absolute);
      exists = kind === 'dir' ? stat.isDirectory() : stat.isFile();
    } catch {
      exists = false;
    }
    return { relative, absolute, kind, exists };
  });
  return { root: project.root, items };
}

/** Aggregated diagnostics for the dashboard. */
async function snapshot(config, project) {
  const [toolList, firewallState, listenerInfo] = await Promise.all([
    tools(),
    firewall(),
    listeners(),
  ]);
  return {
    timestamp: new Date().toISOString(),
    system: systemInfo(),
    network: networkInfo(),
    listeners: listenerInfo,
    tools: toolList,
    firewall: firewallState,
    artifacts: artifacts(project),
    project: project
      ? { id: project.id, name: project.name, root: project.root }
      : null,
  };
}

module.exports = {
  run,
  systemInfo,
  networkInfo,
  listeners,
  portCheck,
  tools,
  firewall,
  artifacts,
  snapshot,
};
