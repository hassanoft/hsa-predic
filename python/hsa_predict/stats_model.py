"""Lambdas issus des statistiques (indépendants du bookmaker).

Principe (voir docs/MODELE.md) :
  lambda_home = home_avg * Att(dom) * Def(ext)
  lambda_away = away_avg * Att(ext) * Def(dom)
où Att/Def sont des forces RELATIVES (1 = moyenne de ligue), obtenues par mélange convexe de
trois sources, chacune rétrécie vers 1 selon son nombre de matchs :
  - forme : 6 derniers matchs, pondérés par ancienneté, mêlés aux xG quand ils existent ;
  - lieu : 5 derniers matchs dans le lieu du match à venir ;
  - autre lieu : 5 derniers matchs dans l'autre lieu (force générale).
Les sources se recoupent : on les MÉLANGE, on ne les additionne jamais.
"""
from . import config


def _kish_n(weights):
    s = sum(weights)
    return s * s / sum(w * w for w in weights)


def team_form(last6):
    """Buts marqués/encaissés pondérés (récent d'abord) + mélange avec les xG disponibles."""
    n = len(last6)
    w = [config.FORM_DECAY ** i for i in range(n)]
    sw = sum(w)
    gf = sum(wi * m["gf"] for wi, m in zip(w, last6)) / sw
    ga = sum(wi * m["ga"] for wi, m in zip(w, last6)) / sw

    def xg_part(key):
        idx = [i for i, m in enumerate(last6) if m[key] is not None]
        if not idx:
            return None, 0.0
        sx = sum(w[i] for i in idx)
        return sum(w[i] * last6[i][key] for i in idx) / sx, len(idx) / n

    xf, cf = xg_part("xg_for")
    xa, ca = xg_part("xg_against")
    af = config.XG_MAX_WEIGHT * cf
    aa = config.XG_MAX_WEIGHT * ca
    scored = gf if xf is None else (1 - af) * gf + af * xf
    conceded = ga if xa is None else (1 - aa) * ga + aa * xa
    return {"scored": scored, "conceded": conceded, "n_eff": _kish_n(w),
            "xg_cov_for": cf, "xg_cov_against": ca}


def _shrink(rel, n):
    k = config.SHRINK_K
    return (n * rel + k * 1.0) / (n + k)


def _blend(parts):
    """parts : liste (poids, valeur). Renormalise sur les sources disponibles."""
    tw = sum(w for w, _ in parts)
    return sum(w * v for w, v in parts) / tw


def compute_stat_lambdas(home, away, league_avgs=None):
    """home/away : stats nettoyées (validation.clean_team_stats)."""
    la_ = league_avgs or config.LEAGUE_GOAL_AVERAGES
    ha, aa = la_["home_avg"], la_["away_avg"]
    mu = (ha + aa) / 2.0
    W = config.STAT_WEIGHTS
    hf, af = team_form(home["last6"]), team_form(away["last6"])

    att_h, def_a, att_a, def_h = [], [], [], []   # listes (poids, relatif rétréci)
    used = {"form": True, "venue": False, "other_venue": False}

    # forme (tous lieux, référence mu)
    att_h.append((W["form"], _shrink(hf["scored"] / mu, hf["n_eff"])))
    def_h.append((W["form"], _shrink(hf["conceded"] / mu, hf["n_eff"])))
    att_a.append((W["form"], _shrink(af["scored"] / mu, af["n_eff"])))
    def_a.append((W["form"], _shrink(af["conceded"] / mu, af["n_eff"])))

    def rate(v, key):
        return v[key] / v["matches"]

    # lieu du match : hôte à domicile, invité à l'extérieur
    h_home, a_away = home.get("home5"), away.get("away5")
    if h_home:
        att_h.append((W["venue"], _shrink(rate(h_home, "gf") / ha, h_home["matches"])))
        def_h.append((W["venue"], _shrink(rate(h_home, "ga") / aa, h_home["matches"])))
        used["venue"] = True
    if a_away:
        att_a.append((W["venue"], _shrink(rate(a_away, "gf") / aa, a_away["matches"])))
        def_a.append((W["venue"], _shrink(rate(a_away, "ga") / ha, a_away["matches"])))
        used["venue"] = True

    # autre lieu : hôte à l'extérieur, invité à domicile (force générale)
    h_away, a_home = home.get("away5"), away.get("home5")
    if h_away:
        att_h.append((W["other_venue"], _shrink(rate(h_away, "gf") / aa, h_away["matches"])))
        def_h.append((W["other_venue"], _shrink(rate(h_away, "ga") / ha, h_away["matches"])))
        used["other_venue"] = True
    if a_home:
        att_a.append((W["other_venue"], _shrink(rate(a_home, "gf") / ha, a_home["matches"])))
        def_a.append((W["other_venue"], _shrink(rate(a_home, "ga") / aa, a_home["matches"])))
        used["other_venue"] = True

    lam_h = ha * _blend(att_h) * _blend(def_a)
    lam_a = aa * _blend(att_a) * _blend(def_h)
    lo, hi = config.LAMBDA_MIN, config.LAMBDA_MAX
    clamped = not (lo <= lam_h <= hi and lo <= lam_a <= hi)
    lam_h, lam_a = min(max(lam_h, lo), hi), min(max(lam_a, lo), hi)

    missing, score = [], 1.0
    for side, ts, name in (("home", home, "domicile"), ("away", away, "extérieur")):
        n6 = len(ts["last6"])
        if n6 < 6:
            missing.append(f"{name} : {n6}/6 matchs récents"); score -= 0.05 * (6 - n6)
        nx = sum(1 for m in ts["last6"] if m["xg_for"] is not None and m["xg_against"] is not None)
        if nx < n6:
            missing.append(f"{name} : xG absents sur {n6 - nx}/{n6} matchs")
        if nx < n6 / 2:
            score -= 0.10
        for key, lab in (("home5", "5 derniers à domicile"), ("away5", "5 derniers à l'extérieur")):
            v = ts.get(key)
            if v is None:
                missing.append(f"{name} : {lab} indisponible"); score -= 0.15
            elif v["matches"] < 5:
                missing.append(f"{name} : {lab} sur {v['matches']} matchs seulement"); score -= 0.05
    if clamped:
        missing.append("lambdas ramenés dans les bornes de sécurité du modèle")
        score -= 0.10
    level = "high" if score >= 0.85 else "medium" if score >= 0.6 else "low"
    return {"home": lam_h, "away": lam_a, "components_used": used, "confidence": level,
            "confidence_score": round(max(score, 0.0), 2), "missing": missing,
            "league_averages": {"home_avg": ha, "away_avg": aa, "status": la_["status"]}}
