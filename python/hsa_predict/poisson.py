"""Poisson + correction Dixon-Coles + marchés dérivés (stdlib uniquement)."""
import math

from . import config


def pois_pmf(k, lam):
    if k < 0:
        return 0.0
    if lam <= 0:
        return 1.0 if k == 0 else 0.0
    return math.exp(-lam + k * math.log(lam) - math.lgamma(k + 1))


def tau(x, y, lh, la, rho):
    """Fonction de correction de Dixon-Coles (1997) sur les 4 scores faibles."""
    if x == 0 and y == 0:
        return 1.0 - lh * la * rho
    if x == 0 and y == 1:
        return 1.0 + lh * rho
    if x == 1 and y == 0:
        return 1.0 + la * rho
    if x == 1 and y == 1:
        return 1.0 - rho
    return 1.0


def _check_params(lh, la, rho):
    for name, v in (("lambda_home", lh), ("lambda_away", la), ("rho", rho)):
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v):
            raise ValueError(f"{name} invalide : {v!r}")
    if lh <= 0 or la <= 0:
        raise ValueError("les lambdas doivent être strictement positifs")
    for (x, y) in ((0, 0), (0, 1), (1, 0), (1, 1)):
        if tau(x, y, lh, la, rho) <= 0:
            raise ValueError(f"rho={rho} rend tau({x},{y}) <= 0 pour ces lambdas : probabilité négative")


def score_matrix(lh, la, rho=0.0, max_goals=None):
    """Matrice P[x][y] (x = buts domicile, y = buts extérieur).

    Poisson indépendant x tau (Dixon-Coles). La correction conserve exactement la masse
    totale (les 4 ajustements se compensent) ; la renormalisation finale ne compense donc
    que la troncature de la grille, dont la masse omise est retournée.
    max_goals=None : grille adaptative jusqu'à masse omise < OMITTED_MASS_TOL.
    """
    _check_params(lh, la, rho)
    adaptive = max_goals is None
    n = config.MAX_GOALS_DEFAULT if adaptive else int(max_goals)
    while True:
        ph = [pois_pmf(k, lh) for k in range(n + 1)]
        pa = [pois_pmf(k, la) for k in range(n + 1)]
        omitted = 1.0 - sum(ph) * sum(pa)
        if not adaptive or omitted <= config.OMITTED_MASS_TOL or n >= config.MAX_GOALS_CAP:
            break
        n += 4
    m = [[ph[x] * pa[y] * tau(x, y, lh, la, rho) for y in range(n + 1)] for x in range(n + 1)]
    total = sum(sum(r) for r in m)
    if total <= 0 or not math.isfinite(total):
        raise ValueError("somme de matrice invalide")
    m = [[p / total for p in r] for r in m]
    return {"matrix": m, "max_goals": n, "omitted_mass": max(0.0, omitted)}


def outcome_probs(matrix):
    h = d = a = 0.0
    for x, row in enumerate(matrix):
        for y, p in enumerate(row):
            if x > y:
                h += p
            elif x == y:
                d += p
            else:
                a += p
    return {"1": h, "X": d, "2": a}


def over_prob(matrix, line):
    return sum(p for x, row in enumerate(matrix) for y, p in enumerate(row) if x + y > line)


def over_under(matrix, lines=config.OU_LINES):
    out = {}
    for ln in lines:
        o = over_prob(matrix, ln)
        out[str(ln)] = {"over": o, "under": 1.0 - o}
    return out


def double_chance(p1x2):
    return {"1X": p1x2["1"] + p1x2["X"], "X2": p1x2["X"] + p1x2["2"], "12": p1x2["1"] + p1x2["2"]}


def top_scores(matrix, n=3):
    cells = [(p, x, y) for x, row in enumerate(matrix) for y, p in enumerate(row)]
    cells.sort(key=lambda c: (-c[0], c[1], c[2]))
    return [{"score": f"{x}-{y}", "home": x, "away": y, "prob": p} for (p, x, y) in cells[:n]]
