'use strict';
const fs = require('node:fs');

/** Charge et valide data/teams.json (données locales, mises à jour à la main — aucune API Football). */
function loadTeams(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ids = ['premier_league', 'la_liga', 'bundesliga', 'serie_a', 'ligue_1'];
  if (!Array.isArray(data.leagues)) throw new Error('teams.json : "leagues" manquant');
  for (const id of ids) {
    const lg = data.leagues.find((l) => l.id === id);
    if (!lg) throw new Error(`teams.json : championnat manquant : ${id}`);
    if (!Array.isArray(lg.teams) || lg.teams.length < 2) throw new Error(`teams.json : équipes manquantes pour ${id}`);
    if (new Set(lg.teams).size !== lg.teams.length) throw new Error(`teams.json : doublons dans ${id}`);
  }
  return { season: data.season || '?', verified: data.verified === true, leagues: data.leagues };
}

module.exports = { loadTeams };
