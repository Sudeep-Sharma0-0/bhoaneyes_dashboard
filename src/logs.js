'use strict';

const fs = require('fs');
const path = require('path');

/** Directories the dashboard may read logs from. */
function allowedBases(config) {
  const bases = [];
  bases.push(require('./config').logsDir());
  for (const project of config.projects || []) {
    if (project.root) bases.push(path.resolve(project.root));
  }
  return bases;
}

/** @returns {boolean} Whether target is inside one of the allowed bases. */
function isAllowed(config, target) {
  const resolved = path.resolve(target);
  return allowedBases(config).some(
    (base) => resolved === base || resolved.startsWith(base + path.sep)
  );
}

/** Lists log-like files across the dashboard and project log directories. */
function list(config) {
  const { logsDir } = require('./config');
  const dirs = new Set([logsDir()]);
  for (const project of config.projects || []) {
    const dir = project.logsDir
      ? path.resolve(project.root, project.logsDir)
      : path.join(path.resolve(project.root), 'logs');
    if (fs.existsSync(dir)) dirs.add(dir);
  }

  const files = [];
  for (const dir of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/\.(log|txt|out)$/i.test(name)) continue;
      const absolute = path.join(dir, name);
      try {
        const stat = fs.statSync(absolute);
        if (!stat.isFile()) continue;
        files.push({
          name,
          path: absolute,
          dir,
          size: stat.size,
          modified: stat.mtime.toISOString(),
        });
      } catch {
        // Ignore unreadable entries.
      }
    }
  }
  files.sort((a, b) => (a.modified < b.modified ? 1 : -1));
  return files;
}

/** Reads the last N lines of a file. */
function tail(absolute, lineCount = 300) {
  if (!fs.existsSync(absolute)) {
    return { path: absolute, lines: [], missing: true };
  }
  const content = fs.readFileSync(absolute, 'utf8');
  const all = content.split('\n');
  if (all.length && all[all.length - 1] === '') all.pop();
  const slice = all.slice(Math.max(0, all.length - lineCount));
  return { path: absolute, lines: slice, missing: false };
}

/**
 * Streams appended lines to an HTTP response using Server-Sent Events.
 * Sends the current tail first, then polls for growth.
 */
function stream(config, absolute, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let position = 0;
  let remainder = '';
  try {
    position = fs.statSync(absolute).size;
  } catch {
    position = 0;
  }

  const send = (event, data) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  send('status', { path: absolute, watching: true });

  const interval = setInterval(() => {
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      return;
    }
    if (stat.size < position) {
      // File was truncated or rotated; restart from the beginning.
      position = 0;
      remainder = '';
    }
    if (stat.size === position) return;

    const length = stat.size - position;
    const buffer = Buffer.alloc(length);
    let handle;
    try {
      handle = fs.openSync(absolute, 'r');
      fs.readSync(handle, buffer, 0, length, position);
    } catch {
      if (handle) fs.closeSync(handle);
      return;
    }
    fs.closeSync(handle);
    position = stat.size;

    const text = remainder + buffer.toString('utf8');
    const parts = text.split('\n');
    remainder = parts.pop();
    for (const line of parts) send('line', line);
  }, 700);

  const stop = () => {
    clearInterval(interval);
    res.end();
  };
  res.on('close', stop);
  res.on('error', stop);
}

module.exports = { list, tail, stream, isAllowed, allowedBases };
