'use strict';
const { spawn } = require('node:child_process');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { Engine } = require('../src/engine');
const { Bot } = require('../src/bot');
const { loadTeams } = require('../src/teams');
const Q = require('../src/questions');

const PY_DIR = path.resolve(__dirname, '..', '..', 'python');
const TEAMS = loadTeams(path.resolve(__dirname, '..', 'data', 'teams.json'));

/** Démarre le VRAI moteur Python (serveur stdlib, mêmes routes que FastAPI) sur un port libre. */
function startPython() {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsa-'));
    const env = { ...process.env, DB_PATH: path.join(dir, 't.sqlite3'), GROQ_API_KEY: '' };
    delete env.INTERNAL_API_TOKEN;
    const child = spawn('python3', ['-m', 'hsa_predict.dev_server', '0'], { cwd: PY_DIR, env });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const m = buf.match(/127\.0\.0\.1:(\d+)/);
      if (m) resolve({ url: `http://127.0.0.1:${m[1]}`, stop: () => child.kill() });
    });
    child.stderr.on('data', (d) => { if (/Error|Traceback/.test(String(d))) reject(new Error(String(d))); });
    child.on('error', reject);
    setTimeout(() => reject(new Error('timeout démarrage Python')), 15000);
  });
}

class FakeTelegram {
  constructor() { this.sent = []; this.answers = []; this.edits = []; this.n = 0; }
  async sendMessage(chatId, text, rows) { this.n += 1; const m = { chatId, text, rows: rows || [], message_id: this.n }; this.sent.push(m); return m; }
  async editMessageReplyMarkup(chatId, id) { this.edits.push({ chatId, id }); }
  async answerCallbackQuery(id, text, alert) { this.answers.push({ id, text, alert }); }
  get last() { return this.sent[this.sent.length - 1]; }
  lastFor(chatId) { return [...this.sent].reverse().find((m) => m.chatId === chatId); }
  buttons(chatId) { const m = chatId === undefined ? this.last : this.lastFor(chatId); return m ? m.rows.flat() : []; }
  texts() { return this.sent.map((m) => m.text).join('\n'); }
}

function makeEnv(url, opts = {}) {
  const tg = new FakeTelegram();
  const engine = opts.engine || new Engine({ baseUrl: url });
  let t = opts.t0 || Date.parse('2026-12-15T10:00:00Z');
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const mkBot = () => new Bot({ tg, engine, teams: TEAMS, sessionTtlMs: 3_600_000, now: clock.now, log: { error() {} } });
  const env = { tg, engine, clock, bot: mkBot(), mkBot, uidSeq: 0 };
  let upd = 0;
  env.msg = (uid, text, chatType = 'private') => env.bot.handleUpdate({ update_id: ++upd, message: { message_id: upd, from: { id: uid, is_bot: false }, chat: { id: uid, type: chatType }, text } });
  env.click = (uid, data, messageId = 1) => env.bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, from: { id: uid }, message: { chat: { id: uid }, message_id: messageId }, data } });
  env.clickLabel = (uid, label) => {
    const b = tg.buttons(uid).find((x) => x.text.includes(label));
    if (!b) throw new Error(`bouton introuvable : ${label} (dispo : ${tg.buttons(uid).map((x) => x.text).join(' | ')})`);
    return env.click(uid, b.callback_data);
  };
  /** Choisit ligue + équipes puis répond à toutes les questions avec des valeurs plausibles. */
  env.fullFlow = async (uid, { league = 'Ligue 1', home = 'Lyon', away = 'PSG', xg = false } = {}) => {
    await env.msg(uid, '/predic');
    await env.clickLabel(uid, league);
    await env.clickLabel(uid, home);
    await env.clickLabel(uid, away);
    const sample = { 'odds.1': '2,10', 'odds.X': '3.4', 'odds.2': '3.6', 'odds.O2.5': '1.9', 'odds.U2.5': '1.95' };
    let guard = 0;
    for (;;) {
      const s = env.bot.peek(uid);
      if (!s || s.step !== 'questions') break;
      if (++guard > 200) throw new Error('boucle de questions');
      const q = Q.nextQuestion(s);
      let v;
      if (q.kind === 'odd') v = sample[q.id] || 'ignorer';
      else if (q.kind === 'score') v = `${guard % 3}-${(guard + 1) % 2}`;
      else if (q.kind === 'xg') v = xg ? '1.1' : 'ignorer';
      else if (q.kind === 'matches') v = '5';
      else if (q.kind === 'goals') v = q.id.endsWith('gf') ? '8' : '5';
      else v = 'Rien à signaler';
      await env.msg(uid, v);
    }
  };
  return env;
}

module.exports = { startPython, FakeTelegram, makeEnv, TEAMS };
