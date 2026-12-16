'use strict';
// Machine d'états de la conversation Telegram. AUCUN calcul sportif ici : tout part vers le moteur Python.
const Q = require('./questions');
const UI = require('./ui');
const V = require('./validation');
const { EngineError } = require('./engine');
const { TelegramError } = require('./telegram');
const crypto = require('node:crypto');

const COMMANDS = [
  { command: 'predic', description: 'Nouvelle prédiction de score exact' },
  { command: 'history', description: 'Historique (90 jours)' },
  { command: 'stats', description: 'Mes statistiques' },
  { command: 'help', description: "Guide d'utilisation" },
  { command: 'cancel', description: 'Annuler la saisie en cours' },
];

function friendly(e) {
  if (e instanceof EngineError) {
    if (e.code === 'insufficient_data') return `Données insuffisantes : ${e.details.join(' ')}`;
    if (e.code === 'validation_error') return `Certaines données sont invalides : ${e.details.slice(0, 3).join(' ; ')}`;
    if (e.code === 'engine_timeout' || e.code === 'engine_unreachable') return 'Le moteur de calcul ne répond pas pour le moment. Réessaie dans un instant.';
    return `Le moteur a refusé la demande (${e.code}).`;
  }
  return 'Une erreur est survenue. Réessaie, ou relance avec /predic.';
}

const newSid = () => crypto.randomBytes(3).toString('hex');
const grid = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
const short = (t, n = 40) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

class Bot {
  constructor({ tg, engine, teams, sessionTtlMs = 3_600_000, now = Date.now, log = console }) {
    Object.assign(this, { tg, engine, teams, ttl: sessionTtlMs, now, log });
    this.cache = new Map();   // telegram_id -> session (copie mémoire ; la vérité durable est en base)
    this.queues = new Map();  // telegram_id -> file d'attente (un seul traitement à la fois par utilisateur)
  }

  // ---------------------------------------------------------------- entrée
  handleUpdate(update) {
    const uid = update.message?.from?.id ?? update.callback_query?.from?.id;
    if (!uid) return Promise.resolve();
    const prev = this.queues.get(uid) || Promise.resolve();
    const next = prev.then(() => this.dispatch(update)).catch((e) => this.onError(e, update));
    this.queues.set(uid, next);
    next.then(() => { if (this.queues.get(uid) === next) this.queues.delete(uid); });
    return next;
  }

  async dispatch(u) {
    if (u.callback_query) return this.onCallback(u.callback_query);
    const m = u.message;
    if (!m || m.chat?.type !== 'private' || m.from?.is_bot) return undefined;
    const chatId = m.chat.id; const uid = m.from.id;
    const text = (m.text || '').trim();
    if (!text) return this.send(chatId, UI.info('INFO', 'Je comprends le texte et les boutons. Utilise /predic pour commencer.'));
    if (text.startsWith('/')) return this.onCommand(uid, chatId, text.split(/[\s@]/)[0].toLowerCase());
    return this.onText(uid, chatId, text);
  }

  async onCommand(uid, chatId, cmd) {
    switch (cmd) {
      case '/start': return this.send(chatId, UI.welcome());
      case '/help': return this.send(chatId, UI.help());
      case '/predic': return this.startPredict(uid, chatId);
      case '/history': return this.showHistory(uid, chatId, 1);
      case '/stats': return this.send(chatId, UI.stats(await this.engine.stats(uid)));
      case '/cancel': {
        const { s } = await this.load(uid);
        if (!s) return this.send(chatId, UI.info('INFO', 'Aucune saisie en cours.'));
        await this.stripKeyboard(chatId, s); await this.drop(uid);
        return this.send(chatId, UI.info('ANNULÉ', 'Saisie annulée. /predic pour recommencer.'));
      }
      default: return this.send(chatId, UI.info('INFO', 'Commande inconnue. Voir /help.'));
    }
  }

  // ---------------------------------------------------------------- sessions
  async load(uid) {
    let s = this.cache.get(uid);
    if (!s) {
      const r = await this.engine.sessionGet(uid);   // reprise après redémarrage
      if (!r) return { s: null, expired: false };
      s = r.data;
      if (s.step === 'computing') s.step = 'recap';  // un calcul interrompu n'a pas abouti
      this.cache.set(uid, s);
    }
    if (this.now() - Date.parse(s.updated_at) > this.ttl) { await this.drop(uid); return { s: null, expired: true }; }
    return { s, expired: false };
  }

  async save(uid, s) {
    s.updated_at = new Date(this.now()).toISOString();
    this.cache.set(uid, s);
    await this.engine.sessionPut(uid, s);
  }

  async drop(uid) { this.cache.delete(uid); await this.engine.sessionDelete(uid); }
  peek(uid) { return this.cache.get(uid) || null; }
  league(s) { return this.teams.leagues.find((l) => l.id === s.league); }

  // ---------------------------------------------------------------- envoi
  async send(chatId, text, rows) {
    const parts = UI.chunk(text); let last;
    for (let i = 0; i < parts.length; i += 1) last = await this.tg.sendMessage(chatId, parts[i], i === parts.length - 1 ? rows : undefined);
    return last;
  }

  async stripKeyboard(chatId, s) {
    if (s && s.lastMsg) { try { await this.tg.editMessageReplyMarkup(chatId, s.lastMsg, []); } catch { /* message trop ancien : sans importance */ } s.lastMsg = null; }
  }

  /** Envoie un message avec boutons liés à la version de la session (anti boutons obsolètes). */
  async ask(chatId, s, text, rows) {
    await this.stripKeyboard(chatId, s);
    s.v = (s.v || 0) + 1;
    const kb = rows.map((r) => r.map(([label, action]) => ({ text: label, callback_data: `c:${s.sid}-${s.v}:${action}` })));
    const m = await this.send(chatId, text, kb);
    s.lastMsg = m ? m.message_id : null;
  }

  // ---------------------------------------------------------------- /predic
  async startPredict(uid, chatId) {
    const { s: old } = await this.load(uid);
    if (old) await this.stripKeyboard(chatId, old);
    const s = { mode: 'predict', sid: newSid(), step: 'league', v: 0, answers: {}, edit: null };
    await this.askLeague(chatId, s);
    await this.save(uid, s);
  }

  askLeague(chatId, s) {
    const rows = grid(this.teams.leagues.map((l, i) => [l.name, `lg:${i}`]), 2);
    rows.push([['❌ Annuler', 'cancel']]);
    return this.ask(chatId, s, UI.leaguePrompt(this.teams), rows);
  }

  askTeam(chatId, s, role) {
    const lg = this.league(s);
    const items = lg.teams.map((t, i) => [t, `${role === 'home' ? 'th' : 'ta'}:${i}`]).filter(([, a]) => !(role === 'away' && a === `ta:${s.homeIdx}`));
    const rows = grid(items, 2);
    rows.push([['↩ Retour', 'back'], ['❌ Annuler', 'cancel']]);
    return this.ask(chatId, s, UI.teamPrompt(lg, role), rows);
  }

  async showQuestion(chatId, s, note) {
    const q = Q.nextQuestion(s);
    if (!q) { s.edit = null; return this.showRecap(chatId, s); }
    s.step = 'questions';
    const rows = [];
    if (q.quick) rows.push(...grid(q.quick.map(([l, v]) => [l, `val:${v}`]), 3));
    const r2 = [];
    if (q.skippable) r2.push(['⏭ Ignorer', 'skip']);
    if (q.xg) r2.push(['⏭ Tous les xG', 'skipxg']);
    if (r2.length) rows.push(r2);
    rows.push([[s.edit ? '↩ Annuler la modification' : '↩ Retour', 'back'], ['❌ Annuler', 'cancel']]);
    return this.ask(chatId, s, UI.questionPrompt(q, s, Q.SECTION_TITLES, note), rows);
  }

  showRecap(chatId, s) {
    s.step = 'recap';
    return this.ask(chatId, s, UI.recap(s, Q.ODDS_ORDER, Q.ODDS_LABELS, this.league(s)),
      [[['✅ Confirmer', 'confirm']], [['✏️ Modifier', 'edit'], ['❌ Annuler', 'cancel']]]);
  }

  showEditMenu(chatId, s) {
    s.step = 'edit_menu';
    return this.ask(chatId, s, UI.frame('MODIFIER', [['║ ◈ QUELLE SECTION MODIFIER ?']]), [
      [['Cotes', 'sec:odds'], ['Contexte', 'sec:context']],
      [[short(`Stats ${s.home}`, 28), 'sec:home_stats'], [short(`Stats ${s.away}`, 28), 'sec:away_stats']],
      [['Une cote précise', 'oddmenu']],
      [['↩ Récapitulatif', 'recap']],
    ]);
  }

  showOddMenu(chatId, s) {
    s.step = 'odd_menu';
    const items = Q.ODDS_ORDER.map((k) => {
      const v = s.answers[`odds.${k}`];
      return [`${k} → ${v == null ? 'ignorée' : v}`, `odd:${k}`];
    });
    const rows = grid(items, 3); rows.push([['↩ Retour', 'edit']]);
    return this.ask(chatId, s, UI.frame('MODIFIER', [['║ ◈ QUELLE COTE MODIFIER ?']]), rows);
  }

  startEdit(chatId, s, scope) {
    const backup = JSON.parse(JSON.stringify(s.answers));
    if (scope.id) delete s.answers[scope.id];
    else { const p = Q.sectionPrefix(scope.section); for (const k of Object.keys(s.answers)) if (k.startsWith(p)) delete s.answers[k]; }
    s.edit = { ...scope, backup };
    return this.showQuestion(chatId, s);
  }

  // ---------------------------------------------------------------- texte libre
  async onText(uid, chatId, text) {
    const { s, expired } = await this.load(uid);
    if (!s) return this.send(chatId, UI.info('INFO', expired ? 'Session expirée. Relance /predic.' : 'Aucune saisie en cours. Utilise /predic.'));
    if (s.mode === 'result' && s.step === 'score') {
      const r = V.parseScore(text, 20);
      if (!r.ok) return this.send(chatId, UI.errorBox(r.error));
      s.draft = r.value; s.step = 'confirm';
      await this.ask(chatId, s, UI.info('RÉSULTAT RÉEL', `Score final : ${r.value[0]}-${r.value[1]}\nPrédiction #${s.pid} — ${s.label}\nConfirmer ?`),
        [[['✅ Confirmer', 'rok'], ['✏️ Corriger', 'rfix']], [['❌ Annuler', 'cancel']]]);
      return this.save(uid, s);
    }
    if (s.mode === 'predict' && s.step === 'questions') return this.answer(uid, chatId, s, text);
    return this.send(chatId, UI.info('INFO', 'Utilise les boutons du dernier message, ou /cancel pour annuler.'));
  }

  async answer(uid, chatId, s, text) {
    const q = Q.nextQuestion(s);
    if (!q) return undefined;
    const r = Q.parseAnswer(q, text);
    if (!r.ok) { await this.showQuestion(chatId, s, r.error); return this.save(uid, s); }
    s.answers[q.id] = r.value;
    await this.showQuestion(chatId, s);
    return this.save(uid, s);
  }

  // ---------------------------------------------------------------- boutons
  async onCallback(cq) {
    const uid = cq.from.id; const chatId = cq.message?.chat?.id; const data = cq.data || '';
    const ack = (t, alert) => this.tg.answerCallbackQuery(cq.id, t, alert).catch(() => {});
    if (!chatId) return ack();
    if (/^(h|d|r|dl):/.test(data)) { await ack(); return this.onHistoryCallback(uid, chatId, cq, data); }
    const m = data.match(/^c:([0-9a-f]{6}-\d+):(.+)$/);
    if (!m) return ack();
    const { s, expired } = await this.load(uid);
    if (!s) return ack(expired ? 'Session expirée. Relance /predic.' : 'Aucune saisie en cours (déjà terminée ?).', true);
    if (m[1] !== `${s.sid}-${s.v}`) return ack("Ce bouton n'est plus actif.", true);
    await ack();
    const [action, arg] = m[2].split(':');
    if (action === 'cancel') {
      await this.stripKeyboard(chatId, s); await this.drop(uid);
      return this.send(chatId, UI.info('ANNULÉ', 'Saisie annulée. /predic pour recommencer.'));
    }
    if (s.mode === 'result') return this.onResultAction(uid, chatId, s, action);
    await this.onPredictAction(uid, chatId, s, action, arg);
    return this.cache.has(uid) ? this.save(uid, s) : undefined;
  }

  async onPredictAction(uid, chatId, s, action, arg) {
    const lg = this.league(s); const idx = Number(arg);
    switch (action) {
      case 'lg':
        if (s.step !== 'league' || !this.teams.leagues[idx]) return undefined;
        s.league = this.teams.leagues[idx].id; s.step = 'home';
        return this.askTeam(chatId, s, 'home');
      case 'th':
        if (s.step !== 'home' || !lg.teams[idx]) return undefined;
        s.homeIdx = idx; s.home = lg.teams[idx]; s.step = 'away';
        return this.askTeam(chatId, s, 'away');
      case 'ta':
        if (s.step !== 'away' || !lg.teams[idx] || idx === s.homeIdx) return undefined;
        s.away = lg.teams[idx];
        return this.showQuestion(chatId, s);
      case 'skip': {
        const q = s.step === 'questions' && Q.nextQuestion(s);
        if (!q || !q.skippable) return undefined;
        s.answers[q.id] = null;
        return this.showQuestion(chatId, s);
      }
      case 'skipxg': {
        const q = s.step === 'questions' && Q.nextQuestion(s);
        if (!q || !q.xg) return undefined;
        const side = q.id.split('.')[0];
        for (const x of Q.buildQuestions(s)) if (x.xg && x.id.startsWith(`${side}.`) && !(x.id in s.answers)) s.answers[x.id] = null;
        return this.showQuestion(chatId, s);
      }
      case 'val': return s.step === 'questions' ? this.answer(uid, chatId, s, String(arg)) : undefined;
      case 'back': return this.goBack(chatId, s);
      case 'edit': return (s.step === 'recap' || s.step === 'odd_menu') ? this.showEditMenu(chatId, s) : undefined;
      case 'recap': return (s.step === 'edit_menu' || s.step === 'odd_menu') ? this.showRecap(chatId, s) : undefined;
      case 'sec':
        return s.step === 'edit_menu' && Q.SECTION_TITLES[arg] ? this.startEdit(chatId, s, { section: arg }) : undefined;
      case 'oddmenu': return s.step === 'edit_menu' ? this.showOddMenu(chatId, s) : undefined;
      case 'odd':
        return s.step === 'odd_menu' && Q.ODDS_ORDER.includes(arg) ? this.startEdit(chatId, s, { id: `odds.${arg}` }) : undefined;
      case 'confirm': return s.step === 'recap' ? this.confirm(uid, chatId, s) : undefined;
      default: return undefined;
    }
  }

  async goBack(chatId, s) {
    if (s.step === 'league') return undefined;
    if (s.step === 'home') { s.step = 'league'; return this.askLeague(chatId, s); }
    if (s.step === 'away') { s.step = 'home'; return this.askTeam(chatId, s, 'home'); }
    if (s.step !== 'questions') return undefined;
    if (s.edit) { s.answers = s.edit.backup; s.edit = null; return this.showRecap(chatId, s); }   // aucune perte de données
    const list = Q.buildQuestions(s); const cur = Q.nextQuestion(s);
    const at = cur ? list.findIndex((x) => x.id === cur.id) : list.length;
    for (let j = at - 1; j >= 0; j -= 1) {
      if (list[j].id in s.answers) { delete s.answers[list[j].id]; return this.showQuestion(chatId, s); }
    }
    s.step = 'away'; return this.askTeam(chatId, s, 'away');
  }

  async confirm(uid, chatId, s) {
    s.step = 'computing';
    await this.stripKeyboard(chatId, s);
    await this.save(uid, s);                    // protège contre un double clic / un redémarrage en plein calcul
    await this.send(chatId, UI.info('CALCUL', 'Calcul en cours…'));
    let res;
    try {
      res = await this.engine.predict(Q.assemblePayload(s, uid));
    } catch (e) {
      this.log.error?.(`predict échoué : ${e.name} ${e.code || ''}`);
      await this.send(chatId, UI.errorBox(friendly(e)));
      return this.showRecap(chatId, s);         // les données saisies sont conservées
    }
    await this.drop(uid);
    return this.send(chatId, UI.result(res));
  }

  // ---------------------------------------------------------------- résultat réel
  async onResultAction(uid, chatId, s, action) {
    if (action === 'rfix' && s.step === 'confirm') {
      s.step = 'score';
      await this.ask(chatId, s, UI.info('RÉSULTAT RÉEL', `Prédiction #${s.pid} — ${s.label}\nÉcris le score final (domicile-extérieur, ex : 2-1).`), [[['❌ Annuler', 'cancel']]]);
      return this.save(uid, s);
    }
    if (action === 'rok' && s.step === 'confirm') {
      await this.engine.setResult(uid, s.pid, s.draft[0], s.draft[1]);
      await this.stripKeyboard(chatId, s); await this.drop(uid);
      return this.send(chatId, UI.info('ENREGISTRÉ', `Résultat ${s.draft[0]}-${s.draft[1]} enregistré pour #${s.pid}.\nLa prédiction est maintenant évaluée (voir /stats).`));
    }
    return undefined;
  }

  async beginResult(uid, chatId, pid, page) {
    const d = await this.engine.historyItem(uid, pid);
    const s = { mode: 'result', sid: newSid(), step: 'score', v: 0, pid, page, label: `${d.home_team} 🆚 ${d.away_team}` };
    const note = d.status === 'evaluee' ? `\n⚠ Déjà évaluée (${d.actual}) : le nouveau score remplacera l'ancien.` : '';
    await this.ask(chatId, s, UI.info('RÉSULTAT RÉEL', `Prédiction #${pid} — ${s.label}\nÉcris le score final (domicile-extérieur, ex : 2-1).${note}`), [[['❌ Annuler', 'cancel']]]);
    return this.save(uid, s);
  }

  // ---------------------------------------------------------------- historique
  async showHistory(uid, chatId, page) {
    let d = await this.engine.history(uid, page);
    if (d.total > 0 && page > d.total_pages) d = await this.engine.history(uid, d.total_pages);
    const rows = d.items.map((it) => [{ text: short(`#${it.id} ${it.home_team}–${it.away_team}`), callback_data: `d:${it.id}:${d.page}` }]);
    const nav = [];
    if (d.page > 1) nav.push({ text: '◀ Précédent', callback_data: `h:${d.page - 1}` });
    if (d.page < d.total_pages) nav.push({ text: 'Suivant ▶', callback_data: `h:${d.page + 1}` });
    if (nav.length) rows.push(nav);
    if (d.total > 0) rows.push([{ text: '🗑 Supprimer mon historique', callback_data: 'dl:ask' }]);
    return this.send(chatId, UI.historyList(d), rows);
  }

  async onHistoryCallback(uid, chatId, cq, data) {
    try { await this.tg.editMessageReplyMarkup(chatId, cq.message.message_id, []); } catch { /* ignoré */ }
    const [kind, a, b] = data.split(':');
    if (kind === 'h') return this.showHistory(uid, chatId, Math.max(1, Number(a) || 1));
    if (kind === 'd') {
      const d = await this.engine.historyItem(uid, Number(a));
      return this.send(chatId, UI.historyDetail(d), [
        [{ text: '📝 Saisir le résultat réel', callback_data: `r:${a}:${b}` }],
        [{ text: '↩ Historique', callback_data: `h:${b || 1}` }]]);
    }
    if (kind === 'r') return this.beginResult(uid, chatId, Number(a), Number(b) || 1);
    if (a === 'ask') {
      return this.send(chatId, UI.info('SUPPRESSION', 'Supprimer TOUT ton historique ? Cette action est définitive.'),
        [[{ text: 'Oui, supprimer', callback_data: 'dl:yes' }, { text: 'Non', callback_data: 'h:1' }]]);
    }
    if (a === 'yes') {
      const r = await this.engine.deleteHistory(uid);
      return this.send(chatId, UI.info('SUPPRIMÉ', `${r.deleted} prédiction(s) supprimée(s).`));
    }
    return undefined;
  }

  // ---------------------------------------------------------------- erreurs
  async onError(e, update) {
    this.log.error?.(`erreur de traitement : ${e.name}: ${e.message}`);
    if (e instanceof TelegramError) return;
    const chatId = update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
    if (!chatId) return;
    try { await this.tg.sendMessage(chatId, UI.errorBox(friendly(e))); } catch { /* on ne boucle pas */ }
  }
}

module.exports = { Bot, COMMANDS, friendly };
