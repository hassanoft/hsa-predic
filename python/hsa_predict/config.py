"""Configuration centrale du moteur : poids, seuils, hypothèses.

Tout ce qui est hypothèse de modélisation est ICI (pas dispersé dans le code).
Les valeurs marquées « générique » ne sont PAS calibrées sur des données réelles.
"""
import os


def _load_dotenv():
    """Charge python/.env (si présent) sans écraser les variables déjà définies.
    La clé Groq vit ici, côté Python uniquement."""
    path = os.path.join(os.path.dirname(os.path.dirname(__file__)), ".env")
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                v = v.strip().strip('"').strip("'")
                os.environ.setdefault(k.strip(), v)
    except OSError:
        pass


_load_dotenv()

# --- Modèle statistique -------------------------------------------------
# Poids du mélange (moyenne convexe) des trois sources d'information.
# Les sources se recoupent (les 6 derniers matchs contiennent souvent des matchs
# déjà comptés dans « 5 domicile / 5 extérieur ») : on MÉLANGE des estimations
# d'une même quantité, on n'additionne jamais les mêmes buts deux fois.
STAT_WEIGHTS = {
    "form": 0.45,         # 6 derniers matchs (tous lieux), pondérés par ancienneté, mêlés aux xG
    "venue": 0.40,        # 5 derniers matchs dans le lieu du match à venir (dom pour l'hôte, ext pour l'invité)
    "other_venue": 0.15,  # 5 derniers matchs dans l'autre lieu (force générale)
}
XG_MAX_WEIGHT = 0.5      # part max des xG dans la composante « forme » (x couverture des xG)
FORM_DECAY = 0.85        # poids du match i = FORM_DECAY**i (0 = le plus récent)
SHRINK_K = 4.0           # rétrécissement vers la moyenne de ligue (équivalent à K matchs)
LAMBDA_MIN = 0.15
LAMBDA_MAX = 4.5
LAMBDA_FLOOR_AFTER_ADJUST = 0.10

# Moyennes de buts de ligue : valeurs GÉNÉRIQUES, identiques pour les 5 ligues,
# non calibrées. À remplacer par des moyennes réelles quand vous en disposez.
LEAGUE_GOAL_AVERAGES = {
    "home_avg": 1.45,
    "away_avg": 1.15,
    "status": "generique_non_calibre",
}

# --- Poisson / Dixon-Coles ---------------------------------------------
MAX_GOALS_DEFAULT = 12
MAX_GOALS_CAP = 30
OMITTED_MASS_TOL = 1e-7
OU_LINES = (0.5, 1.5, 2.5, 3.5)

# --- VALUE ---------------------------------------------------------------
VALUE_THRESHOLD_POINTS = 3.0   # 3 POINTS de pourcentage (pas 3 % relatif)

# --- Groq ----------------------------------------------------------------
GROQ_MODEL = "llama-3.3-70b-versatile"
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_MAX_ADJUSTMENT = 0.4
GROQ_TIMEOUT_S = 15

# --- Base de données -----------------------------------------------------
RETENTION_DAYS = 90
SESSION_MAX_AGE_HOURS = 24
BACKUP_KEEP = 7


def env(name, default=None):
    v = os.environ.get(name)
    return v if v not in (None, "") else default


def db_path():
    return env("DB_PATH", os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "hsa_predict.sqlite3"))


def backup_dir():
    return env("BACKUP_DIR", os.path.join(os.path.dirname(db_path()), "backups"))
