'use strict';
// Présentation Telegram — identité ⟡ HSA PREDICT (Cyber Core). Aucun calcul sportif.
const SIG = '⟡ HSA PREDICT';
const BAR = '━━━━━━━━━━━━━━━━━';

const lines = (prefix, text) => String(text).split('\n').map((l) => `║ ${prefix}${l}`.trimEnd());
const H = (t) => lines('◈ ', t);
const SUB = (t) => lines('✦ ', t);
const IT = (t) => lines('▸ ', t);
const PL = (t) => lines('', t);
const SEP = [`║ ${BAR}`];

function frame(title, body) {
  return [`╔═══ ${SIG} / ${title}`, ...body.flat(), ...SEP, `║ ${SIG}`, '╚══════════════════'].join('\n');
}

const pct = (x) => (x === null || x === undefined ? 'non calculable' : `${(x * 100).toFixed(1)} %`);
const num = (x, d = 2) => (x === null || x === undefined ? 'donnée absente' : Number(x).toFixed(d));
const pts = (e) => (e === null || e === undefined ? 'n/a' : `${e >= 0 ? '+' : ''}${e.toFixed(1)} pts`);
const dateFr = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '?';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
};

/** Découpe un long message sur les sauts de ligne (limite Telegram : 4096). */
function chunk(text, max = 3800) {
  if (text.length <= max) return [text];
  const out = []; let cur = '';
  for (const l of text.split('\n')) {
    if ((cur + '\n' + l).length > max && cur) { out.push(cur); cur = l; } else cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur) out.push(cur);
  return out;
}

const welcome = () => frame('ACCUEIL', [
  H('BIENVENUE'), PL('Prédictions de scores exacts de football'), PL('par Poisson + correction Dixon-Coles.'),
  SUB('COMMANDES'), IT('/predic — nouvelle prédiction'), IT('/history — historique (90 jours)'),
  IT('/stats — statistiques personnelles'), IT('/help — guide d\'utilisation'),
  SUB('IMPORTANT'), PL('Estimations probabilistes, jamais des garanties.'),
]);

const help = () => frame('GUIDE', [
  H('COMMENT ÇA MARCHE'),
  IT('1. /predic : choisis le championnat puis les deux équipes.'),
  IT('2. Saisis les cotes (tu peux Ignorer celles que ton bookmaker ne propose pas).'),
  IT('3. Saisis pour chaque équipe : 6 derniers scores (xG facultatifs) + 5 derniers matchs à domicile et à l\'extérieur.'),
  IT('4. Ajoute le contexte (facultatif) : blessures, forme, motivation, météo.'),
  IT('5. Vérifie le récapitulatif, modifie une section si besoin, puis Confirme.'),
  H('RÉSULTAT'),
  IT('Score le plus probable, Top 3, probabilités 1X2 et Over/Under.'),
  IT('VALUE : seulement si le modèle dépasse le bookmaker (sans marge) de plus de 3 points, sur le même marché.'),
  H('HISTORIQUE'),
  IT('/history : tes prédictions des 90 derniers jours. Saisis le score réel après le match pour les évaluer.'),
  IT('/stats : précision Top 1, Top 3 et VALUE sur les matchs évalués uniquement.'),
  PL('/cancel annule la saisie en cours.'),
]);

const info = (title, msg) => frame(title, [PL(msg)]);
const errorBox = (msg) => frame('ERREUR', [H('PROBLÈME'), PL(msg)]);

function leaguePrompt(teams) {
  return frame('NOUVELLE PRÉDICTION', [
    H('CHOISIS LE CHAMPIONNAT'),
    PL(`Listes d'équipes : saison ${teams.season}${teams.verified ? '' : ' (à vérifier — voir data/teams.json)'}.`),
  ]);
}
const teamPrompt = (league, role) => frame(league.name.toUpperCase(), [H(role === 'home' ? 'ÉQUIPE À DOMICILE' : 'ÉQUIPE À L\'EXTÉRIEUR'), PL('Choisis dans la liste :')]);

function questionPrompt(q, s, SECTION_TITLES, extraNote) {
  const body = [H(SECTION_TITLES[q.section]), PL(`${s.home} 🆚 ${s.away}`), ...SUB('QUESTION'), ...PL(q.text)];
  if (extraNote) body.push(...SEP, ...PL(`⚠ ${extraNote}`));
  return frame('SAISIE', body);
}

function recap(s, ODDS_ORDER, ODDS_LABELS, league) {
  const a = s.answers;
  const oddsLines = []; const ignored = [];
  for (const k of ODDS_ORDER) {
    const v = a[`odds.${k}`];
    if (v === null || v === undefined) ignored.push(k); else oddsLines.push(`${ODDS_LABELS[k]} : ${v}`);
  }
  const teamBlock = (side, name) => {
    const out = [...SUB(name)];
    const ms = []; let xgMissing = 0;
    for (let i = 1; i <= 6; i += 1) {
      const [gf, ga] = a[`${side}.m${i}.score`];
      const xf = a[`${side}.m${i}.xgf`]; const xa = a[`${side}.m${i}.xga`];
      if (xf == null || xa == null) xgMissing += 1;
      ms.push(`${gf}-${ga}${xf != null || xa != null ? ` (xG ${xf ?? '?'}/${xa ?? '?'})` : ''}`);
    }
    out.push(...IT(`6 derniers : ${ms.join(' · ')}`));
    for (const [code, lab] of [['h5', '5 derniers à domicile'], ['a5', "5 derniers à l'extérieur"]]) {
      const n = a[`${side}.${code}.n`];
      out.push(...IT(n > 0 ? `${lab} : ${a[`${side}.${code}.gf`]} marqués / ${a[`${side}.${code}.ga`]} encaissés (${n} m.)` : `${lab} : donnée absente`));
    }
    if (xgMissing) out.push(...PL(`  xG manquants sur ${xgMissing}/6 matchs`));
    return out;
  };
  const ctxLab = { injuries: 'Blessures', form: 'Forme', motivation: 'Motivation', weather: 'Météo' };
  const ctx = Object.entries(ctxLab).map(([k, l]) => `${l} : ${a[`ctx.${k}`] ?? 'ignoré'}`);
  return frame('RÉCAPITULATIF', [
    H('MATCH'), IT(league.name), IT(`${s.home} 🆚 ${s.away}`),
    H('COTES'), oddsLines.length ? oddsLines.flatMap(IT) : IT('aucune cote saisie'),
    ignored.length ? PL(`Marchés ignorés : ${ignored.join(', ')}`) : [],
    H('STATISTIQUES'), teamBlock('home', `${s.home} (domicile)`), teamBlock('away', `${s.away} (extérieur)`),
    H('CONTEXTE'), ctx.flatMap(IT),
    ...SEP, PL('Les données manquantes réduisent la fiabilité affichée dans le résultat.'),
  ]);
}

const CONF = { high: 'Élevée', medium: 'Moyenne', low: 'Faible' };

function result(r) {
  const L = [];
  L.push(H(`${r.league_name.toUpperCase()}`), IT(`${r.home_team} 🆚 ${r.away_team}`));
  L.push(H('SCORE LE PLUS PROBABLE'), IT(`${r.top_score.score} — ${pct(r.top_score.prob)}`));
  L.push(SUB('TOP 3 SCORES EXACTS'), ...r.top3.map((t, i) => IT(`${i + 1}. ${t.score} — ${pct(t.prob)}`)).flat());
  L.push(H('PROBABILITÉS 1X2 (MODÈLE)'), IT(`Domicile (1) : ${pct(r.p1x2['1'])}`), IT(`Nul (X) : ${pct(r.p1x2.X)}`), IT(`Extérieur (2) : ${pct(r.p1x2['2'])}`));
  L.push(H('OVER / UNDER (MODÈLE)'));
  for (const [ln, d] of Object.entries(r.over_under)) L.push(IT(`${ln} : Over ${pct(d.over)} | Under ${pct(d.under)}`));
  const lm = r.lambdas;
  L.push(H('BUTS ATTENDUS (λ)'));
  L.push(SUB('Statistiques'), IT(`${r.home_team} ${num(lm.statistical.home)} | ${r.away_team} ${num(lm.statistical.away)}`));
  L.push(SUB('Bookmaker (cotes)'));
  if (lm.bookmaker.home !== null) {
    L.push(IT(`${r.home_team} ${num(lm.bookmaker.home)} | ${r.away_team} ${num(lm.bookmaker.away)}`));
    if (lm.bookmaker.reason) L.push(PL(`⚠ ${lm.bookmaker.reason}`));
  } else L.push(IT(`non calculable — ${lm.bookmaker.reason}`));
  const g = r.groq;
  L.push(SUB('Final (après ajustement contextuel)'), IT(`${r.home_team} ${num(lm.adjusted.home)} | ${r.away_team} ${num(lm.adjusted.away)}`));
  if (g.status === 'applied') {
    L.push(PL(`Groq : dom ${g.delta_home >= 0 ? '+' : ''}${g.delta_home.toFixed(2)} / ext ${g.delta_away >= 0 ? '+' : ''}${g.delta_away.toFixed(2)} (incertitude : ${g.uncertainty})`), PL(g.justification));
  } else if (g.status === 'skipped_no_context') L.push(PL('Aucun contexte fourni : pas d\'ajustement.'));
  else L.push(PL(`Ajustement contextuel indisponible : modèle statistique seul.`));
  L.push(H('DIXON-COLES'), IT(`RHO = ${r.rho.value >= 0 ? '+' : ''}${r.rho.value.toFixed(2)} — ${r.rho.status === 'valeur_initiale_projet' ? 'valeur initiale du projet (non calibrée)' : 'ligue non calibrée : valeur neutre'}`));
  const v = r.value;
  L.push(H(`MARCHÉS VALUE (seuil : +${v.threshold_points} pts)`));
  const row = (m) => IT(`${m.label} @${m.odds} — modèle ${pct(m.model_prob)} | book ${pct(m.bookmaker_prob)} | ${pts(m.edge_points)}`);
  if (v.detected.length) L.push(...v.detected.map((m) => [...row(m), `║   ✔ VALUE détectée`]).flat());
  else L.push(IT('Aucune VALUE détectée'));
  if (v.none.length) L.push(SUB('Sans VALUE'), ...v.none.map(row).flat());
  if (v.unavailable.length) L.push(SUB('Non évaluables'), ...v.unavailable.map((m) => IT(`${m.label} — ${m.reason}`)).flat());
  const dq = r.data_quality;
  L.push(H('QUALITÉ DES DONNÉES'), IT(`Confiance : ${CONF[dq.confidence] || dq.confidence}`));
  for (const m of dq.missing) L.push(IT(`manque : ${m}`));
  for (const w of dq.warnings) L.push(IT(`⚠ ${w}`));
  L.push(H('ANALYSE'), ...r.explanation.map(IT).flat());
  L.push(...SEP, PL(`⚠ ${r.disclaimer}`));
  return frame('RÉSULTAT', L);
}

function historyList(d) {
  const L = [H(`HISTORIQUE — page ${d.page}/${d.total_pages}`), PL(`${d.total} prédiction(s) conservée(s) 90 jours`)];
  if (!d.items.length) L.push(IT('Aucune prédiction pour le moment. Lance /predic !'));
  for (const it of d.items) {
    L.push(IT(`#${it.id} · ${dateFr(it.created_at)} · ${it.home_team} 🆚 ${it.away_team}`));
    L.push(PL(`   Top : ${it.top3.join(' | ')} — ${it.status === 'evaluee' ? `évaluée (réel ${it.actual})` : 'en attente du résultat'}${it.has_value ? ' — VALUE' : ''}`));
  }
  return frame('HISTORIQUE', L);
}

function historyDetail(d) {
  const head = frame(`PRÉDICTION #${d.id}`, [
    H('STATUT'), IT(`${dateFr(d.created_at)}`),
    IT(d.status === 'evaluee' ? `Évaluée — score réel : ${d.actual}` : 'En attente du résultat réel (non comptée comme un échec)'),
  ]);
  return `${head}\n\n${result(d.result)}`;
}

function stats(s) {
  const rate = (x, hits, n) => (x === null ? 'non calculable (aucun match évalué)' : `${(x * 100).toFixed(1)} % (${hits}/${n})`);
  return frame('STATISTIQUES', [
    H('MES PRÉDICTIONS'), IT(`Conservées : ${s.total}`), IT(`Évaluées : ${s.evaluated}`), IT(`Non évaluées : ${s.not_evaluated}`),
    H('PRÉCISION (matchs évalués uniquement)'), IT(`Score exact (Top 1) : ${rate(s.top1_rate, s.top1_hits, s.evaluated)}`),
    IT(`Top 3 : ${rate(s.top3_rate, s.top3_hits, s.evaluated)}`),
    H('MARCHÉS VALUE'), IT(`VALUE détectées : ${s.value_detected}`), IT(`VALUE évaluées : ${s.value_evaluated}`),
    IT(`Bilan : ${s.value_hit_rate === null ? 'non calculable' : `${s.value_hits}/${s.value_evaluated} réalisées (${(s.value_hit_rate * 100).toFixed(1)} %)`}`),
    PL(s.value_definition),
    H('RENTABILITÉ'), IT('non calculable : mises et cotes réellement jouées non enregistrées'),
  ]);
}

module.exports = {
  SIG, frame, pct, num, pts, dateFr, chunk, welcome, help, info, errorBox, leaguePrompt, teamPrompt,
  questionPrompt, recap, result, historyList, historyDetail, stats,
};
