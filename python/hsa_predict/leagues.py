"""Championnats et paramètre RHO de Dixon-Coles.

rho corrige la dépendance entre faibles scores (0-0, 0-1, 1-0, 1-1).
Il ne mesure PAS le rythme du championnat.

Statuts :
- "valeur_initiale_projet" : valeur de départ fournie par le projet, pas une vérité universelle.
- "non_calibre_neutre"     : aucune valeur fournie ; on utilise rho = 0 (neutre, sans correction
                             spécifique). Ce n'est PAS un paramètre appris.
"""

LEAGUES = {
    "premier_league": {"name": "Premier League", "country": "Angleterre", "rho": -0.08},
    "la_liga":        {"name": "La Liga",        "country": "Espagne",    "rho": -0.12},
    "bundesliga":     {"name": "Bundesliga",     "country": "Allemagne",  "rho": None},   # à calibrer
    "serie_a":        {"name": "Serie A",        "country": "Italie",     "rho": None},   # à calibrer
    "ligue_1":        {"name": "Ligue 1",        "country": "France",     "rho": -0.10},
}

NEUTRAL_RHO = 0.0


def get_league(league_id):
    if league_id not in LEAGUES:
        raise KeyError(league_id)
    return LEAGUES[league_id]


def rho_for(league_id):
    """Retourne (rho_effectif, statut, note)."""
    lg = get_league(league_id)
    if lg["rho"] is None:
        return (NEUTRAL_RHO, "non_calibre_neutre",
                "RHO à calibrer pour cette ligue : valeur neutre 0 utilisée (aucune correction spécifique de ligue).")
    return (float(lg["rho"]), "valeur_initiale_projet",
            "RHO initial du projet, non calibré sur un historique fiable.")
