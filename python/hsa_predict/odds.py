"""Cotes : probabilités implicites, retrait de marge, lambdas implicites bookmaker."""
import math

from . import config
from .poisson import score_matrix, outcome_probs, over_prob

MARKET_KEYS = ("1", "X", "2", "1X", "X2", "12",
               "O0.5", "U0.5", "O1.5", "U1.5", "O2.5", "U2.5", "O3.5", "U3.5")


def to_odd(v):
    """Valide une cote : nombre (ou chaîne avec virgule), fini, > 1.00 strictement."""
    if isinstance(v, bool):
        raise ValueError("cote invalide")
    if isinstance(v, str):
        v = v.strip().replace(",", ".")
        try:
            v = float(v)
        except ValueError:
            raise ValueError("cote non numérique")
    if not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError("cote non numérique")
    if v <= 1.0:
        raise ValueError("la cote doit être strictement supérieure à 1.00")
    if v > 1000:
        raise ValueError("cote irréaliste (> 1000)")
    return float(v)


def normalize_complete(odds_list, total=1.0):
    """Retrait de marge par normalisation proportionnelle.

    Hypothèse (documentée) : la marge est répartie proportionnellement aux probabilités
    implicites. Limite : ignore le biais favori/outsider (méthodes Shin, puissance...).
    `total` = somme attendue des probabilités équitables (1 pour un marché exclusif,
    2 pour la double chance).
    Retourne (probas_sans_marge, overround).
    """
    imp = [1.0 / o for o in odds_list]
    s = sum(imp)
    return [p * total / s for p in imp], s / total - 1.0


def fair_1x2(odds):
    if any(odds.get(k) is None for k in ("1", "X", "2")):
        return None
    probs, over = normalize_complete([odds["1"], odds["X"], odds["2"]])
    return {"1": probs[0], "X": probs[1], "2": probs[2], "overround": over}


def fair_ou(odds, line):
    o, u = odds.get(f"O{line}"), odds.get(f"U{line}")
    if o is None or u is None:
        return None
    probs, over = normalize_complete([o, u])
    return {"over": probs[0], "under": probs[1], "overround": over}


def fair_double_chance(odds):
    """Trois issues qui se recoupent (chaque match réalise exactement 2 des 3) :
    somme équitable = 2, d'où normalisation à 2."""
    if any(odds.get(k) is None for k in ("1X", "X2", "12")):
        return None
    probs, over = normalize_complete([odds["1X"], odds["X2"], odds["12"]], total=2.0)
    return {"1X": probs[0], "X2": probs[1], "12": probs[2], "overround": over}


def coherence_warnings(odds):
    w = []
    f = fair_1x2(odds)
    if f:
        if f["overround"] < 0:
            w.append("1X2 : marge négative (somme des probabilités implicites < 100 %) — cotes à vérifier.")
        elif f["overround"] > 0.25:
            w.append("1X2 : marge très élevée (> 25 %) — cotes à vérifier.")
    prev = None
    for ln in config.OU_LINES:
        fo = fair_ou(odds, ln)
        if fo:
            if fo["overround"] < 0:
                w.append(f"Over/Under {ln} : marge négative — cotes à vérifier.")
            if prev is not None and fo["over"] > prev + 1e-9:
                w.append(f"Over/Under {ln} : P(Over) plus élevée que sur une ligne plus basse — incohérent.")
            prev = fo["over"]
    if f:  # la double chance sert de CONTRÔLE, pas d'observation indépendante
        for key, parts in (("1X", ("1", "X")), ("X2", ("X", "2")), ("12", ("1", "2"))):
            if odds.get(key) is not None:
                fair = f[parts[0]] + f[parts[1]]
                if 1.0 / odds[key] < fair - 0.02:
                    w.append(f"Double chance {key} incohérente avec le 1X2 (cote trop haute).")
    return w


# --- optimiseur Nelder-Mead 2D (stdlib) --------------------------------------
def nelder_mead(f, x0, step=0.3, max_iter=500, tol=1e-12):
    pts = [list(x0), [x0[0] + step, x0[1]], [x0[0], x0[1] + step]]
    vals = [f(p) for p in pts]
    for _ in range(max_iter):
        order = sorted(range(3), key=lambda i: vals[i])
        pts = [pts[i] for i in order]
        vals = [vals[i] for i in order]
        size = max(abs(pts[i][j] - pts[0][j]) for i in (1, 2) for j in (0, 1))
        if size < 1e-9 or (vals[2] - vals[0]) < tol:
            break
        cen = [(pts[0][j] + pts[1][j]) / 2 for j in (0, 1)]
        refl = [2 * cen[j] - pts[2][j] for j in (0, 1)]
        fr = f(refl)
        if fr < vals[0]:
            ex = [3 * cen[j] - 2 * pts[2][j] for j in (0, 1)]
            fe = f(ex)
            pts[2], vals[2] = (ex, fe) if fe < fr else (refl, fr)
        elif fr < vals[1]:
            pts[2], vals[2] = refl, fr
        else:
            if fr < vals[2]:
                cc = [cen[j] + 0.5 * (refl[j] - cen[j]) for j in (0, 1)]
            else:
                cc = [cen[j] + 0.5 * (pts[2][j] - cen[j]) for j in (0, 1)]
            fc = f(cc)
            if fc < min(fr, vals[2]):
                pts[2], vals[2] = cc, fc
            else:
                for i in (1, 2):
                    pts[i] = [pts[0][j] + 0.5 * (pts[i][j] - pts[0][j]) for j in (0, 1)]
                    vals[i] = f(pts[i])
    best = min(range(3), key=lambda i: vals[i])
    return pts[best], vals[best]


LAM_LO, LAM_HI = 0.05, 6.0


def estimate_bookmaker_lambdas(odds, rho):
    """Estime (lambda_home, lambda_away) implicites des cotes.

    Méthode : moindres carrés entre les probabilités du modèle Poisson+Dixon-Coles et les
    probabilités sans marge du bookmaker (1, X, 2 et P(Over) de chaque ligne complète).
    Identifiabilité : le 1X2 complet est OBLIGATOIRE (il fixe l'écart et, via le nul, le
    total). Les lignes Over/Under complètes contraignent le total. Over/Under seul ne
    sépare pas les deux équipes → statut « insufficient ».
    La double chance n'est pas utilisée (marché dérivé du 1X2).
    """
    f = fair_1x2(odds)
    if f is None:
        return {"status": "insufficient", "reason": "cotes 1X2 incomplètes : impossible d'identifier les deux lambdas",
                "home": None, "away": None, "fit_error": None, "markets_used": []}
    lines = {ln: fair_ou(odds, ln) for ln in config.OU_LINES}
    lines = {ln: v for ln, v in lines.items() if v}
    used = ["1X2"] + [f"O/U {ln}" for ln in lines]

    def loss(p):
        pen = 0.0
        q = []
        for v in p:
            lo, hi = math.log(LAM_LO), math.log(LAM_HI)
            pen += (max(0.0, lo - v) + max(0.0, v - hi)) ** 2 * 100
            q.append(min(max(v, lo), hi))
        lh, la = math.exp(q[0]), math.exp(q[1])
        try:
            m = score_matrix(lh, la, rho, max_goals=16)["matrix"]
        except ValueError:
            return 1e6
        o = outcome_probs(m)
        e = (o["1"] - f["1"]) ** 2 + (o["X"] - f["X"]) ** 2 + (o["2"] - f["2"]) ** 2
        for ln, v in lines.items():
            e += (over_prob(m, ln) - v["over"]) ** 2
        return e + pen

    total0 = 2.6
    share = min(0.8, max(0.2, 0.5 + 0.5 * (f["1"] - f["2"])))
    x0 = [math.log(total0 * share), math.log(total0 * (1 - share))]
    best, _ = nelder_mead(loss, x0)
    lh, la = math.exp(best[0]), math.exp(best[1])
    lh, la = min(max(lh, LAM_LO), LAM_HI), min(max(la, LAM_LO), LAM_HI)
    m = score_matrix(lh, la, rho, max_goals=16)["matrix"]
    o = outcome_probs(m)
    errs = [abs(o["1"] - f["1"]), abs(o["X"] - f["X"]), abs(o["2"] - f["2"])]
    errs += [abs(over_prob(m, ln) - v["over"]) for ln, v in lines.items()]
    fit = max(errs)
    res = {"status": "ok", "reason": None, "home": lh, "away": la, "fit_error": fit, "markets_used": used}
    if fit > 0.02:
        res["status"] = "ok_incoherent"
        res["reason"] = "Les marchés saisis sont difficiles à concilier (écart d'ajustement > 2 points) : lambdas bookmaker peu fiables."
    return res
