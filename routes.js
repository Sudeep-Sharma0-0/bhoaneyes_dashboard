'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');

const configModule = require('./config');
const registry = require('./registry');
const canonical = require('./canonical');
const diagnostics = require('./diagnostics');
const logs = require('./logs');
const services = require('./services');
const receiver = require('./receiver');
const edge = require('./edge');

const router = express.Router();

/** Resolves a project id (or the active project) to its entry. */
function projectFor(config, projectId) {
  if (projectId) return configModule.projectById(config, projectId);
  return configModule.activeProject(config);
}

/** Absolute registry path for a project. */
function registryPathFor(project) {
  return configModule.resolveIn(project, project.registry);
}

/** Parses keygen stdout into labelled values. */
function parseKeygen(stdout) {
  const fields = {};
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\S+)\s+(\S+)/);
    if (!match) continue;
    fields[match[1]] = match[2];
  }
  return {
    deviceId: fields.device_id || null,
    privateKey: fields.private_key || null,
    publicKey: fields.public_key || null,
  };
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
router.get('/config', (req, res) => {
  res.json(configModule.load());
});

router.put('/config', (req, res) => {
  const merged = configModule.normalize(
    Object.assign(configModule.load(), req.body || {})
  );
  res.json(configModule.save(merged));
});

/** Re-scans the parent directory and rewrites the project list. */
router.post('/config/discover', (req, res) => {
  const current = configModule.load();
  const discovered = configModule.discover(
    current.discoveryOnly,
    current.discoveryIgnore
  );
  const merged = configModule.normalize({
    ...current,
    projects: discovered.length ? discovered : current.projects,
  });
  // Drop services whose project no longer exists.
  merged.services = (merged.services || []).filter((service) =>
    merged.projects.some((project) => project.id === service.projectId)
  );
  const saved = configModule.save(merged);
  res.json({ discovered: saved.projects, ...saved });
});

router.get('/projects', (req, res) => {
  const config = configModule.load();
  res.json({ activeProjectId: config.activeProjectId, projects: config.projects });
});

// ---------------------------------------------------------------------------
// Device registry (settings)
// ---------------------------------------------------------------------------
router.get('/registry', (req, res) => {
  const config = configModule.load();
  const project = projectFor(config, req.query.projectId);
  const target = registryPathFor(project);
  res.json({ projectId: project ? project.id : null, ...registry.read(target) });
});

router.post('/registry', (req, res) => {
  const config = configModule.load();
  const project = projectFor(config, req.body.projectId);
  if (!project) return res.status(400).json({ error: 'unknown project' });
  const target = registryPathFor(project);
  const result = registry.add(target, req.body.deviceId, req.body.publicKey);
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ projectId: project.id, ...registry.read(target) });
});

router.delete('/registry/:deviceId', (req, res) => {
  const config = configModule.load();
  const project = projectFor(config, req.query.projectId);
  if (!project) return res.status(400).json({ error: 'unknown project' });
  const target = registryPathFor(project);
  registry.remove(target, req.params.deviceId);
  res.json({ projectId: project.id, ...registry.read(target) });
});

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------
router.get('/diagnostics', async (req, res) => {
  const config = configModule.load();
  const project = projectFor(config, req.query.projectId);
  res.json(await diagnostics.snapshot(config, project));
});

router.get('/listeners', async (req, res) => {
  res.json(await diagnostics.listeners());
});

router.get('/port-check', async (req, res) => {
  const host = req.query.host || '127.0.0.1';
  const port = Number(req.query.port);
  if (!port) return res.status(400).json({ error: 'port is required' });
  res.json(await diagnostics.portCheck(host, port));
});

router.get('/tools', async (req, res) => {
  res.json({ tools: await diagnostics.tools() });
});

router.get('/firewall', async (req, res) => {
  res.json(await diagnostics.firewall());
});

router.post('/firewall/plan', (req, res) => {
  const port = Number(req.body.port) || 0;
  const zone = req.body.zone || 'public';
  const proto = req.body.proto || 'tcp';
  if (!port) return res.status(400).json({ error: 'port is required' });
  res.json({
    runtime: `sudo firewall-cmd --zone=${zone} --add-port=${port}/${proto}`,
    permanent: [
      `sudo firewall-cmd --zone=${zone} --add-port=${port}/${proto} --permanent`,
      'sudo firewall-cmd --reload',
    ],
    verify: `sudo firewall-cmd --zone=${zone} --list-ports`,
  });
});

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------
router.get('/logs', (req, res) => {
  res.json({ files: logs.list(configModule.load()) });
});

router.get('/logs/tail', (req, res) => {
  const config = configModule.load();
  const target = req.query.path;
  if (!target) return res.status(400).json({ error: 'path is required' });
  if (!logs.isAllowed(config, target)) {
    return res.status(403).json({ error: 'path outside allowed directories' });
  }
  const lines = Math.min(Number(req.query.lines) || 300, 5000);
  res.json(logs.tail(path.resolve(target), lines));
});

router.get('/logs/stream', (req, res) => {
  const config = configModule.load();
  const target = req.query.path;
  if (!target) return res.status(400).end();
  if (!logs.isAllowed(config, target)) return res.status(403).end();
  logs.stream(config, path.resolve(target), res);
});

// ---------------------------------------------------------------------------
// Services (run / stop)
// ---------------------------------------------------------------------------
router.get('/services', (req, res) => {
  res.json({ services: services.status(configModule.load()) });
});

router.post('/services/:id/start', (req, res) => {
  const config = configModule.load();
  res.json(services.start(config, configModule.projectById, req.params.id));
});

router.post('/services/:id/stop', (req, res) => {
  res.json(services.stop(req.params.id));
});

// ---------------------------------------------------------------------------
// Edge control panel
// ---------------------------------------------------------------------------
router.get('/edge/status', (req, res) => {
  res.json(edge.status());
});

router.get('/edge/info', async (req, res) => {
  const config = configModule.load();
  const project = projectFor(config, req.query.projectId);
  const params = {
    deviceId: req.query.deviceId,
    privateKey: req.query.privateKey,
    model: req.query.model,
    server: req.query.server,
    replay: req.query.replay === '1' || req.query.replay === 'true',
    camera: req.query.camera,
    keypointsFile: req.query.keypointsFile,
  };
  res.json(await edge.info(config, project, params));
});

router.post('/edge/command', (req, res) => {
  res.json({ command: edge.buildCommand(req.body || {}) });
});

/** Last "host:port" from a server string. */
function parseHostPort(server) {
  const text = String(server || '').trim();
  const match = text.match(/^(.*?):?(\d+)?$/);
  const host = (match && match[1]) || '';
  const port = match && match[2] ? Number(match[2]) : null;
  return { host, port };
}

const LOCAL_HOSTS = ['', '127.0.0.1', 'localhost', '0.0.0.0', '::1'];

router.post('/edge/start', async (req, res) => {
  const config = configModule.load();
  const project = projectFor(config, req.body.projectId);
  const params = req.body || {};

  // Make the live view work without a manual ordering: if the edge points at a
  // local receiver port and the receiver is down, start it first.
  let receiverStarted = false;
  const { host, port } = parseHostPort(params.server);
  const targetPort = port || config.receiver.port;
  if (
    config.receiver.autoStartWithEdge !== false &&
    !receiver.stats().running &&
    LOCAL_HOSTS.includes(host) &&
    targetPort === config.receiver.port
  ) {
    const started = await receiver.start(config);
    receiverStarted = started.ok === true;
  }

  const result = edge.start(config, project, params);
  res.json({ ...result, receiverStarted });
});

router.post('/edge/stop', (req, res) => {
  res.json(edge.stop());
});

// ---------------------------------------------------------------------------
// Keypoints receiver
// ---------------------------------------------------------------------------
router.get('/receiver/status', (req, res) => {
  res.json(receiver.stats());
});

router.post('/receiver/start', async (req, res) => {
  const config = configModule.load();
  res.json(await receiver.start(config));
});

router.post('/receiver/stop', async (req, res) => {
  res.json(await receiver.stop());
});

router.get('/receiver/frames', (req, res) => {
  res.json({ frames: receiver.frames(req.query.limit) });
});

router.get('/receiver/log', (req, res) => {
  res.json({ logs: receiver.logs() });
});

router.get('/receiver/trusted', (req, res) => {
  const config = configModule.load();
  const { trusted, sources } = receiver.buildTrusted(config);
  res.json({
    sources,
    devices: [...trusted.entries()].map(([deviceId, publicKey]) => ({
      deviceId,
      publicKey,
    })),
  });
});

router.get('/receiver/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (event, data) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  send('stats', receiver.stats());
  for (const log of receiver.logs().slice(-100)) send('log', log);
  for (const frame of receiver.frames(30)) send('frame', frame);
  receiver.addClient(res);
});

// ---------------------------------------------------------------------------
// Key generation
// ---------------------------------------------------------------------------
/** Locates a keygen binary, preferring the project then any other project. */
function findKeygen(config, project) {
  const candidates = [];
  if (project) candidates.push(project);
  for (const other of config.projects || []) {
    if (!project || other.id !== project.id) candidates.push(other);
  }
  for (const candidate of candidates) {
    const binary = path.join(candidate.root, 'build', 'bhoaneyes_keygen');
    if (fs.existsSync(binary)) return { binary, project: candidate };
  }
  return null;
}

router.post('/keygen', async (req, res) => {
  const config = configModule.load();
  const project = projectFor(config, req.body.projectId);
  if (!project) return res.status(400).json({ error: 'unknown project' });

  // The private key is generated and managed on the edge. The dashboard only
  // registers the matching public key so the receiver trusts the device.
  const keygen = findKeygen(config, project);
  let parsed = null;
  let source = 'node';

  if (keygen) {
    const result = await diagnostics.run(keygen.binary, [], {
      cwd: keygen.project.root,
    });
    parsed = parseKeygen(result.stdout);
    source = 'bhoaneyes_keygen';
  }
  if (!parsed || !parsed.deviceId || !parsed.publicKey || !parsed.privateKey) {
    const pair = canonical.generateEd25519KeyPair();
    parsed = {
      deviceId: canonical.uuidV7(),
      privateKey: pair.privateKeyHex,
      publicKey: pair.publicKeyHex,
    };
    source = 'node';
  }

  const registryPath = registryPathFor(project);
  registry.add(registryPath, parsed.deviceId, parsed.publicKey);

  res.json({
    projectId: project.id,
    generator: source,
    deviceId: parsed.deviceId,
    publicKey: parsed.publicKey,
    privateKey: parsed.privateKey,
    registered: true,
    registryPath,
  });
});

module.exports = router;
