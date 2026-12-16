# API interne (bot → moteur)

Écoute : `127.0.0.1:8000` uniquement. En-tête `X-Internal-Token` obligatoire si `INTERNAL_API_TOKEN` est défini (sauf `/health`).
Réponse d'erreur : `{"ok": false, "error": {"code": "...", "details": [..]}}` — codes : `validation_error` (422), `insufficient_data` (422), `not_found` (404), `unauthorized` (401), `invalid_json` (400), `internal_error` (500).

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/health` | état |
| POST | `/predict` | calcule et enregistre une prédiction |
| GET | `/history?telegram_id=&page=&page_size=` | liste paginée (5 par page par défaut, max 20) |
| GET | `/history/{id}?telegram_id=` | détail (résultat complet) |
| POST | `/history/{id}/result` | `{telegram_id, home_goals, away_goals}` (0–20) |
| DELETE | `/history?telegram_id=` | supprime tout l'historique de l'utilisateur |
| GET | `/stats?telegram_id=` | statistiques personnelles |
| GET/PUT/DELETE | `/sessions/{telegram_id}` | session de saisie du bot (reprise après redémarrage) |
| POST | `/maintenance/purge` | purge manuelle (> 90 jours, sessions > 24 h) |

## POST /predict — entrée

```json
{
  "telegram_id": 123456,
  "league": "ligue_1",            // premier_league | la_liga | bundesliga | serie_a | ligue_1
  "home_team": "Lyon", "away_team": "PSG",
  "odds": { "1": 2.1, "X": 3.4, "2": 3.6, "O2.5": 1.9, "U2.5": 1.95 },   // clés absentes ou null = ignorées
  "home_stats": {
    "last6": [ {"gf": 2, "ga": 1, "xg_for": 1.4, "xg_against": null} ],  // 3 à 6 matchs, du plus récent au plus ancien
    "home5": {"gf": 8, "ga": 4, "matches": 5},                            // null si indisponible
    "away5": {"gf": 6, "ga": 5, "matches": 5}
  },
  "away_stats": { "...": "idem" },
  "context": { "injuries": null, "form": null, "motivation": null, "weather": null }
}
```

Clés de cotes : `1 X 2 1X X2 12 O0.5 U0.5 O1.5 U1.5 O2.5 U2.5 O3.5 U3.5`.
Bornes : buts 0–15 par match, xG 0–8, `matches` 0–5, texte de contexte 500 caractères max.

## POST /predict — sortie (extrait)

`prediction_id`, `top_score`, `top3`, `distribution_top10`, `p1x2`, `double_chance`, `over_under`,
`lambdas.{statistical,bookmaker,adjusted}`, `bookmaker_top3`, `rho`, `groq`, `value.{markets,detected,none,unavailable}`,
`data_quality.{confidence,missing,warnings}`, `explanation`, `disclaimer`.
Une donnée non calculable vaut `null` (jamais 0) ; `value.markets[].status` ∈ `VALUE | AUCUNE_VALUE | DONNEES_INSUFFISANTES`.
