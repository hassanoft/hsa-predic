'use strict';
// Déroulé des questions de saisie. La liste est calculée à partir de l'état de la session
// (les questions « buts marqués/encaissés » n'existent que si le nombre de matchs > 0).
const V = require('./validation');

const ODDS_ORDER = ['1', 'X', '2', '1X', 'X2', '12', 'O0.5', 'U0.5', 'O1.5', 'U1.5', 'O2.5', 'U2.5', 'O3.5', 'U3.5'];
const ODDS_LABELS = {
  1: 'Victoire domicile (1)', X: 'Match nul (X)', 2: 'Victoire extérieur (2)',
  '1X': 'Double chance 1X', X2: 'Double chance X2', 12: 'Double chance 12',
  'O0.5': 'Over 0.5', 'U0.5': 'Under 0.5', 'O1.5': 'Over 1.5', 'U1.5': 'Under 1.5',
  'O2.5': 'Over 2.5', 'U2.5': 'Under 2.5', 'O3.5': 'Over 3.5', 'U3.5': 'Under 3.5',
};
const SECTION_TITLES = { odds: 'COTES', home_stats: 'STATISTIQUES DOMICILE', away_stats: 'STATISTIQUES EXTÉRIEUR', context: 'CONTEXTE DU MATCH' };
const CONTEXT_KEYS = ['injuries', 'form', 'motivation', 'weather'];
const CONTEXT_TEXT = {
  injuries: 'Blessures et suspensions importantes ?',
  form: 'Forme et dynamique récente des équipes ?',
  motivation: 'Motivation et enjeux du match ?',
  weather: 'Conditions météorologiques prévues ?',
};

function teamQuestions(s, side) {
  const name = side === 'home' ? s.home : s.away;
  const section = `${side}_stats`;
  const qs = [];
  for (let i = 1; i <= 6; i += 1) {
    const when = i === 1 ? ' (le plus récent)' : i === 6 ? ' (le plus ancien)' : '';
    qs.push({ id: `${side}.m${i}.score`, section, kind: 'score', skippable: false,
      text: `Match ${i}/6${when} de ${name}.\nScore exact : buts de ${name} puis buts de l'adversaire (ex : 2-1).` });
    qs.push({ id: `${side}.m${i}.xgf`, section, kind: 'xg', skippable: true, xg: true,
      text: `Match ${i}/6 — xG de ${name} ? (facultatif)` });
    qs.push({ id: `${side}.m${i}.xga`, section, kind: 'xg', skippable: true, xg: true,
      text: `Match ${i}/6 — xG de l'adversaire ? (facultatif)` });
  }
  for (const [code, label] of [['h5', 'À DOMICILE'], ['a5', "À L'EXTÉRIEUR"]]) {
    qs.push({ id: `${side}.${code}.n`, section, kind: 'matches', skippable: false,
      quick: [['5', '5'], ['4', '4'], ['3', '3'], ['2', '2'], ['1', '1'], ['Indisponible', '0']],
      text: `Cinq derniers matchs ${label} de ${name}.\nCombien de matchs couvrent tes chiffres ? (5 en général ; « Indisponible » si tu n'as pas la donnée)` });
    const n = s.answers[`${side}.${code}.n`];
    if (n > 0) {
      qs.push({ id: `${side}.${code}.gf`, section, kind: 'goals', max: 12 * n, skippable: false,
        text: `${name} — ${label} sur ${n} match(s) : nombre TOTAL de buts marqués ?` });
      qs.push({ id: `${side}.${code}.ga`, section, kind: 'goals', max: 12 * n, skippable: false,
        text: `${name} — ${label} sur ${n} match(s) : nombre TOTAL de buts encaissés ?` });
    }
  }
  return qs;
}

function buildQuestions(s) {
  const qs = [];
  for (const k of ODDS_ORDER) {
    qs.push({ id: `odds.${k}`, section: 'odds', kind: 'odd', skippable: true,
      text: `Cote « ${ODDS_LABELS[k]} » ?\nEx : 1.85 (point ou virgule). Appuie sur Ignorer si ton bookmaker ne la propose pas.` });
  }
  qs.push(...teamQuestions(s, 'home'), ...teamQuestions(s, 'away'));
  for (const k of CONTEXT_KEYS) {
    qs.push({ id: `ctx.${k}`, section: 'context', kind: 'text', skippable: true,
      text: `${CONTEXT_TEXT[k]}\nRéponds en quelques mots, ou appuie sur Ignorer.` });
  }
  return qs;
}

const nextQuestion = (s) => buildQuestions(s).find((q) => !(q.id in s.answers)) || null;

function parseAnswer(q, text) {
  if (q.skippable && V.isSkipWord(text)) return { ok: true, value: null, skipped: true };
  switch (q.kind) {
    case 'odd': return V.parseOdd(text);
    case 'score': return V.parseScore(text);
    case 'xg': return V.parseXg(text);
    case 'matches': return V.parseInteger(text, 0, 5, 'Nombre de matchs');
    case 'goals': return V.parseInteger(text, 0, q.max, 'Nombre de buts');
    case 'text': return V.parseText(text);
    default: return { ok: false, error: 'Question inconnue.' };
  }
}

/** Mise en forme du contrat JSON de POST /predict (aucun calcul). */
function assemblePayload(s, telegramId) {
  const a = s.answers;
  const orNull = (v) => (v === undefined ? null : v);
  const odds = {};
  for (const k of ODDS_ORDER) odds[k] = orNull(a[`odds.${k}`]);
  const team = (side) => {
    const last6 = [];
    for (let i = 1; i <= 6; i += 1) {
      const [gf, ga] = a[`${side}.m${i}.score`];
      last6.push({ gf, ga, xg_for: orNull(a[`${side}.m${i}.xgf`]), xg_against: orNull(a[`${side}.m${i}.xga`]) });
    }
    const venue = (code) => {
      const n = a[`${side}.${code}.n`];
      return n > 0 ? { gf: a[`${side}.${code}.gf`], ga: a[`${side}.${code}.ga`], matches: n } : null;
    };
    return { last6, home5: venue('h5'), away5: venue('a5') };
  };
  const context = {};
  for (const k of CONTEXT_KEYS) context[k] = orNull(a[`ctx.${k}`]);
  return {
    telegram_id: telegramId, league: s.league, home_team: s.home, away_team: s.away,
    odds, home_stats: team('home'), away_stats: team('away'), context,
  };
}

const sectionPrefix = (section) => ({ odds: 'odds.', home_stats: 'home.', away_stats: 'away.', context: 'ctx.' }[section]);

module.exports = {
  ODDS_ORDER, ODDS_LABELS, SECTION_TITLES, CONTEXT_KEYS,
  buildQuestions, nextQuestion, parseAnswer, assemblePayload, sectionPrefix,
};
