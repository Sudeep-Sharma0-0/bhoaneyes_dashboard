#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

# Always reconcile dependencies so newly added packages are installed even when
# node_modules already exists.
echo "==> installing dependencies"
npm install --no-audit --no-fund

exec node server.js
