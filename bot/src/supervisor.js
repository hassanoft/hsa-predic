'use strict';

// Superviseur du moteur Python dans le conteneur HSA PREDICT.
const { spawn } = require('node:child_process');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startEngine({
  pythonBin,
  cwd,
  port,
  dev = false,
  env = process.env,
  log = console,
}) {
  let child = null;
  let restartTimer = null;
  let stopping = false;
  let backoff = 1000;

  // Le jeton Telegram ne doit jamais être transmis au moteur Python.
  const childEnv = { ...env };
  delete childEnv.TELEGRAM_BOT_TOKEN;
  childEnv.PYTHONUNBUFFERED = '1';

  const args = dev
    ? ['-m', 'hsa_predict.dev_server', String(port)]
    : [
        '-m',
        'uvicorn',
        'hsa_predict.main:app',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--log-level',
        'info',
      ];

  function scheduleRestart(message, started) {
    if (stopping || restartTimer) return;

    if (Date.now() - started > 30000) {
      backoff = 1000;
    }

    log.error?.(
      `${message} — redémarrage dans ${backoff} ms`
    );

    const delay = backoff;
    backoff = Math.min(backoff * 2, 30000);

    restartTimer = setTimeout(() => {
      restartTimer = null;
      run();
    }, delay);
  }

  function run() {
    if (stopping) return;

    const started = Date.now();
    let processChild;

    try {
      processChild = spawn(pythonBin, args, {
        cwd,
        env: childEnv,
        stdio: ['ignore', 'inherit', 'inherit'],
      });
    } catch (error) {
      child = null;

      scheduleRestart(
        `impossible de lancer Python : ${error.message}`,
        started
      );

      return;
    }

    child = processChild;

    // Confirmation du lancement effectif du processus.
    processChild.once('spawn', () => {
      log.log?.(
        `Python lancé (PID=${processChild.pid}, cwd=${cwd})`
      );
    });

    let failureHandled = false;

    processChild.once('error', (error) => {
      if (failureHandled) return;
      failureHandled = true;

      if (child === processChild) {
        child = null;
      }

      scheduleRestart(
        `erreur de lancement Python : ${error.message}`,
        started
      );
    });

    processChild.once('exit', (code, signal) => {
      if (failureHandled) return;
      failureHandled = true;

      if (child === processChild) {
        child = null;
      }

      if (stopping) return;

      scheduleRestart(
        `moteur Python arrêté (code=${code}, signal=${signal})`,
        started
      );
    });
  }

  run();

  return {
    stop() {
      if (stopping) return;

      stopping = true;

      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }

      if (child) {
        child.kill('SIGTERM');
      }
    },
  };
}

async function waitHealthy(engine, timeoutMs = 60000) {
  const started = Date.now();

  while (true) {
    try {
      await engine.health();
      return;
    } catch {
      if (Date.now() - started >= timeoutMs) {
        throw new Error(
          'le moteur Python ne répond pas (health)'
        );
      }

      await sleep(500);
    }
  }
}

module.exports = { startEngine, waitHealthy };
