# HSA PREDICT — un seul conteneur : bot Node.js + moteur Python/FastAPI (écoute sur 127.0.0.1 uniquement).
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY python/requirements.txt python/requirements.txt
RUN python3 -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir -r python/requirements.txt

COPY python ./python
COPY bot ./bot
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN useradd -m app && chmod +x /usr/local/bin/docker-entrypoint.sh

ENV NODE_ENV=production \
    PYTHON_BIN=/opt/venv/bin/python \
    PYTHON_DIR=/app/python \
    SPAWN_ENGINE=1 \
    ENGINE_PORT=8000 \
    DB_PATH=/data/hsa_predict.sqlite3

# Le disque persistant Render est monté sur /data : l'entrypoint en donne la propriété à l'utilisateur « app ».
ENTRYPOINT ["docker-entrypoint.sh"]
