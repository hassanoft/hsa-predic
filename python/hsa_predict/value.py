"""Filtre VALUE — comparaison STRICTE du même marché, probabilités bookmaker sans marge.

VALUE si  P_modèle > P_book_sans_marge + 0,03  (3 POINTS de pourcentage, comparaison stricte).
Jamais de VALUE « score exact » : aucune cote de score exact n'est collectée.
"""
from . import config
from .odds import fair_1x2, fair_ou, fair_double_chance

VALUE = "VALUE"
NO_VALUE = "AUCUNE_VALUE"
INSUFFICIENT = "DONNEES_INSUFFISANTES"


def edge_points(p_model, p_book):
    # arrondi : évite que 0.53-0.50 = 0.0300000000000003 déclenche à tort un « > 3 points »
    return round((p_model - p_book) * 100.0, 9)


def classify(p_model, p_book, threshold=config.VALUE_THRESHOLD_POINTS):
    e = edge_points(p_model, p_book)
    return e, (VALUE if e > threshold else NO_VALUE)


def _row(market, selection, label, odd, p_book, p_model, line=None):
    e, status = classify(p_model, p_book)
    return {"market": market, "selection": selection, "line": line, "label": label, "odds": odd,
            "bookmaker_prob": p_book, "model_prob": p_model, "edge_points": e,
            "threshold_points": config.VALUE_THRESHOLD_POINTS, "status": status, "reason": None}


def _unavailable(market, selection, label, reason, line=None):
    return {"market": market, "selection": selection, "line": line, "label": label, "odds": None,
            "bookmaker_prob": None, "model_prob": None, "edge_points": None,
            "threshold_points": config.VALUE_THRESHOLD_POINTS, "status": INSUFFICIENT, "reason": reason}


def analyze(odds, p1x2, dc, ou):
    """odds : cotes nettoyées ; p1x2/dc/ou : probabilités du MODÈLE final."""
    rows = []
    f = fair_1x2(odds)
    names = {"1": "Victoire domicile (1)", "X": "Match nul (X)", "2": "Victoire extérieur (2)"}
    for k in ("1", "X", "2"):
        if f:
            rows.append(_row("1X2", k, names[k], odds[k], f[k], p1x2[k]))
        elif odds.get(k) is not None:
            rows.append(_unavailable("1X2", k, names[k], "1X2 incomplet : retrait de marge impossible"))
    d = fair_double_chance(odds)
    for k in ("1X", "X2", "12"):
        lab = f"Double chance {k}"
        if d:
            rows.append(_row("DC", k, lab, odds[k], d[k], dc[k]))
        elif odds.get(k) is not None:
            rows.append(_unavailable("DC", k, lab, "double chance incomplète : retrait de marge impossible"))
    for ln in config.OU_LINES:
        fo = fair_ou(odds, ln)
        for side, key in (("over", f"O{ln}"), ("under", f"U{ln}")):
            lab = f"{'Over' if side == 'over' else 'Under'} {ln}"
            if fo:
                rows.append(_row("OU", side, lab, odds[key], fo[side], ou[str(ln)][side], line=ln))
            elif odds.get(key) is not None:
                rows.append(_unavailable("OU", side, lab, f"ligne {ln} : cote de l'autre côté manquante, marge non retirable", line=ln))
    return {"threshold_points": config.VALUE_THRESHOLD_POINTS, "markets": rows,
            "detected": [r for r in rows if r["status"] == VALUE],
            "none": [r for r in rows if r["status"] == NO_VALUE],
            "unavailable": [r for r in rows if r["status"] == INSUFFICIENT]}


def selection_won(sel, hg, ag):
    """sel : {'market','selection','line'} ; hg/ag : buts réels."""
    m, s = sel["market"], sel["selection"]
    if m == "1X2":
        return (s == "1" and hg > ag) or (s == "X" and hg == ag) or (s == "2" and hg < ag)
    if m == "DC":
        return (s == "1X" and hg >= ag) or (s == "X2" and hg <= ag) or (s == "12" and hg != ag)
    if m == "OU":
        tot = hg + ag
        return tot > sel["line"] if s == "over" else tot < sel["line"]
    return False
