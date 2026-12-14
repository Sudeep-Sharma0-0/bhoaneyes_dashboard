'use strict';

/**
 * BhoanEyes testing dashboard.
 *
 * A lightweight Express server exposing diagnostics, device-registry
 * management, log tailing, and service control for the BhoanEyes projects,
 * plus a static HTML/JS front end.
 */

const express = require('express');
const os = require('os');
const path = require('path');

const configModule = require('./src/config');
const routes = require('./src/routes');
const services = require('./src/services');
const receiver = require('./src/receiver');
const edge = require('./src/edge');

const config = configModule.load();
const app = express();

app.use(express.json({ limit: '256kb' }));

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'bhoaneyes-dashboard',
    time: new Date().toISOString(),
    allowRun: config.allowRun,
  });
});

app.use('/api', routes);
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/** Local IPv4 addresses, for the startup banner. */
function localAddresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  for (const addresses0 of Object.values(interfaces)) {
    for (const address of addresses0 || []) {
      if (address.family === 'IPv4' && !address.internal) {
        addresses.push(address.address);
      }
    }
  }
  return addresses;
}

const server = app.listen(config.port, config.host, () => {
  const addresses = localAddresses();
  console.log('[dashboard] listening on %s:%d', config.host, config.port);
  console.log('[dashboard] open http://localhost:%d', config.port);
  for (const address of addresses) {
    console.log('[dashboard] open http://%s:%d', address, config.port);
  }
  console.log(
    '[dashboard] to allow remote access, open the port:\n' +
      `    sudo firewall-cmd --zone=public --add-port=${config.port}/tcp\n` +
      `    sudo firewall-cmd --zone=public --add-port=${config.port}/tcp --permanent\n` +
      '    sudo firewall-cmd --reload'
  );

  if (config.receiver && config.receiver.enabled) {
    receiver
      .start(config)
      .then((result) => {
        console.log(
          result.ok
            ? `[receiver] listening on ${result.host}:${result.port}`
            : `[receiver] failed to start: ${result.error}`
        );
      })
      .catch((error) => console.error('[receiver] failed:', error.message));
  }
});

function shutdown() {
  console.log('\n[dashboard] shutting down');
  services.stopAll();
  edge.stop();
  receiver.stop().finally(() => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
