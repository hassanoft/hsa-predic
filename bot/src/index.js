'use strict';
const path = require('node:path');
const { loadConfig, loadDotEnv } = require('./config');
loadDotEnv(path.resolve(__dirname, '..', '.env'));
const { Telegram, TelegramError } = require('./telegram');
const { Engine } = require('./engine');
const { Bot, COMMANDS } = require('./bot');
const { loadTeams } = require('./teams');
const { startEngine, waitHealthy } = require('./supervisor');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cfg = loadConfig();
  if (!cfg.botToken) { console.error('TELEGRAM_BOT_TOKEN manquant.'); process.exit(1); }
  const teams = loadTeams(cfg.teamsFile);
  if (!teams.verified) console.warn(`⚠ Listes d'équipes saison ${teams.season} non marquées « vérifiées » (data/teams.json).`);

  let supervisor = null;
  if (cfg.spawnEngine) {
    supervisor = startEngine({ pythonBin: cfg.pythonBin, cwd: cfg.pythonDir, port: cfg.enginePort, dev: cfg.engineDev });
  }
  const engine = new Engine({ baseUrl: cfg.engineUrl, token: cfg.internalToken });
  await waitHealthy(engine);
  console.log('moteur Python : OK');

  const tg = new Telegram(cfg.botToken, { baseUrl: cfg.telegramApiUrl });
  const bot = new Bot({ tg, engine, teams, sessionTtlMs: cfg.sessionTtlMs });
  await tg.deleteWebhook().catch(() => {});
  await tg.setMyCommands(COMMANDS).catch((e) => console.warn(e.message));

  let stopped = false;
  const shutdown = () => { stopped = true; supervisor?.stop(); setTimeout(() => process.exit(0), 500); };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);

  console.log('HSA PREDICT : bot en écoute (long polling).');
  let offset = 0; let backoff = 1000;
  while (!stopped) {
    try {
      const updates = await tg.getUpdates(offset, 25);
      backoff = 1000;
      for (const u of updates) { offset = u.update_id + 1; bot.handleUpdate(u); }   // non attendu : file par utilisateur
    } catch (e) {
      const wait = e instanceof TelegramError && e.retryAfter ? e.retryAfter * 1000 : backoff;
      console.error(`polling : ${e.message} — nouvel essai dans ${wait} ms`);
      if (e instanceof TelegramError && e.code === 409) console.error('409 : une autre instance utilise le même jeton (ex. le bot lancé en local).');
      await sleep(wait); backoff = Math.min(backoff * 2, 30_000);
    }
  }
}

main().catch((e) => { console.error('Arrêt fatal :', e.message); process.exit(1); });
