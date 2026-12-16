#!/bin/sh
set -e
DATA_DIR="$(dirname "${DB_PATH:-/data/hsa_predict.sqlite3}")"
mkdir -p "$DATA_DIR"
chown -R app:app "$DATA_DIR" 2>/dev/null || true
exec runuser -u app -- node /app/bot/src/index.js
