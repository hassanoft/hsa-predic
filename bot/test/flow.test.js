'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startPython, makeEnv } = require('./helpers');
const { Engine, EngineError } = require('../src/engine');
const Q = require('../src/questions');

let py;
test.before(async () => { py = await startPython(); });
test.after(() => py.stop());

test('/start, /help, commande inconnue, groupe ignoré', async () => {
  const e = makeEnv(py.url);
  await e.msg(9001, '/start'); assert.match(e.tg.last.text, /HSA PREDICT/); assert.match(e.tg.last.text, /\/predic/);
  await e.msg(9001, '/help'); assert.match(e.tg.last.text, /GUIDE/);
  await e.msg(9001, '/zzz'); assert.match(e.tg.last.text, /inconnue/);
  const n = e.tg.sent.length;
  await e.msg(9001, '/predic', 'group'); assert.equal(e.tg.sent.length, n);
});

test('/predic : 5 championnats, équipes, l’équipe à domicile est retirée de la liste extérieur', async () => {
  const e = makeEnv(py.url); const uid = 9002;
  await e.msg(uid, '/predic');
  const names = e.tg.buttons().map((b) => b.text);
  for (const l of ['Premier League', 'La Liga', 'Bundesliga', 'Serie A', 'Ligue 1']) assert.ok(names.includes(l), l);
  await e.clickLabel(uid, 'Serie A');
  assert.ok(e.tg.buttons().some((b) => b.text === 'Inter'));
  await e.clickLabel(uid, 'Inter');
  assert.ok(!e.tg.buttons().some((b) => b.text === 'Inter'), 'Inter doit disparaître');
  assert.ok(e.tg.buttons().some((b) => b.text === 'Juventus'));
});

test('saisie des cotes : refus des valeurs invalides, virgule, ignorer', async () => {
  const e = makeEnv(py.url); const uid = 9003;
  await e.msg(uid, '/predic'); await e.clickLabel(uid, 'Ligue 1'); await e.clickLabel(uid, 'Lyon'); await e.clickLabel(uid, 'PSG');
  assert.match(e.tg.last.text, /Victoire domicile/);
  await e.msg(uid, 'abc'); assert.match(e.tg.last.text, /Cote invalide/);
  await e.msg(uid, '1.00'); assert.match(e.tg.last.text, /strictement supérieure/);
  assert.equal(e.bot.peek(uid).answers['odds.1'], undefined);
  await e.msg(uid, '2,10'); assert.equal(e.bot.peek(uid).answers['odds.1'], 2.1);
  await e.clickLabel(uid, 'Ignorer'); assert.equal(e.bot.peek(uid).answers['odds.X'], null);
  assert.match(e.tg.last.text, /Victoire extérieur/);
});

test('parcours complet : récapitulatif → résultat → historique → résultat réel → stats', async () => {
  const e = makeEnv(py.url); const uid = 9004;
  await e.fullFlow(uid);
  assert.match(e.tg.last.text, /RÉCAPITULATIF/);
  assert.match(e.tg.last.text, /Lyon 🆚 PSG/);
  assert.match(e.tg.last.text, /Marchés ignorés/);
  await e.clickLabel(uid, 'Confirmer');
  const all = e.tg.texts();
  assert.match(all, /SCORE LE PLUS PROBABLE/); assert.match(all, /TOP 3 SCORES EXACTS/);
  assert.match(all, /PROBABILITÉS 1X2/); assert.match(all, /DIXON-COLES/); assert.match(all, /MARCHÉS VALUE/);
  assert.match(all, /Bookmaker \(cotes\)/); assert.match(all, /estimations probabilistes/);
  assert.equal(e.bot.peek(uid), null, 'session supprimée après le résultat');
  // historique
  await e.msg(uid, '/history');
  assert.match(e.tg.last.text, /Lyon 🆚 PSG/); assert.match(e.tg.last.text, /en attente/);
  const detail = e.tg.buttons().find((b) => b.callback_data.startsWith('d:'));
  await e.click(uid, detail.callback_data);
  assert.match(e.tg.texts(), /PRÉDICTION #/);
  const rbtn = e.tg.buttons().find((b) => b.callback_data.startsWith('r:'));
  await e.click(uid, rbtn.callback_data);
  await e.msg(uid, 'pas un score'); assert.match(e.tg.last.text, /Score invalide/);
  await e.msg(uid, '2-1'); assert.match(e.tg.last.text, /Confirmer \?/);
  await e.clickLabel(uid, 'Confirmer'); assert.match(e.tg.last.text, /enregistré/);
  await e.msg(uid, '/stats'); assert.match(e.tg.last.text, /Évaluées : 1/); assert.match(e.tg.last.text, /non calculable/);
  await e.msg(uid, '/history'); assert.match(e.tg.last.text, /évaluée \(réel 2-1\)/);
});

test('xG : « Tous les xG » ignore les xG restants de l’équipe sans toucher aux scores', async () => {
  const e = makeEnv(py.url); const uid = 9005;
  await e.msg(uid, '/predic'); await e.clickLabel(uid, 'Ligue 1'); await e.clickLabel(uid, 'Lyon'); await e.clickLabel(uid, 'PSG');
  for (let i = 0; i < 14; i += 1) await e.msg(uid, 'ignorer');
  await e.msg(uid, '2-1'); assert.match(e.tg.last.text, /xG de Lyon/);
  await e.msg(uid, '1.4');
  await e.clickLabel(uid, 'Tous les xG');
  const a = e.bot.peek(uid).answers;
  assert.equal(a['home.m1.xgf'], 1.4); assert.equal(a['home.m1.xga'], null); assert.equal(a['home.m6.xgf'], null);
  assert.equal(a['home.m2.score'], undefined, 'les scores ne sont jamais ignorés');
  assert.match(e.tg.last.text, /Match 2\/6/);
});

test('Retour efface la dernière réponse ; premier point de saisie revient au choix des équipes', async () => {
  const e = makeEnv(py.url); const uid = 9006;
  await e.msg(uid, '/predic'); await e.clickLabel(uid, 'Ligue 1'); await e.clickLabel(uid, 'Lyon'); await e.clickLabel(uid, 'PSG');
  await e.msg(uid, '2'); await e.msg(uid, '3');
  await e.clickLabel(uid, 'Retour');
  assert.equal(e.bot.peek(uid).answers['odds.X'], undefined); assert.equal(e.bot.peek(uid).answers['odds.1'], 2);
  await e.clickLabel(uid, 'Retour'); await e.clickLabel(uid, 'Retour');
  assert.equal(e.bot.peek(uid).step, 'away'); assert.match(e.tg.last.text, /EXTÉRIEUR/);
});

test('modification d’une section : les autres données restent ; annuler restaure tout', async () => {
  const e = makeEnv(py.url); const uid = 9007;
  await e.fullFlow(uid);
  const before = JSON.parse(JSON.stringify(e.bot.peek(uid).answers));
  await e.clickLabel(uid, 'Modifier'); await e.clickLabel(uid, 'Cotes');
  const mid = e.bot.peek(uid).answers;
  assert.equal(mid['odds.1'], undefined); assert.deepEqual(mid['home.m1.score'], before['home.m1.score']);
  await e.clickLabel(uid, 'Annuler la modification');
  assert.deepEqual(e.bot.peek(uid).answers, before); assert.equal(e.bot.peek(uid).step, 'recap');
  // modification réelle d'une seule cote
  await e.clickLabel(uid, 'Modifier'); await e.clickLabel(uid, 'Une cote précise');
  await e.clickLabel(uid, '1 → 2.1');
  await e.msg(uid, '2.5');
  assert.equal(e.bot.peek(uid).step, 'recap');
  const after = e.bot.peek(uid).answers;
  assert.equal(after['odds.1'], 2.5); assert.equal(after['odds.X'], before['odds.X']); assert.deepEqual(after['away.m3.score'], before['away.m3.score']);
  // modification de la section stats domicile : valeurs dynamiques cohérentes
  await e.clickLabel(uid, 'Modifier'); await e.clickLabel(uid, 'Stats Lyon');
  assert.equal(e.bot.peek(uid).answers['home.m1.score'], undefined);
  assert.deepEqual(e.bot.peek(uid).answers['away.m1.score'], before['away.m1.score']);
});

test('boutons obsolètes refusés sans effet', async () => {
  const e = makeEnv(py.url); const uid = 9008;
  await e.msg(uid, '/predic');
  const old = e.tg.buttons().find((b) => b.text === 'Ligue 1').callback_data;
  await e.msg(uid, '/predic');                                  // nouvelle version de session
  const step = e.bot.peek(uid).step;
  await e.click(uid, old);
  assert.equal(e.tg.answers.at(-1).alert, true); assert.match(e.tg.answers.at(-1).text, /plus actif/);
  assert.equal(e.bot.peek(uid).step, step); assert.equal(e.bot.peek(uid).league, undefined);
});

test('double clic sur Confirmer : un seul calcul', async () => {
  let calls = 0;
  const real = new Engine({ baseUrl: py.url });
  const spy = Object.assign(Object.create(real), { predict: async (p) => { calls += 1; return real.predict(p); } });
  const e = makeEnv(py.url, { engine: spy }); const uid = 9009;
  await e.fullFlow(uid);
  const cb = e.tg.buttons().find((b) => b.text.includes('Confirmer')).callback_data;
  await Promise.all([e.click(uid, cb), e.click(uid, cb)]);
  assert.equal(calls, 1);
  assert.equal((await real.history(uid, 1)).total, 1);
});

test('panne du moteur : message clair, données conservées, nouvel essai possible', async () => {
  const real = new Engine({ baseUrl: py.url });
  let fail = true;
  const flaky = Object.assign(Object.create(real), { predict: async (p) => { if (fail) throw new EngineError('x', { code: 'engine_unreachable' }); return real.predict(p); } });
  const e = makeEnv(py.url, { engine: flaky }); const uid = 9010;
  await e.fullFlow(uid);
  await e.clickLabel(uid, 'Confirmer');
  assert.match(e.tg.texts(), /ne répond pas/);
  assert.match(e.tg.last.text, /RÉCAPITULATIF/);                // retour au récap, rien perdu
  assert.ok(Object.keys(e.bot.peek(uid).answers).length > 50);
  fail = false;
  await e.clickLabel(uid, 'Confirmer');
  assert.match(e.tg.texts(), /SCORE LE PLUS PROBABLE/);
});

test('reprise après redémarrage du bot (session en base) puis expiration', async () => {
  const e = makeEnv(py.url); const uid = 9011;
  await e.msg(uid, '/predic'); await e.clickLabel(uid, 'Bundesliga'); await e.clickLabel(uid, 'Bayern'); await e.clickLabel(uid, 'Stuttgart');
  await e.msg(uid, '1.8');
  const rest = e.mkBot();                                       // « redémarrage » : cache vide
  e.bot = rest;
  assert.equal(rest.peek(uid), null);
  await e.msg(uid, '3.5');                                      // continue la saisie sans tout redemander
  assert.equal(rest.peek(uid).answers['odds.1'], 1.8); assert.equal(rest.peek(uid).answers['odds.X'], 3.5);
  assert.match(e.tg.last.text, /Victoire extérieur/);
  e.clock.advance(61 * 60_000);
  await e.msg(uid, '4.0'); assert.match(e.tg.last.text, /Session expirée/);
  assert.equal((await e.engine.sessionGet(uid)), null);
});

test('isolation entre utilisateurs (sessions et historique)', async () => {
  const e = makeEnv(py.url);
  await Promise.all([e.fullFlow(9020, { home: 'Lyon', away: 'PSG' }), e.fullFlow(9021, { home: 'Lille', away: 'Nice' })]);
  assert.equal(e.bot.peek(9020).home, 'Lyon'); assert.equal(e.bot.peek(9021).home, 'Lille');
  await e.clickLabel(9020, 'Confirmer');
  assert.ok(e.bot.peek(9021), 'la session de 9021 n’est pas touchée');
  await e.clickLabel(9021, 'Confirmer');
  const h20 = await e.engine.history(9020, 1); const h21 = await e.engine.history(9021, 1);
  assert.equal(h20.items[0].home_team, 'Lyon'); assert.equal(h21.items[0].home_team, 'Lille');
  await assert.rejects(e.engine.historyItem(9021, h20.items[0].id), (er) => er.status === 404);
});

test('annulation et suppression d’historique', async () => {
  const e = makeEnv(py.url); const uid = 9030;
  await e.msg(uid, '/cancel'); assert.match(e.tg.last.text, /Aucune saisie/);
  await e.msg(uid, '/predic'); await e.clickLabel(uid, 'Annuler');
  assert.equal(e.bot.peek(uid), null); assert.equal(await e.engine.sessionGet(uid), null);
  await e.fullFlow(uid); await e.clickLabel(uid, 'Confirmer');
  await e.msg(uid, '/history');
  await e.clickLabel(uid, 'Supprimer mon historique'); await e.clickLabel(uid, 'Oui, supprimer');
  assert.match(e.tg.last.text, /1 prédiction\(s\) supprimée/);
  assert.equal((await e.engine.history(uid, 1)).total, 0);
});
