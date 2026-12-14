'use strict';

const state = {
  config: null,
  activeProjectId: null,
  logStream: null,
  currentLog: null,
  feed: null,
  edgeLogStream: null,
};

const $ = (id) => document.getElementById(id);

async function api(path, options) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!response.ok) {
    throw new Error((data && data.error) || `HTTP ${response.status}`);
  }
  return data;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function humanBytes(bytes) {
  if (bytes == null) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function humanDuration(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

let toastTimer = null;
function toast(message, isError) {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast' + (isError ? ' bad' : '');
  el.style.borderLeftColor = isError ? '#ef5f66' : '#4da3ff';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

function projectQuery(extra) {
  const params = new URLSearchParams(extra || {});
  if (state.activeProjectId) params.set('projectId', state.activeProjectId);
  return params.toString();
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
function switchView(name) {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('active', tab.dataset.view === name);
  }
  for (const view of document.querySelectorAll('.view')) {
    view.classList.toggle('active', view.id === `view-${name}`);
  }
  if (name === 'logs') loadLogs();
  if (name === 'services') loadServices();
  if (name === 'settings') loadSettings();
  if (name === 'diagnostics') loadDiagnostics();
  if (name === 'receiver') loadReceiver();
  if (name === 'edge') loadEdge();
}

function metric(label, value, sub) {
  return `<div class="metric">
    <div class="label">${escapeHtml(label)}</div>
    <div class="value">${value}</div>
    ${sub ? `<div class="sub">${escapeHtml(sub)}</div>` : ''}
  </div>`;
}

async function loadDashboard() {
  try {
    const data = await api(`/api/diagnostics?${projectQuery()}`);
    const load = data.system.loadavg.map((v) => v.toFixed(2)).join(' / ');
    $('system-cards').innerHTML = [
      metric('Host', escapeHtml(data.system.hostname), data.system.platform),
      metric('Uptime', humanDuration(data.system.uptimeSeconds), `load ${load}`),
      metric(
        'Memory',
        humanBytes(data.system.memory.used),
        `of ${humanBytes(data.system.memory.total)}`
      ),
      metric('CPU', `${data.system.cpuCount} cores`, data.system.cpuModel),
      metric('Node', escapeHtml(data.system.nodeVersion), 'runtime'),
      metric(
        'Project',
        escapeHtml(data.project ? data.project.name : 'n/a'),
        data.project ? data.project.root : ''
      ),
    ].join('');

    const rows = data.artifacts.items
      .map(
        (item) =>
          `<tr><td>${escapeHtml(item.relative)}</td><td class="${
            item.exists ? 'ok' : 'muted'
          }">${item.exists ? 'present' : 'missing'}</td></tr>`
      )
      .join('');
    $('artifact-table').innerHTML = `<table><tr><th>Artifact</th><th>Status</th></tr>${rows}</table>`;

    const fw = data.firewall;
    if (!fw.available) {
      $('firewall-summary').innerHTML = `<span class="warn">firewall-cmd unavailable</span>`;
    } else if (!fw.running) {
      $('firewall-summary').innerHTML = `<span class="muted">firewall not running</span>`;
    } else {
      $('firewall-summary').innerHTML =
        `<div>${escapeHtml((fw.activeZones || '').replace(/\n/g, ', ') || 'no active zones')}</div>` +
        `<div class="muted">open ports: ${escapeHtml((fw.openPorts || []).join(', ') || 'none')}</div>`;
    }

    $('host-label').textContent = `${data.system.hostname} · ${data.system.platform}`;
  } catch (error) {
    toast(`Dashboard load failed: ${error.message}`, true);
  }
}

async function loadDiagnostics() {
  try {
    const [listeners, tools, diagnostics] = await Promise.all([
      api('/api/listeners'),
      api('/api/tools'),
      api(`/api/diagnostics?${projectQuery()}`),
    ]);

    $('listeners-source').textContent = `source: ${listeners.source}`;
    const listenerRows = listeners.sockets
      .map(
        (socket) =>
          `<tr><td>${socket.port}</td><td>${escapeHtml(socket.address)}</td><td>${escapeHtml(
            socket.process || '—'
          )}</td></tr>`
      )
      .join('');
    $('listeners-table').innerHTML = `<table><tr><th>Port</th><th>Address</th><th>Process</th></tr>${
      listenerRows || '<tr><td colspan="3" class="muted">none</td></tr>'
    }</table>`;

    const toolRows = tools.tools
      .map(
        (tool) =>
          `<tr><td>${escapeHtml(tool.name)}</td><td class="${
            tool.available ? 'ok' : 'bad'
          }">${tool.available ? 'ok' : 'missing'}</td><td class="muted">${escapeHtml(
            tool.path || ''
          )}</td></tr>`
      )
      .join('');
    $('tools-table').innerHTML = `<table><tr><th>Tool</th><th></th><th>Path</th></tr>${toolRows}</table>`;

    const netRows = diagnostics.network
      .map(
        (address) =>
          `<tr><td>${escapeHtml(address.interface)}</td><td>${escapeHtml(address.address)}</td><td class="muted">${escapeHtml(
            address.family
          )}</td></tr>`
      )
      .join('');
    $('network-table').innerHTML = `<table><tr><th>Interface</th><th>Address</th><th>Family</th></tr>${netRows}</table>`;
  } catch (error) {
    toast(`Diagnostics failed: ${error.message}`, true);
  }
}

async function loadServices() {
  try {
    const data = await api('/api/services');
    $('svc-hint').textContent = state.config && !state.config.allowRun
      ? 'running disabled in settings'
      : '';
    $('services-list').innerHTML = data.services
      .map((service) => {
        const status = service.running
          ? `<span class="pill ok">running · pid ${service.pid}</span>`
          : `<span class="pill">stopped</span>`;
        return `<div class="svc-row">
          <div class="info">
            <div class="name">${escapeHtml(service.name)} ${status}</div>
            <div class="cmd">${escapeHtml(service.command)}</div>
            <div class="cmd">log: ${escapeHtml(service.loggingTo)}</div>
          </div>
          <div class="row">
            <button class="btn small" data-action="view" data-path="${escapeHtml(
              service.loggingTo
            )}">View log</button>
            ${
              service.running
                ? `<button class="btn small danger" data-action="stop" data-id="${escapeHtml(
                    service.id
                  )}">Stop</button>`
                : `<button class="btn small primary" data-action="start" data-id="${escapeHtml(
                    service.id
                  )}">Start</button>`
            }
          </div>
        </div>`;
      })
      .join('');
  } catch (error) {
    toast(`Services failed: ${error.message}`, true);
  }
}

async function loadLogs() {
  try {
    const data = await api('/api/logs');
    if (!data.files.length) {
      $('logs-list').innerHTML = '<div class="muted">No log files found.</div>';
      return;
    }
    $('logs-list').innerHTML = data.files
      .map(
        (file) =>
          `<div class="item ${state.currentLog === file.path ? 'active' : ''}" data-path="${escapeHtml(
            file.path
          )}">
            <span class="name">${escapeHtml(file.name)}</span>
            <span class="meta">${humanBytes(file.size)}</span>
          </div>`
      )
      .join('');
  } catch (error) {
    toast(`Log list failed: ${error.message}`, true);
  }
}

function stopLogStream() {
  if (state.logStream) {
    state.logStream.close();
    state.logStream = null;
  }
  $('log-live').textContent = 'Live: off';
}

async function openLog(path) {
  state.currentLog = path;
  $('log-title').textContent = path;
  for (const item of document.querySelectorAll('#logs-list .item')) {
    item.classList.toggle('active', item.dataset.path === path);
  }
  await reloadLog();
}

async function reloadLog() {
  if (!state.currentLog) return;
  try {
    const data = await api(
      `/api/logs/tail?path=${encodeURIComponent(state.currentLog)}&lines=400`
    );
    $('log-view').textContent = data.lines.join('\n') || '(empty)';
    $('log-view').scrollTop = $('log-view').scrollHeight;
  } catch (error) {
    toast(`Log read failed: ${error.message}`, true);
  }
}

function toggleLive() {
  if (state.logStream) {
    stopLogStream();
    return;
  }
  if (!state.currentLog) {
    toast('Select a log file first', true);
    return;
  }
  const url = `/api/logs/stream?path=${encodeURIComponent(state.currentLog)}`;
  const stream = new EventSource(url);
  stream.addEventListener('line', (event) => {
    const line = JSON.parse(event.data);
    const view = $('log-view');
    view.textContent += (view.textContent ? '\n' : '') + line;
    view.scrollTop = view.scrollHeight;
  });
  stream.onerror = () => stopLogStream();
  state.logStream = stream;
  $('log-live').textContent = 'Live: on';
}

async function loadSettings() {
  try {
    const [registry, config] = await Promise.all([
      api(`/api/registry?${projectQuery()}`),
      api('/api/config'),
    ]);
    state.config = config;
    $('registry-path').textContent = registry.path || '(no registry path)';

    if (registry.problems && registry.problems.length) {
      toast(`Registry has ${registry.problems.length} malformed line(s)`, true);
    }

    $('registry-list').innerHTML = registry.entries.length
      ? `<table><tr><th>Device ID</th><th>Public key</th><th></th></tr>${registry.entries
          .map(
            (entry) =>
              `<tr>
                <td>${escapeHtml(entry.deviceId)}</td>
                <td class="muted">${escapeHtml(entry.publicKey.slice(0, 24))}…</td>
                <td><button class="btn small danger" data-remove="${escapeHtml(
                  entry.deviceId
                )}">Remove</button></td>
              </tr>`
          )
          .join('')}</table>`
      : '<div class="muted">Registry is empty.</div>';

    $('cfg-port').value = config.port;
    $('cfg-host').value = config.host;
    $('cfg-allowrun').checked = config.allowRun !== false;
    $('cfg-recv-host').value = config.receiver.host;
    $('cfg-recv-port').value = config.receiver.port;
    $('cfg-recv-enabled').checked = config.receiver.enabled === true;
  } catch (error) {
    toast(`Settings failed: ${error.message}`, true);
  }
}

// ---------------------------------------------------------------------------
// Receiver
// ---------------------------------------------------------------------------
const RECV_EDGES = [
  [0, 1], [0, 2], [1, 3], [2, 4], [5, 6], [5, 7], [7, 9],
  [6, 8], [8, 10], [5, 11], [6, 12], [11, 12], [11, 13],
  [13, 15], [12, 14], [14, 16],
];

function renderReceiverStats(stats) {
  const pill = $('recv-pill');
  pill.textContent = stats.running ? 'running' : 'stopped';
  pill.className = 'pill' + (stats.running ? ' ok' : '');

  const button = $('recv-toggle');
  button.textContent = stats.running ? 'Stop' : 'Start';
  button.className = 'btn ' + (stats.running ? 'danger' : 'primary');

  $('recv-stats').innerHTML = [
    metric('Handshakes', stats.handshakes, `${stats.handshakeFailures} failed`),
    metric('Batches', stats.batchesAccepted, `${stats.batchesRejected} rejected`),
    metric('Frames', stats.framesReceived, `${stats.bufferedFrames} buffered`),
    metric('Sessions', stats.sessions, `${stats.clients} viewers`),
    metric('Last device', escapeHtml((stats.lastDevice || '—').slice(0, 16))),
    metric('Last batch', stats.lastBatchSeq == null ? '—' : stats.lastBatchSeq),
    metric('Trusted devices', stats.deviceCount),
    metric('Listen', `${stats.host || '—'}:${stats.port || '—'}`),
  ].join('');
}

function drawSkeleton(canvasId, infoId, event) {
  const canvas = $(canvasId);
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(rect.width, 10);
  const height = Math.max(rect.height, 10);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0b0d13';
  ctx.fillRect(0, 0, width, height);

  const transform = event.transform || {};
  const targetW = transform.target_width || 1920;
  const targetH = transform.target_height || 1080;
  const scale = Math.min(width / targetW, height / targetH);
  const drawW = targetW * scale;
  const drawH = targetH * scale;
  const ox = (width - drawW) / 2;
  const oy = (height - drawH) / 2;

  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1;
  ctx.strokeRect(ox, oy, drawW, drawH);

  const frame = event.frame || {};
  const points = {};
  for (const keypoint of frame.keypoints || []) {
    const joint = Number(keypoint.joint_id);
    if (joint > 16 || Number(keypoint.confidence) < 0.3) continue;
    points[joint] = {
      x: ox + Number(keypoint.x) * targetW * scale,
      y: oy + Number(keypoint.y) * targetH * scale,
    };
  }

  ctx.strokeStyle = '#00b4ff';
  ctx.lineWidth = 2;
  for (const [a, b] of RECV_EDGES) {
    if (!points[a] || !points[b]) continue;
    ctx.beginPath();
    ctx.moveTo(points[a].x, points[a].y);
    ctx.lineTo(points[b].x, points[b].y);
    ctx.stroke();
  }
  ctx.fillStyle = '#3ecf8e';
  for (const point of Object.values(points)) {
    ctx.beginPath();
    ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  if ((frame.keypoints || []).length === 0) {
    ctx.fillStyle = '#f2b34b';
    ctx.font = '14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('no person detected', width / 2, height / 2);
    ctx.textAlign = 'left';
  }

  const joints = Object.keys(points).length;
  const info = $(infoId);
  if (info) {
    info.textContent = `device ${(event.deviceId || '').slice(
      0,
      8
    )} · batch ${event.batchSeq} · frame ${frame.frame_seq} · joints ${joints}/17 · bbox ${Number(
      frame.bbox_confidence || 0
    ).toFixed(2)}`;
  }
}

// ---------------------------------------------------------------------------
// Frame player: paces the live view to the frames' capture timestamps.
// ---------------------------------------------------------------------------
const player = {
  queue: [],
  max: 9000,
  anchorTs: null,
  anchorWall: 0,
  realtime: true,
  speed: 1,
};

function playerEnqueue(event) {
  player.queue.push(event);
  if (player.queue.length > player.max) {
    player.queue.splice(0, player.queue.length - player.max);
  }
  if (player.anchorTs === null) {
    player.anchorTs = event.frame.capture_ts_ns;
    player.anchorWall = performance.now();
  }
}

/** The canvas + info span for the currently visible view, or null. */
function activeTarget() {
  if ($('view-receiver').classList.contains('active')) {
    return ['recv-canvas', 'recv-frame-info'];
  }
  if ($('view-edge').classList.contains('active')) {
    return ['edge-canvas', 'edge-frame-info'];
  }
  return null;
}

function playerTick() {
  const target = activeTarget();
  let drawn = 0;
  while (player.queue.length) {
    const next = player.queue[0];
    if (player.realtime) {
      const deltaMs =
        Number(BigInt(next.frame.capture_ts_ns) - BigInt(player.anchorTs)) / 1e6;
      const elapsed = (performance.now() - player.anchorWall) * player.speed;
      if (elapsed < deltaMs) break;
    }
    player.queue.shift();
    if (target) drawSkeleton(target[0], target[1], next);
    drawn += 1;
  }
  // Re-anchor when the buffer drains so a later burst starts fresh.
  if (player.queue.length === 0 && player.anchorTs !== null) {
    player.anchorTs = null;
  }
  requestAnimationFrame(playerTick);
}

function applyPlayback(value) {
  if (value === 'max') {
    player.realtime = false;
    player.speed = 1;
  } else {
    const [mode, speed] = value.split(':');
    player.realtime = mode === 'realtime';
    player.speed = Number(speed) || 1;
  }
}

let recvFrameCount = 0;
function ensureFeed() {
  if (state.feed) return;
  const stream = new EventSource('/api/receiver/stream');
  stream.addEventListener('stats', (event) =>
    renderReceiverStats(JSON.parse(event.data))
  );
  stream.addEventListener('frame', (event) => {
    recvFrameCount += 1;
    playerEnqueue(JSON.parse(event.data));
  });
  stream.addEventListener('log', (event) => {
    const entry = JSON.parse(event.data);
    const view = $('recv-log');
    const prefix = entry.level === 'error' ? '!' : '·';
    view.textContent += `${entry.at.slice(11, 19)} ${prefix} ${entry.message}\n`;
    view.scrollTop = view.scrollHeight;
  });
  stream.onerror = () => {
    stream.close();
    state.feed = null;
  };
  state.feed = stream;
}

async function loadReceiver() {
  try {
    const [status, config, trusted] = await Promise.all([
      api('/api/receiver/status'),
      api('/api/config'),
      api('/api/receiver/trusted'),
    ]);
    renderReceiverStats(status);
    if (!status.running) {
      $('recv-host').value = config.receiver.host;
      $('recv-port').value = config.receiver.port;
      $('recv-sign').checked = config.receiver.requireSignature !== false;
    }
    $('recv-trusted').textContent = trusted.devices.length
      ? `trusted: ${trusted.devices.map((d) => d.deviceId.slice(0, 8)).join(', ')}`
      : 'no trusted devices';
    ensureFeed();
  } catch (error) {
    toast(`Receiver load failed: ${error.message}`, true);
  }
}

async function toggleReceiver() {
  const running = $('recv-pill').textContent === 'running';
  try {
    if (running) {
      const result = await api('/api/receiver/stop', { method: 'POST' });
      if (!result.ok) throw new Error(result.error || 'stop failed');
      toast('Receiver stopped');
    } else {
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify({
          receiver: {
            host: $('recv-host').value.trim(),
            port: Number($('recv-port').value),
            requireSignature: $('recv-sign').checked,
          },
        }),
      });
      const result = await api('/api/receiver/start', { method: 'POST' });
      if (!result.ok) throw new Error(result.error || 'start failed');
      toast(`Receiver listening on ${result.host}:${result.port}`);
    }
    await loadReceiver();
  } catch (error) {
    toast(`Receiver: ${error.message}`, true);
  }
}

// ---------------------------------------------------------------------------
// Edge control panel
// ---------------------------------------------------------------------------
function edgeParams() {
  const value = (id) => ($(id) ? $(id).value.trim() : '');
  return {
    projectId: state.activeProjectId,
    mode: value('edge-mode'),
    server: value('edge-server'),
    deviceId: value('edge-device'),
    privateKey: value('edge-key'),
    model: value('edge-model'),
    camera: value('edge-camera'),
    width: Number(value('edge-width')),
    height: Number(value('edge-height')),
    fps: Number(value('edge-fps')),
    jpeg: value('edge-jpeg') === '1',
    confidence: Number(value('edge-confidence')),
    nms: Number(value('edge-nms')),
    keypoints: Number(value('edge-kpcount')),
    batchFrames: Number(value('edge-batchframes')),
    batchWindowMs: Number(value('edge-window')),
    targetWidth: Number(value('edge-tw')),
    targetHeight: Number(value('edge-th')),
    maxBatches: Number(value('edge-maxbatches')),
    replay: value('edge-mode') === 'replay',
    keypointsFile: value('edge-keypoints'),
  };
}

let edgeCommandTimer = null;
async function edgeRenderCommand() {
  try {
    const data = await api('/api/edge/command', {
      method: 'POST',
      body: JSON.stringify(edgeParams()),
    });
    $('edge-command').textContent = data.command;
  } catch {
    /* ignore preview errors */
  }
}

function scheduleEdgeCommand() {
  clearTimeout(edgeCommandTimer);
  edgeCommandTimer = setTimeout(edgeRenderCommand, 250);
}

function diagnosticRow(label, ok, detail) {
  const cls = ok === null ? 'muted' : ok ? 'ok' : 'bad';
  const text = ok === null ? 'unknown' : ok ? 'ok' : 'missing';
  return `<tr><td>${escapeHtml(label)}</td><td class="${cls}">${text}</td><td class="muted">${escapeHtml(
    detail || ''
  )}</td></tr>`;
}

function renderEdgeDiagnostics(info) {
  const params = edgeParams();
  const rows = [
    diagnosticRow('edge binary', info.binary.exists, info.binary.path),
    diagnosticRow('HEF model', info.model.exists, info.model.path),
    diagnosticRow('private key', info.key.exists, info.key.path),
    diagnosticRow(
      'registry',
      info.registry.exists,
      `${info.registry.path} · ${info.registry.devices} device(s)`
    ),
    diagnosticRow(
      'device registered',
      info.registry.deviceRegistered,
      params.deviceId || '(enter device id)'
    ),
    diagnosticRow(
      'camera devices',
      info.camera.devices.length > 0,
      info.camera.devices.join(', ') || 'none'
    ),
    diagnosticRow('v4l2-ctl', info.camera.v4l2ctl, ''),
    diagnosticRow(
      'Hailo device',
      info.hailo.devices.length > 0,
      info.hailo.devices.join(', ') || 'none (/dev/hailo*)'
    ),
    diagnosticRow('hailortcli', info.hailo.cli, ''),
    diagnosticRow(
      'Hailo build support',
      info.hailo.buildSupport,
      info.hailo.buildSupport === null
        ? 'build flags not found'
        : 'BHOANEYES_HAVE_HAILO'
    ),
  ];
  $('edge-diagnostics').innerHTML = `<table><tr><th>Check</th><th>Status</th><th>Detail</th></tr>${rows.join(
    ''
  )}</table>`;
}

function connectEdgeLog(logFile) {
  if (!logFile) return;
  if (state.edgeLogStream) state.edgeLogStream.close();
  $('edge-log').textContent = '';
  const stream = new EventSource(`/api/logs/stream?path=${encodeURIComponent(logFile)}`);
  stream.addEventListener('line', (event) => {
    const view = $('edge-log');
    view.textContent += (view.textContent ? '\n' : '') + JSON.parse(event.data);
    view.scrollTop = view.scrollHeight;
  });
  stream.onerror = () => stream.close();
  state.edgeLogStream = stream;
}

async function loadEdge() {
  try {
    const info = await api(
      `/api/edge/info?${projectQuery({
        deviceId: $('edge-device').value.trim(),
        privateKey: $('edge-key').value.trim(),
        model: $('edge-model').value.trim(),
        server: $('edge-server').value.trim(),
        replay: $('edge-mode').value === 'replay' ? '1' : '0',
        camera: $('edge-camera').value.trim(),
      })}`
    );
    const status = await api('/api/edge/status');
    const pill = $('edge-pill');
    pill.textContent = status.running ? `running · pid ${status.pid}` : 'stopped';
    pill.className = 'pill' + (status.running ? ' ok' : '');
    renderEdgeDiagnostics(info);
    $('edge-command').textContent = status.command || info.command;
    $('edge-log-hint').textContent = info.logFile ? `log: ${info.logFile}` : '';
    ensureFeed();
    connectEdgeLog(info.logFile);
  } catch (error) {
    toast(`Edge load failed: ${error.message}`, true);
  }
}

async function startEdge() {
  try {
    const data = await api('/api/edge/start', {
      method: 'POST',
      body: JSON.stringify(edgeParams()),
    });
    if (!data.ok) throw new Error(data.error);
    toast(
      data.receiverStarted
        ? `Edge started (receiver auto-started) pid ${data.pid}`
        : `Edge started pid ${data.pid}`
    );
    await loadEdge();
  } catch (error) {
    toast(`Edge start failed: ${error.message}`, true);
  }
}

async function stopEdge() {
  try {
    const data = await api('/api/edge/stop', { method: 'POST' });
    if (!data.ok) throw new Error(data.error);
    toast('Edge stopped');
    await loadEdge();
  } catch (error) {
    toast(`Edge stop failed: ${error.message}`, true);
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
async function runPortCheck() {
  const host = $('check-host').value.trim();
  const port = Number($('check-port').value);
  const result = $('check-result');
  result.textContent = 'testing…';
  try {
    const data = await api(`/api/port-check?host=${encodeURIComponent(host)}&port=${port}`);
    result.innerHTML = data.open
      ? `<span class="ok">open</span> · ${data.elapsedMs}ms`
      : `<span class="bad">closed</span> · ${escapeHtml(data.error || '')}`;
  } catch (error) {
    result.textContent = `error: ${error.message}`;
  }
}

async function planFirewall() {
  const port = Number($('fw-port').value);
  const zone = $('fw-zone').value.trim() || 'public';
  try {
    const plan = await api('/api/firewall/plan', {
      method: 'POST',
      body: JSON.stringify({ port, zone }),
    });
    const lines = [plan.runtime, '', 'permanent:', ...plan.permanent, '', plan.verify];
    const el = $('fw-plan');
    el.textContent = lines.join('\n');
    el.classList.remove('hidden');
  } catch (error) {
    toast(`Firewall plan failed: ${error.message}`, true);
  }
}

async function addRegistry() {
  const deviceId = $('reg-device').value.trim();
  const publicKey = $('reg-key').value.trim();
  try {
    await api('/api/registry', {
      method: 'POST',
      body: JSON.stringify({ deviceId, publicKey, projectId: state.activeProjectId }),
    });
    $('reg-message').textContent = 'Added.';
    $('reg-device').value = '';
    $('reg-key').value = '';
    await loadSettings();
  } catch (error) {
    $('reg-message').textContent = `Error: ${error.message}`;
  }
}

async function removeRegistry(deviceId) {
  try {
    await api(
      `/api/registry/${encodeURIComponent(deviceId)}?${projectQuery()}`,
      { method: 'DELETE' }
    );
    await loadSettings();
  } catch (error) {
    toast(`Remove failed: ${error.message}`, true);
  }
}

async function generateKeypair() {
  try {
    const data = await api('/api/keygen', {
      method: 'POST',
      body: JSON.stringify({ projectId: state.activeProjectId }),
    });
    $('reg-device').value = data.deviceId;
    $('reg-key').value = data.publicKey;
    $('reg-message').textContent =
      `Generated (${data.generator}), public key registered in ${data.registryPath}. ` +
      `Private key for the edge: ${data.privateKey}`;
    await loadSettings();
    $('reg-device').value = data.deviceId;
    $('reg-key').value = data.publicKey;
  } catch (error) {
    $('reg-message').textContent = `Error: ${error.message}`;
  }
}

async function discoverConfig() {
  try {
    const config = await api('/api/config/discover', { method: 'POST' });
    state.config = config;
    state.activeProjectId = config.activeProjectId;
    $('project-select').innerHTML = config.projects
      .map(
        (project) =>
          `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}</option>`
      )
      .join('');
    $('project-select').value = config.activeProjectId;
    $('cfg-message').textContent = `Discovered ${config.projects.length} project(s).`;
    await loadSettings();
  } catch (error) {
    $('cfg-message').textContent = `Error: ${error.message}`;
  }
}

async function saveConfig() {
  try {
    const config = await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({
        port: Number($('cfg-port').value),
        host: $('cfg-host').value.trim(),
        allowRun: $('cfg-allowrun').checked,
        receiver: {
          host: $('cfg-recv-host').value.trim(),
          port: Number($('cfg-recv-port').value),
          enabled: $('cfg-recv-enabled').checked,
          requireSignature: (state.config && state.config.receiver
            ? state.config.receiver.requireSignature
            : true),
          protoPath: (state.config && state.config.receiver
            ? state.config.receiver.protoPath
            : 'proto/skeleton_telemetry.proto'),
        },
      }),
    });
    state.config = config;
    $('cfg-message').textContent = 'Saved. Restart the dashboard if the port changed.';
  } catch (error) {
    $('cfg-message').textContent = `Error: ${error.message}`;
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
async function refreshAll() {
  await loadDashboard();
  if ($('view-services').classList.contains('active')) await loadServices();
  if ($('view-logs').classList.contains('active')) await loadLogs();
  if ($('view-diagnostics').classList.contains('active')) await loadDiagnostics();
  if ($('view-receiver').classList.contains('active')) await loadReceiver();
  if ($('view-edge').classList.contains('active')) await loadEdge();
}

document.addEventListener('click', async (event) => {
  const tab = event.target.closest('.tab');
  if (tab) return switchView(tab.dataset.view);

  const startBtn = event.target.closest('[data-action="start"]');
  if (startBtn) {
    const result = await api(`/api/services/${startBtn.dataset.id}/start`, { method: 'POST' });
    if (!result.ok) toast(`Start failed: ${result.error}`, true);
    else toast(`Started pid ${result.pid}`);
    return loadServices();
  }

  const stopBtn = event.target.closest('[data-action="stop"]');
  if (stopBtn) {
    const result = await api(`/api/services/${stopBtn.dataset.id}/stop`, { method: 'POST' });
    if (!result.ok) toast(`Stop failed: ${result.error}`, true);
    return loadServices();
  }

  const viewLog = event.target.closest('[data-action="view"]');
  if (viewLog) {
    switchView('logs');
    return openLog(viewLog.dataset.path);
  }

  const logItem = event.target.closest('#logs-list .item');
  if (logItem) return openLog(logItem.dataset.path);

  const removeBtn = event.target.closest('[data-remove]');
  if (removeBtn) return removeRegistry(removeBtn.dataset.remove);
});

function wire() {
  $('refresh-btn').addEventListener('click', refreshAll);
  $('check-btn').addEventListener('click', runPortCheck);
  $('fw-btn').addEventListener('click', planFirewall);
  $('reg-add').addEventListener('click', addRegistry);
  $('keygen-btn').addEventListener('click', generateKeypair);
  $('cfg-save').addEventListener('click', saveConfig);
  $('cfg-discover').addEventListener('click', discoverConfig);
  $('logs-refresh').addEventListener('click', loadLogs);
  $('log-reload').addEventListener('click', reloadLog);
  $('log-live').addEventListener('click', toggleLive);
  $('recv-toggle').addEventListener('click', toggleReceiver);
  $('recv-clear').addEventListener('click', () => {
    $('recv-log').textContent = '';
  });
  $('edge-start').addEventListener('click', startEdge);
  $('edge-stop').addEventListener('click', stopEdge);
  $('edge-refresh').addEventListener('click', loadEdge);
  $('edge-copy').addEventListener('click', () => {
    navigator.clipboard.writeText($('edge-command').textContent || '');
    toast('Command copied');
  });
  for (const input of document.querySelectorAll('#view-edge input, #view-edge select')) {
    input.addEventListener('input', scheduleEdgeCommand);
    input.addEventListener('change', scheduleEdgeCommand);
  }
  $('project-select').addEventListener('change', (event) => {
    state.activeProjectId = event.target.value;
    stopLogStream();
    state.currentLog = null;
    refreshAll();
    if ($('view-settings').classList.contains('active')) loadSettings();
  });
  $('playback-select').addEventListener('change', (event) => {
    applyPlayback(event.target.value);
  });
}

async function init() {
  wire();
  try {
    const health = await api('/api/health');
    const pill = $('health-pill');
    pill.textContent = health.ok ? 'online' : 'offline';
    pill.className = 'pill' + (health.ok ? ' ok' : ' bad');
  } catch {
    $('health-pill').textContent = 'offline';
    $('health-pill').className = 'pill bad';
  }

  const config = await api('/api/config');
  state.config = config;
  state.activeProjectId = config.activeProjectId;
  $('project-select').innerHTML = config.projects
    .map(
      (project) =>
        `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}</option>`
    )
    .join('');
  $('project-select').value = config.activeProjectId;
  $('playback-select').value = 'realtime:1';
  applyPlayback('realtime:1');
  requestAnimationFrame(playerTick);

  await loadDashboard();
}

init();
