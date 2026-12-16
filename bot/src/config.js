'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Lecture minimale d'un fichier .env (KEY=VALUE), sans écraser les variables déjà définies. */
function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
  } catch { /* pas de .env : on utilise l'environnement */ }
}

function loadConfig(env = process.env) {
  return {
    botToken: env.TELEGRAM_BOT_TOKEN || '',
    telegramApiUrl: env.TELEGRAM_API_URL || 'https://api.telegram.org',
    engineUrl: (env.ENGINE_URL || 'http://127.0.0.1:8000').replace(/\/$/, ''),
    enginePort: Number(env.ENGINE_PORT || 8000),
    internalToken: env.INTERNAL_API_TOKEN || '',
    sessionTtlMs: Number(env.SESSION_TTL_MINUTES || 60) * 60_000,
    spawnEngine: env.SPAWN_ENGINE === '1',
    engineDev: env.ENGINE_DEV === '1',
    pythonBin: env.PYTHON_BIN || 'python3',
    pythonDir: env.PYTHON_DIR || path.resolve(__dirname, '..', '..', 'python'),
    teamsFile: env.TEAMS_FILE || path.resolve(__dirname, '..', 'data', 'teams.json'),
  };
}

module.exports = { loadConfig, loadDotEnv };
