# BhoanEyes Dashboard

A standalone testing dashboard for the BhoanEyes projects. It is a single
Express process serving a static HTML/JS front end — no build step, no
framework, no database.

```text
Express (server.js) ── JSON API ──► browser (public/index.html + app.js)
                    ── gRPC ─────► keypoints receiver (in-process)
                    ── spawns ───► bhoaneyes_edge
```

## What it does

- **Dashboard** — host/OS/CPU/memory, a TCP reachability checker, firewall
  status, and a checklist of each project's build artifacts.
- **Receiver** — a built-in gRPC backend that authenticates edges, verifies
  batch signatures, and draws the keypoints live in the browser. Point the edge
  at it instead of the real backend.
- **Edge** — a control panel for the edge itself: fill in the run parameters,
  preview/copy the exact command, start and stop it, watch its log, and see the
  edge-specific diagnostics (binary, HEF, key, registry device, camera,
  Hailo runtime and build support) plus the live keypoints feed.
- **Diagnostics** — listening ports (`ss`), tool availability, and network
  interfaces.
- **Services** — start and stop configured long-running commands, with output
  captured to log files.
- **Logs** — list, tail, and live-stream log files (Server-Sent Events).
- **Settings** — manage the device registry (`devices.conf`) by adding a
  device id + public key, remove entries, generate a fresh key pair with
  `bhoaneyes_keygen`, and edit the dashboard's host/port.

## Requirements

- Node.js 18+ and npm.
- The BhoanEyes projects already built (`build/bhoaneyes_*`) if you want to
  start services or generate keys from the dashboard.

## Install

```bash
cd ~/university/bhoaneyes_dashboard
npm install
```

## Run

```bash
./start.sh
```

or:

```bash
node server.js
```

On first run a `config.json` is created. Projects are auto-discovered from the
dashboard's parent directory: any sibling folder in the `discoveryOnly`
allowlist (default `["bhoaneyes"]`) that looks like a project. Use
**Settings → Discover projects** to re-scan after moving folders.

The banner prints the URLs, for example:

```text
[dashboard] listening on 0.0.0.0:8090
[dashboard] open http://localhost:8090
[dashboard] open http://192.168.0.62:8090
```

Open it in a browser. Stop it with `Ctrl+C`.

## Open the port (Fedora / firewalld)

The default port is `8090`. To reach it from other machines (e.g. the Pi):

```bash
sudo firewall-cmd --zone=public --add-port=8090/tcp
sudo firewall-cmd --zone=public --add-port=8090/tcp --permanent
sudo firewall-cmd --reload
sudo firewall-cmd --zone=public --list-ports
```

The **Dashboard → Firewall** panel also prints these exact commands for any
port/zone, and the server prints them on startup.

Verify from another machine:

```bash
curl http://<this-host>:8090/api/health
```

## Configuration

`config.json` (created on first run):

```jsonc
{
  "port": 8090,
  "host": "0.0.0.0",
  "allowRun": true,          // enable the Services start/stop buttons
  "activeProjectId": "bhoaneyes",
  "discoveryOnly": ["bhoaneyes"],     // sibling folders treated as projects
  "discoveryIgnore": ["edge_streamer"],
  "receiver": {
    "host": "0.0.0.0",
    "port": 50051,
    "requireSignature": true,
    "enabled": true,              // receiver runs with the dashboard (always on)
    "autoStartWithEdge": true,    // also start it on edge start (belt and braces)
    "protoPath": "proto/skeleton_telemetry.proto"
  },
  "projects": [
    {
      "id": "bhoaneyes",
      "name": "bhoaneyes (edge)",
      "root": "/home/cloud9/sudip/bhoaneyes",
      "registry": "config/devices.conf",  // project-relative
      "logsDir": "logs"
    }
  ],
  "services": []
}
```

Edit it via the **Settings** page (host/port/allowRun, receiver, Discover
projects) or directly in the file. Project paths always use absolute `root`
values.

## Device registry

The **Settings** page edits the `<project>/config/devices.conf` file in place:

```text
# Managed by bhoaneyes_dashboard.
# Format: <device-uuid> <ed25519-public-key-hex>

01a254a6-9fd3-726d-a28a-c8015027786c 3cf2e1a0fc80daf517e6f001c347ea9014b528e686a54300048d4ba398e6e033
```

- **Add / update** validates the UUID and the 64-hex public key.
- **Generate new keypair** creates an Ed25519 key pair (via `bhoaneyes_keygen`
  when present, otherwise in-process) and registers the **public** key here.
  The **private** key is shown once for you to place on the edge — the
  dashboard never writes it to disk.
- Comment lines are preserved by the parser; the dashboard writes its own
  header.

Only public keys ever go to a receiver/backend registry. The edge generates and
holds its own private key (`keys/edge.key`).

## Keypoints receiver

The **Receiver** tab runs a gRPC backend inside the dashboard process. It:

- performs the same Ed25519 handshake (`SKELETON-CONNECT-V1|...`);
- verifies each batch's `payload_signature` against the byte-exact canonical
  encoding (`src/canonical.js` mirrors `bhoaneyes/src/common/canonical.cpp`);
- streams accepted frames to the browser over SSE and draws them on a canvas.

Point the edge at the receiver's host:port instead of the real backend:

```bash
build/bhoaneyes_edge \
  --server <dashboard-host>:50051 \
  --device-id <registered-uuid> \
  --private-key keys/edge.key \
  --keypoints keypoints.txt
```

Trusted devices are read from **every** configured project's registry, so any
registered edge is accepted. Configure it under **Settings → Receiver**:

- `host`, `port` (default `0.0.0.0:50051`),
- `requireSignature`,
- `enabled` (default `true`): the receiver starts with the dashboard, so there
  is no separate "start the receiver" step — it is part of the web app.

The receiver needs `proto/skeleton_telemetry.proto` (already included). If the
wire contract changes, re-copy it from `../bhoaneyes/proto`.

## Edge control panel

The **Edge** tab drives `bhoaneyes_edge` from the browser:

- **Parameters** — mode (camera + Hailo, or keypoint replay), server address,
  device id, private key, HEF model, camera device, resolution/fps/jpeg,
  confidence, NMS, keypoints, batching, and target canvas.
- **Command preview** — the exact, copy-pasteable command line, updated as you
  type. **Copy command** puts it on the clipboard.
- **Start / Stop** — runs it inside the chosen project (default `allowRun`),
  capturing output to `logs/edge.log`.
- **Diagnostics** — edge binary, HEF model, private key, registry + whether the
  device id is registered, camera devices, `v4l2-ctl`, Hailo device nodes,
  `hailortcli`, and whether the build was compiled with `BHOANEYES_HAVE_HAILO`.
- **Live keypoints** — the same feed as the Receiver tab (start the receiver and
  point the edge's `--server` at it).
- **Edge log** — live tail of `logs/edge.log`.

Replay example that exercises the whole path:

1. **Receiver** tab → Start.
2. **Edge** tab → Mode `keypoint replay`, Server `127.0.0.1:50051`, your
   registered Device ID, Keypoints `keypoints.txt` → **Start edge**.
3. Watch the live skeleton and `logs/edge.log`.

**One-click:** if you skip step 1, the Edge tab's **Start edge** auto-starts the
receiver first when the server is a local address on the receiver port
(`receiver.autoStartWithEdge`, default `true`). So you generally only need to
start the edge.

The live view always requires the receiver to be running, because the edge is
the gRPC client and the receiver is the server that feeds the browser.

## Real-time playback

The live view is paced to each frame's **capture timestamp**, so a replay file
plays back at real time instead of dumping all frames at once. A real camera is
unaffected (its frames already arrive at the capture rate).

Use the **Playback** selector in the header:

- **Real-time 1x** — one frame per recorded interval (default).
- **Real-time 2x / 4x** — sped up.
- **Max speed** — draw as fast as frames arrive.

Frames are buffered in the browser (up to ~9000) and released on the recorded
cadence, so `keypoints_big.txt` (200 s) plays over ~3 min 20 s at 1x.

## Services

Long-running commands can be defined as `services` in `config.json`. Start and
stop them from the **Services** tab. Output is appended to
`logs/<service-id>.log`, which appears under **Logs**. The default config ships
with no services — the Edge tab runs the edge directly.

Set `"allowRun": false` to make the dashboard read-only (no start/stop).

## API reference

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | liveness |
| GET/PUT | `/api/config` | read/update dashboard config |
| POST | `/api/config/discover` | re-scan projects, refresh config |
| GET | `/api/projects` | project list |
| GET | `/api/registry?projectId=` | read registry |
| POST | `/api/registry` | add/update { deviceId, publicKey, projectId } |
| DELETE | `/api/registry/:deviceId?projectId=` | remove entry |
| GET | `/api/diagnostics?projectId=` | full snapshot |
| GET | `/api/listeners` | listening sockets |
| GET | `/api/port-check?host=&port=` | TCP connect test |
| GET | `/api/tools` | tool availability |
| GET | `/api/firewall` | firewall state |
| POST | `/api/firewall/plan` | open-port commands |
| GET | `/api/logs` | list log files |
| GET | `/api/logs/tail?path=&lines=` | tail a file |
| GET | `/api/logs/stream?path=` | live SSE stream |
| GET | `/api/services` | service status |
| POST | `/api/services/:id/start` | start a service |
| POST | `/api/services/:id/stop` | stop a service |
| GET | `/api/receiver/status` | receiver state + counters |
| POST | `/api/receiver/start` | start the gRPC receiver |
| POST | `/api/receiver/stop` | stop the receiver |
| GET | `/api/receiver/frames?limit=` | recent received frames |
| GET | `/api/receiver/log` | receiver event log |
| GET | `/api/receiver/trusted` | trusted devices (union of registries) |
| GET | `/api/receiver/stream` | live SSE (status/frame/log/stats) |
| GET | `/api/edge/status` | edge run state |
| GET | `/api/edge/info` | edge diagnostics + command preview |
| POST | `/api/edge/command` | build a command from params |
| POST | `/api/edge/start` | start the edge |
| POST | `/api/edge/stop` | stop the edge |
| POST | `/api/keygen` | run `bhoaneyes_keygen` (`save` writes files) |

## Security note

The dashboard has **no authentication** and can start processes. It is a local
development tool. Keep `host` at `127.0.0.1` if you do not want it reachable
from the network, and only open the firewall port on trusted networks.

## Layout

```text
server.js            Express app and startup banner
src/config.js        config load/save + project resolution
src/registry.js      devices.conf parse/serialize/validate
src/canonical.js     byte-exact canonical signing encodings (JS)
src/receiver.js      gRPC receiver: handshake, verify, SSE broadcast
src/edge.js          edge control panel: command build, run/stop, diagnostics
src/diagnostics.js   system, network, ports, tools, firewall, artifacts
src/logs.js          list/tail/SSE-stream logs
src/services.js      spawn/stop services, capture to logs
src/routes.js        JSON API
proto/skeleton_telemetry.proto  wire contract (copied from bhoaneyes)
public/index.html    UI
public/styles.css    styling
public/app.js        front-end logic (incl. canvas skeleton)
```
