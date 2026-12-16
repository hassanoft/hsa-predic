#!/bin/sh
set -eu

DATA_DIR="$(dirname "${DB_PATH:-/data/hsa_predict.sqlite3}")"

mkdir -p "$DATA_DIR"

if ! chown -R app:app "$DATA_DIR"; then
    echo "ERREUR : impossible de donner les permissions de $DATA_DIR à app." >&2
    exit 1
fi

exec runuser -u app -- node /app/bot/src/index.js
