'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');

/** @returns {string} The absolute dashboard directory. */
function root() {
  return ROOT;
}

/** @returns {string} The dashboard logs directory, created if needed. */
function logsDir() {
  const dir = path.join(ROOT, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Directory names treated as dashboard projects. */
const DEFAULT_DISCOVERY_ONLY = ['bhoaneyes'];
/** Directory names never treated as dashboard projects. */
const DEFAULT_DISCOVERY_IGNORE = ['edge_streamer'];

/** Default configuration written on first run. */
function defaultConfig() {
  const projects = discoverProjects(
    path.dirname(ROOT),
    DEFAULT_DISCOVERY_ONLY,
    DEFAULT_DISCOVERY_IGNORE
  );
  if (projects.length === 0) {
    projects.push({
      id: 'bhoaneyes',
      name: 'bhoaneyes (edge)',
      root: path.join(os.homedir(), 'university', 'bhoaneyes'),
      registry: 'config/devices.conf',
      logsDir: 'logs',
    });
  }
  const active =
    (projects.find((p) => p.id === 'bhoaneyes') || projects[0]).id;
  return {
    port: 8090,
    host: '0.0.0.0',
    allowRun: true,
    activeProjectId: active,
    discoveryOnly: [...DEFAULT_DISCOVERY_ONLY],
    discoveryIgnore: [...DEFAULT_DISCOVERY_IGNORE],
    receiver: {
      host: '0.0.0.0',
      port: 50051,
      requireSignature: true,
      enabled: true,
      autoStartWithEdge: true,
      protoPath: 'proto/skeleton_telemetry.proto',
    },
    projects,
    services: [],
  };
}

/**
 * Scans a base directory (the dashboard's parent) for sub-projects.
 *
 * A directory is treated as a project when it looks like a bhoaneyes-family
 * source tree: it has a CMakeLists.txt, a build.sh, a matching artifact, or the
 * shared proto.
 *
 * @param {string} baseDir Directory to scan.
 * @param {Array<string>} only Allowlist of directory names (empty = any).
 * @param {Array<string>} ignore Directory names to skip.
 * @returns {Array<object>} Discovered project entries.
 */
function discoverProjects(baseDir, only, ignore) {
  const allow = only && only.length ? new Set(only) : null;
  const skip = new Set(ignore || []);
  const self = path.resolve(ROOT);
  const markers = [
    'CMakeLists.txt',
    'build.sh',
    'proto/skeleton_telemetry.proto',
    'build/bhoaneyes_edge',
    'build/bhoaneyes_backend',
    'build/bhoaneyes_keygen',
  ];
  let entries = [];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (skip.has(entry.name)) continue;
    if (allow && !allow.has(entry.name)) continue;
    const root = path.join(baseDir, entry.name);
    if (path.resolve(root) === self) continue;
    if (!markers.some((marker) => fs.existsSync(path.join(root, marker)))) {
      continue;
    }
    projects.push({
      id: entry.name,
      name: entry.name === 'bhoaneyes' ? 'bhoaneyes (edge)' : entry.name,
      root,
      registry: 'config/devices.conf',
      logsDir: 'logs',
    });
  }

  projects.sort((a, b) => a.id.localeCompare(b.id));
  const index = projects.findIndex((project) => project.id === 'bhoaneyes');
  if (index > 0) projects.unshift(...projects.splice(index, 1));
  return projects;
}

/** Discovers projects under the dashboard's parent directory. */
function discover(only, ignore) {
  return discoverProjects(
    path.dirname(ROOT),
    only || DEFAULT_DISCOVERY_ONLY,
    ignore || DEFAULT_DISCOVERY_IGNORE
  );
}

/** @returns {object} Parsed configuration. */
function load() {
  if (!fs.existsSync(CONFIG_PATH)) {
    const created = defaultConfig();
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(created, null, 2) + '\n');
    return created;
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return normalize(raw);
}

/** @param {object} config Configuration to persist. */
function save(config) {
  const normalized = normalize(config);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(normalized, null, 2) + '\n');
  return normalized;
}

/** Fills in missing fields and clamps values. */
function normalize(config) {
  const out = Object.assign(defaultConfig(), config);
  out.port = Number.isInteger(out.port) && out.port > 0 ? out.port : 8090;
  out.host = typeof out.host === 'string' && out.host ? out.host : '0.0.0.0';
  out.allowRun = out.allowRun !== false;
  out.receiver = Object.assign(defaultConfig().receiver, out.receiver || {});
  out.receiver.port = Number.isInteger(out.receiver.port)
    ? out.receiver.port
    : 50051;
  out.receiver.autoStartWithEdge = out.receiver.autoStartWithEdge !== false;
  if (!Array.isArray(out.discoveryOnly)) out.discoveryOnly = [...DEFAULT_DISCOVERY_ONLY];
  if (!Array.isArray(out.discoveryIgnore)) {
    out.discoveryIgnore = [...DEFAULT_DISCOVERY_IGNORE];
  }
  if (!Array.isArray(out.projects) || out.projects.length === 0) {
    out.projects = defaultConfig().projects;
  }
  if (!Array.isArray(out.services)) out.services = [];
  if (!out.projects.some((p) => p.id === out.activeProjectId)) {
    out.activeProjectId = out.projects[0].id;
  }
  return out;
}

/** @returns {object|undefined} The active project entry. */
function activeProject(config) {
  return config.projects.find((p) => p.id === config.activeProjectId);
}

/** @param {object} config Configuration. @param {string} id Project id. */
function projectById(config, id) {
  return config.projects.find((p) => p.id === id);
}

/** Resolves a project-relative path to an absolute path. */
function resolveIn(project, relative) {
  if (!project) return null;
  if (!relative) return project.root;
  return path.isAbsolute(relative)
    ? relative
    : path.join(project.root, relative);
}

module.exports = {
  root,
  logsDir,
  load,
  save,
  normalize,
  activeProject,
  projectById,
  resolveIn,
  discover,
  discoverProjects,
  CONFIG_PATH,
};
