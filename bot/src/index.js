'use strict';

const path = require('node:path');
const http = require('node:http');

const { loadConfig, loadDotEnv } = require('./config');
loadDotEnv(path.resolve(__dirname, '..', '.env'));

const { Telegram, TelegramError } = require('./telegram');
const { Engine } = require('./engine');
const { Bot, COMMANDS } = require('./bot');
const { loadTeams } = require('./teams');
const { startEngine, waitHealthy } = require('./supervisor');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startHttpServer(engine, port) {
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'GET' || req.url.split('?')[0] !== '/health') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'not_found' }));
      return;
    }

    try {
      await engine.health();
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({
        ok: true,
        service: 'hsa-predict',
        engine: 'healthy',
      }));
    } catch {
      res.writeHead(503, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({
        ok: false,
        service: 'hsa-predict',
        engine: 'unavailable',
      }));
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

async function main() {
  const cfg = loadConfig();

  if (!cfg.botToken) {
    throw new Error('TELEGRAM_BOT_TOKEN manquant.');
  }

  const port = Number(process.env.PORT || 3000);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT invalide.');
  }

  const engine = new Engine({
    baseUrl: cfg.engineUrl,
    token: cfg.internalToken,
  });

  // Le serveur HTTP démarre avant le moteur :
  // Render peut ainsi vérifier le service pendant son initialisation.
  const server = await startHttpServer(engine, port);

  console.log(`HSA PREDICT HTTP : écoute sur 0.0.0.0:${port}`);

  let supervisor = null;
  let stopped = false;
  let shutdownStarted = false;
  let serverClosing = false;

  const closeServer = (callback) => {
    if (serverClosing) return;
    serverClosing = true;
    server.close(callback);
  };

  const shutdown = () => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    stopped = true;

    console.log('Arrêt de HSA PREDICT...');

    supervisor?.stop();

    closeServer(() => {
      console.log('Serveur HTTP arrêté.');
      process.exit(0);
    });

    // Évite de rester bloqué si une connexion empêche la fermeture.
    const forceExit = setTimeout(() => process.exit(0), 5000);
    forceExit.unref();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  try {
    const teams = loadTeams(cfg.teamsFile);

    if (!teams.verified) {
      console.warn(
        `⚠ Listes d'équipes saison ${teams.season} non marquées « vérifiées » (data/teams.json).`
      );
    }

    if (cfg.spawnEngine) {
      supervisor = startEngine({
        pythonBin: cfg.pythonBin,
        cwd: cfg.pythonDir,
        port: cfg.enginePort,
        dev: cfg.engineDev,
      });
    }

    await waitHealthy(engine);

    if (stopped) return;

    console.log('Moteur Python : OK');

    const tg = new Telegram(cfg.botToken, {
      baseUrl: cfg.telegramApiUrl,
    });

    const bot = new Bot({
      tg,
      engine,
      teams,
      sessionTtlMs: cfg.sessionTtlMs,
    });

    await tg.deleteWebhook().catch(() => {});
    await tg.setMyCommands(COMMANDS).catch((e) => {
      console.warn(e.message);
    });

    if (stopped) return;

    console.log('HSA PREDICT : bot en écoute (long polling).');

    let offset = 0;
    let backoff = 1000;

    while (!stopped) {
      try {
        const updates = await tg.getUpdates(offset, 25);

        backoff = 1000;

        for (const u of updates) {
          if (stopped) break;
          offset = u.update_id + 1;
          bot.handleUpdate(u);
        }
      } catch (e) {
        if (stopped) break;

        const wait =
          e instanceof TelegramError && e.retryAfter
            ? e.retryAfter * 1000
            : backoff;

        console.error(
          `polling : ${e.message} — nouvel essai dans ${wait} ms`
        );

        if (e instanceof TelegramError && e.code === 409) {
          console.error(
            '409 : une autre instance utilise le même jeton (ex. le bot lancé en local).'
          );
        }

        await sleep(wait);
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  } finally {
    if (!shutdownStarted) {
      supervisor?.stop();
      closeServer();
    }
  }
}

main().catch((e) => {
  console.error('Arrêt fatal :', e.message);
  process.exit(1);
});
