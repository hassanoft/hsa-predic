# ⟡ HSA PREDICT V1

Bot Telegram de **prédiction de scores exacts de football** (Premier League, La Liga, Bundesliga, Serie A, Ligue 1).

- **Bot Node.js** (`bot/`) : conversation Telegram, boutons, validation. **Aucun calcul sportif.**
- **Moteur Python** (`python/`) : Poisson + Dixon-Coles, retrait de marge, lambdas bookmaker, VALUE, Groq, SQLite.
- Le moteur n'écoute que sur `127.0.0.1` : il n'est **jamais exposé** sur Internet.

> Ce sont des estimations probabilistes, jamais des garanties. Une VALUE est un écart d'estimation, pas une promesse de gain.

## Arborescence

```
hsa-predict/
├── bot/                  Node.js ≥ 20, AUCUNE dépendance npm (fetch natif)
│   ├── src/              bot.js (états), questions.js, ui.js, engine.js, telegram.js, supervisor.js, index.js
│   ├── data/teams.json   listes de clubs (à tenir à jour À LA MAIN)
│   └── test/             23 tests (dont intégration avec le vrai moteur Python et test du processus complet)
├── python/
│   ├── hsa_predict/      poisson.py, odds.py, stats_model.py, value.py, groq_client.py, db.py, service.py, api.py, main.py
│   └── tests/            52 tests (unittest)
├── docs/                 MODELE.md (hypothèses & limites), API.md (contrats JSON)
├── Dockerfile · docker-entrypoint.sh · render.yaml
```

## Lancer en local

Prérequis : Node ≥ 20 et Python ≥ 3.10.

**Option A — un seul processus (le plus simple, marche aussi sous Termux)**

```bash
cd bot
cp .env.example .env          # puis renseigne TELEGRAM_BOT_TOKEN
# dans .env : SPAWN_ENGINE=1 et ENGINE_DEV=1 (moteur Python sans dépendance)
node src/index.js
```

**Option B — comme en production (FastAPI + uvicorn)**

```bash
cd python && python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # GROQ_API_KEY (facultatif)
uvicorn hsa_predict.main:app --host 127.0.0.1 --port 8000 &
cd ../bot && cp .env.example .env && node src/index.js
```

## Tests

```bash
cd python && python3 -m unittest discover -s tests -t .     # 52 tests
cd bot && node --test test/*.test.js                         # 23 tests (lance le vrai moteur Python)
```

## Déployer : GitHub → Render

1. **GitHub** : crée un dépôt **privé**, puis
   ```bash
   git init && git add . && git commit -m "HSA PREDICT V1"
   git branch -M main && git remote add origin https://github.com/<toi>/hsa-predict.git && git push -u origin main
   ```
   Vérifie qu'aucun `.env` n'est dans le commit (le `.gitignore` les exclut).
2. **Render** → *New* → *Blueprint* → choisis le dépôt. Render lit `render.yaml` et crée un **Background Worker Docker** avec un disque persistant sur `/data`.
3. Dans le tableau de bord Render, renseigne **`TELEGRAM_BOT_TOKEN`** (obligatoire) et **`GROQ_API_KEY`** (facultatif). `INTERNAL_API_TOKEN` est généré automatiquement.
4. Déploie, puis ouvre le bot dans Telegram et envoie `/start`.

### Points importants pour Render

- **Le plan gratuit ne convient pas** : pas de disque persistant (la base SQLite serait effacée à chaque redéploiement) et pas de Background Worker gratuit. Le blueprint demande donc une instance payante avec 1 Go de disque. Vérifie les tarifs actuels sur render.com.
- **Une seule instance.** Telegram n'accepte qu'un seul consommateur de long polling par bot. Ne lance **pas** le bot en local avec le même jeton pendant qu'il tourne sur Render (erreur `409` dans les logs).
- **Premier démarrage** : le Dockerfile n'a pas pu être construit dans l'environnement où le projet a été écrit (pas de réseau). Lis les logs du premier build ; le code Python/Node, lui, est testé (voir plus bas).

## Sécurité

- Jeton Telegram : uniquement dans le bot ; il n'est **pas** transmis au processus Python.
- Clé Groq : uniquement lue par Python ; jamais envoyée au client ni écrite dans les logs/erreurs.
- Moteur lié à `127.0.0.1` + en-tête secret `X-Internal-Token` (si `INTERNAL_API_TOKEN` est défini).
- Requêtes SQL paramétrées ; **toutes** filtrées par `telegram_id` (isolation testée).
- Le contexte libre saisi (blessures, météo…) est traité comme une donnée, pas comme une instruction (consigne anti-injection dans le prompt Groq, ajustement borné ±0,4 et validé par Python).
- Les bots Telegram ne chiffrent pas les messages de bout en bout : n'y mets rien de sensible.

## Données, sauvegardes, restauration

- Base : SQLite (`DB_PATH`, mode WAL). Historique conservé **90 jours** (purge automatique toutes les heures).
- **Sauvegarde automatique quotidienne** dans `backups/` à côté de la base (7 copies conservées, copie cohérente via l'API de sauvegarde SQLite).
- **Restaurer** : arrête le service, remplace `hsa_predict.sqlite3` par une copie de `backups/`, redémarre.
- Les sessions de saisie sont sauvegardées en base : le bot reprend là où l'utilisateur s'était arrêté après un redémarrage (expiration : 60 min d'inactivité, réglable).
- Les sauvegardes sont sur le **même disque** : pour une vraie protection, copie-les régulièrement ailleurs.

## À faire par toi (le projet ne peut pas l'inventer)

1. **Mettre à jour `bot/data/teams.json`.** Les listes fournies sont celles de la saison **2025-2026** ; elles ne tiennent pas compte des promotions/relégations de la saison en cours. Le bot affiche la saison dans l'écran de choix. Passe `"verified": true` quand c'est corrigé.
2. **Calibrer RHO** pour la Bundesliga et la Serie A (actuellement neutre = 0, affiché comme « non calibré ») et valider les valeurs initiales des trois autres ligues sur de vrais historiques. Voir `python/hsa_predict/leagues.py`.
3. **Calibrer les moyennes de buts de ligue** (`config.py`, `LEAGUE_GOAL_AVERAGES`) : valeurs génériques identiques pour les 5 ligues.
4. **Backtester** avant de te fier aux VALUE (rien ne prouve ici que le modèle est meilleur que le marché).

## Ce qui est testé… et ce qui ne l'est pas

Testé automatiquement : Poisson/Dixon-Coles (valeurs de référence, conservation de la masse), retrait de marge, récupération des lambdas bookmaker, seuil VALUE (dont le cas exactement à 3 points), Groq (limites ±0,4, réponses invalides, panne, sans clé), SQLite (isolation, pagination, purge 90 jours, sauvegarde/restauration), routes API, parcours Telegram complet (retour, modification de section, boutons obsolètes, double clic, panne moteur, reprise après redémarrage, expiration).

**Non testé ici** (pas de réseau ni de Docker dans l'environnement de création) : `main.py` (FastAPI/uvicorn — il délègue aux mêmes routes `api.py` que le serveur de test), le `Dockerfile`, le déploiement Render, l'appel réel à l'API Groq et à l'API Telegram (le client Telegram est testé avec un faux `fetch`). Lance un test réel de bout en bout après le premier déploiement.

## Hors périmètre V1

Pas d'API Football, pas de mise à jour automatique des clubs, pas de score exact bookmaker, pas de bankroll/mise, pas d'apprentissage automatique, pas de paiement.
