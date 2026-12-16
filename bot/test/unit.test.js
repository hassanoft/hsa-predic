'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../src/validation');
const Q = require('../src/questions');
const UI = require('../src/ui');
const { Telegram } = require('../src/telegram');
const { Engine, EngineError } = require('../src/engine');
const { loadTeams } = require('../src/teams');
const path = require('node:path');

test('cotes : virgule acceptée, > 1.00 strict, formats invalides refusés', () => {
  assert.equal(V.parseOdd('1,85').value, 1.85);
  assert.equal(V.parseOdd(' 2 ').value, 2);
  for (const bad of ['abc', '1.00', '0.9', '1', '-2', '', '1.2.3', '5000', 'NaN', '1e3']) assert.equal(V.parseOdd(bad).ok, false, bad);
});

test('scores : séparateurs usuels, bornes', () => {
  for (const t of ['2-1', '2:1', '2 1', '2x1', ' 0 - 0 ']) assert.equal(V.parseScore(t).ok, true, t);
  assert.deepEqual(V.parseScore('3-0').value, [3, 0]);
  for (const bad of ['21', '2-', 'a-b', '2-1-3', '99-0', '-1-0', '']) assert.equal(V.parseScore(bad).ok, false, bad);
  assert.equal(V.parseScore('20-0', 20).ok, true);
});

test('xG, entiers et texte', () => {
  assert.equal(V.parseXg('1,35').value, 1.35);
  assert.equal(V.parseXg('9').ok, false);
  assert.equal(V.parseXg('x').ok, false);
  assert.equal(V.parseInteger('5', 0, 5).ok, true);
  assert.equal(V.parseInteger('6', 0, 5).ok, false);
  assert.equal(V.parseInteger('1.5', 0, 5).ok, false);
  assert.equal(V.parseText('  Gros   match \n ').value, 'Gros match');
  assert.equal(V.parseText('x'.repeat(501)).ok, false);
  assert.equal(V.parseText('   ').ok, false);
  assert.equal(V.isSkipWord('Ignorer'), true);
});

test('questions : 14 cotes + 2 x 24 stats + 4 contexte ; gf/ga seulement si matchs > 0', () => {
  const s = { home: 'A', away: 'B', answers: {} };
  assert.equal(Q.buildQuestions(s).length, 14 + 2 * (18 + 2) + 4);
  s.answers['home.h5.n'] = 5; s.answers['away.a5.n'] = 3;
  const ids = Q.buildQuestions(s).map((q) => q.id);
  assert.ok(ids.includes('home.h5.gf') && ids.includes('away.a5.ga'));
  assert.ok(!ids.includes('home.a5.gf'));
  assert.equal(Q.buildQuestions(s).find((q) => q.id === 'home.h5.gf').max, 60);
});

test('payload : null pour xG/cotes ignorés et stats indisponibles, pas de zéro inventé', () => {
  const answers = {};
  for (const side of ['home', 'away']) {
    for (let i = 1; i <= 6; i += 1) { answers[`${side}.m${i}.score`] = [2, 1]; answers[`${side}.m${i}.xgf`] = null; answers[`${side}.m${i}.xga`] = i === 1 ? 0.8 : null; }
    answers[`${side}.h5.n`] = 5; answers[`${side}.h5.gf`] = 8; answers[`${side}.h5.ga`] = 4; answers[`${side}.a5.n`] = 0;
  }
  Object.assign(answers, { 'odds.1': 2.1, 'odds.X': null, 'ctx.injuries': 'Un absent' });
  const p = Q.assemblePayload({ league: 'ligue_1', home: 'Lyon', away: 'PSG', answers }, 42);
  assert.equal(p.telegram_id, 42);
  assert.equal(p.odds['1'], 2.1); assert.equal(p.odds.X, null); assert.equal(p.odds['O2.5'], null);
  assert.equal(p.home_stats.last6.length, 6);
  assert.equal(p.home_stats.last6[0].xg_for, null); assert.equal(p.home_stats.last6[0].xg_against, 0.8);
  assert.deepEqual(p.home_stats.home5, { gf: 8, ga: 4, matches: 5 });
  assert.equal(p.home_stats.away5, null);
  assert.equal(p.context.injuries, 'Un absent'); assert.equal(p.context.weather, null);
});

test('ui : découpage des longs messages sous 4096 caractères', () => {
  const long = Array.from({ length: 400 }, (_, i) => `║ ▸ ligne ${i} ${'x'.repeat(30)}`).join('\n');
  const parts = UI.chunk(long);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4096));
  assert.equal(parts.join('\n'), long);
  assert.equal(UI.pct(null), 'non calculable'); assert.equal(UI.pct(0), '0.0 %'); assert.equal(UI.num(undefined), 'donnée absente');
});

test('teams.json : 5 championnats valides', () => {
  const t = loadTeams(path.resolve(__dirname, '..', 'data', 'teams.json'));
  assert.equal(t.leagues.length, 5);
  assert.equal(t.verified, false);
});

test('telegram : le jeton ne fuit jamais dans les erreurs', async () => {
  const tg = new Telegram('123:SECRETTOKEN', { fetchImpl: async () => { throw Object.assign(new Error('boom 123:SECRETTOKEN'), { name: 'FetchError' }); } });
  await assert.rejects(tg.sendMessage(1, 'x'), (e) => !/SECRETTOKEN/.test(e.message));
  const tg2 = new Telegram('123:SECRETTOKEN', { fetchImpl: async () => ({ json: async () => ({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 3 } }) }) });
  await assert.rejects(tg2.getUpdates(0, 1), (e) => e.retryAfter === 3 && !/SECRETTOKEN/.test(e.message));
});

test('engine : erreurs structurées et jeton interne', async () => {
  let seen;
  const eng = new Engine({ baseUrl: 'http://x', token: 'tok', fetchImpl: async (u, o) => { seen = o.headers; return { ok: false, status: 422, json: async () => ({ ok: false, error: { code: 'insufficient_data', details: ['d'] } }) }; } });
  await assert.rejects(eng.predict({}), (e) => e instanceof EngineError && e.code === 'insufficient_data' && e.details[0] === 'd');
  assert.equal(seen['X-Internal-Token'], 'tok');
  const down = new Engine({ baseUrl: 'http://x', fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(down.stats(1), (e) => e.code === 'engine_unreachable');
  assert.equal(await new Engine({ baseUrl: 'http://x', fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({ ok: false, error: { code: 'not_found' } }) }) }).sessionGet(1), null);
});
