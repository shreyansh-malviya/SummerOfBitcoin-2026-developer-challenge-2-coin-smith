#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-3000}"

# Start node server
exec node server.js
