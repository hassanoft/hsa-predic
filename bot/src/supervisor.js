'use strict';
// Lance et surveille le moteur Python dans le même conteneur (déploiement Render : un seul service).
const { spawn } = require('node:child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startEngine({ pythonBin, cwd, port, dev = false, env = process.env, log = console }) {
  let child = null; let stopping = false; let backoff = 1000;
  // Le jeton Telegram n'est jamais transmis au moteur Python.
  const childEnv = { ...env }; delete childEnv.TELEGRAM_BOT_TOKEN;
  childEnv.PYTHONUNBUFFERED = '1';
  const args = dev ? ['-m', 'hsa_predict.dev_server', String(port)]
    : ['-m', 'uvicorn', 'hsa_predict.main:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'warning'];

  const run = () => {
    child = spawn(pythonBin, args, { cwd, env: childEnv, stdio: ['ignore', 'inherit', 'inherit'] });
    const started = Date.now();
    child.on('exit', (code, sig) => {
      if (stopping) return;
      if (Date.now() - started > 30_000) backoff = 1000;
      log.error?.(`moteur Python arrêté (code=${code} sig=${sig}) — redémarrage dans ${backoff} ms`);
      setTimeout(run, backoff); backoff = Math.min(backoff * 2, 30_000);
    });
  };
  run();
  return { stop() { stopping = true; if (child) child.kill('SIGTERM'); } };
}

async function waitHealthy(engine, timeoutMs = 60_000) {
  const t0 = Date.now();
  for (;;) {
    try { await engine.health(); return; } catch (e) {
      if (Date.now() - t0 > timeoutMs) throw new Error('le moteur Python ne répond pas (health)');
      await sleep(500);
    }
  }
}

module.exports = { startEngine, waitHealthy };
