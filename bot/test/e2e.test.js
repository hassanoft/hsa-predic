'use strict';
// Test du VRAI processus : index.js lance le moteur Python (supervisor), attend /health, fait du long polling.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

test('processus complet : moteur lancé, /start reçu par long polling, réponse envoyée', async () => {
  const sent = []; const methods = []; let polls = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      const method = req.url.split('/').pop(); methods.push(method);
      const json = body ? JSON.parse(body) : {};
      let result = true;
      if (method === 'getUpdates') {
        polls += 1;
        if (polls === 1) result = [{ update_id: 7, message: { message_id: 1, from: { id: 42, is_bot: false }, chat: { id: 42, type: 'private' }, text: '/start' } }];
        else { await new Promise((r) => setTimeout(r, 300)); result = []; }
      } else if (method === 'sendMessage') { sent.push(json); result = { message_id: sent.length }; }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, result }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsa-e2e-'));
  const child = spawn('node', ['src/index.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, TELEGRAM_BOT_TOKEN: '1:FAKE', TELEGRAM_API_URL: `http://127.0.0.1:${server.address().port}`,
      SPAWN_ENGINE: '1', ENGINE_DEV: '1', ENGINE_PORT: '18765', ENGINE_URL: 'http://127.0.0.1:18765', DB_PATH: path.join(dir, 'e2e.sqlite3') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const t0 = Date.now();
    while (!sent.length && Date.now() - t0 < 20_000) await new Promise((r) => setTimeout(r, 100));
    assert.ok(sent.length >= 1, 'le bot doit répondre à /start');
    assert.match(sent[0].text, /HSA PREDICT/);
    assert.equal(sent[0].chat_id, 42);
    assert.ok(methods.includes('deleteWebhook') && methods.includes('setMyCommands'));
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => { child.on('exit', r); setTimeout(r, 2000); });
    server.close();
  }
});
