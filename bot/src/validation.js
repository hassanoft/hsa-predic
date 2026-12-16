'use strict';
// Validation élémentaire des saisies. Aucun calcul sportif ici.

const ok = (value) => ({ ok: true, value });
const bad = (error) => ({ ok: false, error });

function parseOdd(text) {
  const t = String(text).trim().replace(',', '.');
  if (!/^\d{1,4}(\.\d{1,3})?$/.test(t)) return bad('Cote invalide : saisis un nombre (ex : 1.85).');
  const v = Number(t);
  if (!(v > 1.0)) return bad('La cote doit être strictement supérieure à 1.00.');
  if (v > 1000) return bad('Cote irréaliste (maximum 1000).');
  return ok(v);
}

/** Score « buts de l'équipe - buts adverses » : 2-1, 2:1, 2 1, 2x1. */
function parseScore(text, max = 15) {
  const m = String(text).match(/^\s*(\d{1,2})\s*[-:–—xX\s]\s*(\d{1,2})\s*$/);
  if (!m) return bad('Score invalide : écris-le ainsi → 2-1 (buts marqués puis buts encaissés).');
  const a = Number(m[1]); const b = Number(m[2]);
  if (a > max || b > max) return bad(`Score irréaliste (maximum ${max} buts par équipe).`);
  return ok([a, b]);
}

function parseXg(text) {
  const t = String(text).trim().replace(',', '.');
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) return bad('xG invalide : saisis un nombre (ex : 1.35) ou appuie sur Ignorer.');
  const v = Number(t);
  if (v > 8) return bad('xG irréaliste (maximum 8).');
  return ok(v);
}

function parseInteger(text, min, max, label = 'Valeur') {
  const t = String(text).trim();
  if (!/^\d{1,3}$/.test(t)) return bad(`${label} invalide : saisis un nombre entier.`);
  const v = Number(t);
  if (v < min || v > max) return bad(`${label} : doit être entre ${min} et ${max}.`);
  return ok(v);
}

function parseText(text, maxLen = 500) {
  // eslint-disable-next-line no-control-regex
  const t = String(text).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return bad('Réponse vide : écris quelques mots ou appuie sur Ignorer.');
  if (t.length > maxLen) return bad(`Texte trop long (maximum ${maxLen} caractères).`);
  return ok(t);
}

const isSkipWord = (t) => /^(ignorer|ignore|skip|passer|-)$/i.test(String(t).trim());

module.exports = { parseOdd, parseScore, parseXg, parseInteger, parseText, isSkipWord };
