"""Orchestration d'une prédiction (tout le calcul reste en Python)."""
from . import config, groq_client, odds as odds_mod, poisson, stats_model, value
from .leagues import LEAGUES, rho_for
from .validation import clean_payload, ValidationError

GAP_WARN_GOALS = 0.6   # écart de buts totaux modèle/marché au-delà duquel on alerte
RHO_LABELS = {"valeur_initiale_projet": "valeur initiale du projet, non calibrée",
              "non_calibre_neutre": "ligue non calibrée, valeur neutre"}

DISCLAIMER = ("Ces prédictions sont des estimations probabilistes, jamais des garanties. "
              "Une VALUE est un écart d'estimation, pas une promesse de gain.")


def _round(x, nd=6):
    return None if x is None else round(x, nd)


def predict(payload, db=None, groq_transport=None, groq_key=None):
    p = clean_payload(payload)
    lg = LEAGUES[p["league"]]
    rho, rho_status, rho_note = rho_for(p["league"])

    # 1) lambdas statistiques (indépendants du bookmaker)
    st = stats_model.compute_stat_lambdas(p["home_stats"], p["away_stats"])

    # 2) ajustement contextuel Groq (borné, validé, appliqué UNE fois par Python)
    adj = groq_client.propose_adjustment(lg["name"], p["home_team"], p["away_team"], st["home"], st["away"],
                                         p["context"], transport=groq_transport, api_key=groq_key)
    lam_h = max(config.LAMBDA_FLOOR_AFTER_ADJUST, st["home"] + adj["delta_home"])
    lam_a = max(config.LAMBDA_FLOOR_AFTER_ADJUST, st["away"] + adj["delta_away"])

    # 3) Poisson + Dixon-Coles avec les lambdas finaux
    grid = poisson.score_matrix(lam_h, lam_a, rho)
    m = grid["matrix"]
    p1x2 = poisson.outcome_probs(m)
    dc = poisson.double_chance(p1x2)
    ou = poisson.over_under(m)
    top = poisson.top_scores(m, 10)

    # 4) modèle bookmaker (séparé, jamais substitué silencieusement)
    bk = odds_mod.estimate_bookmaker_lambdas(p["odds"], rho)
    bk_top3 = None
    if bk["status"] in ("ok", "ok_incoherent"):
        bm = poisson.score_matrix(bk["home"], bk["away"], rho)["matrix"]
        bk_top3 = [{"score": t["score"], "prob": _round(t["prob"])} for t in poisson.top_scores(bm, 3)]

    # 5) VALUE : même marché, probabilités bookmaker sans marge, seuil 3 points
    val = value.analyze(p["odds"], p1x2, dc, ou)

    # 6) qualité des données
    missing = list(st["missing"])
    ignored = [k for k in odds_mod.MARKET_KEYS if p["odds"][k] is None]
    if ignored:
        missing.append("cotes ignorées : " + ", ".join(ignored))
    warnings = odds_mod.coherence_warnings(p["odds"])
    if rho_status == "non_calibre_neutre":
        warnings.append("RHO non calibré pour cette ligue : valeur neutre 0 (pas un paramètre appris).")
    if st["league_averages"]["status"] != "calibre":
        warnings.append("Moyennes de buts de ligue génériques (non calibrées par championnat).")
    if bk["status"] == "insufficient":
        warnings.append("Lambdas bookmaker non calculables : " + bk["reason"])
    elif bk["status"] == "ok_incoherent":
        warnings.append(bk["reason"])
    if adj["status"] in ("unavailable_no_key", "unavailable_error", "rejected_invalid"):
        warnings.append("Ajustement contextuel indisponible (" + adj["reason"] + ") : modèle statistique seul.")
    if bk["status"] in ("ok", "ok_incoherent"):
        gap_total = (lam_h + lam_a) - (bk["home"] + bk["away"])
        if abs(gap_total) > GAP_WARN_GOALS:
            warnings.append(f"Écart important avec le marché ({gap_total:+.2f} but au total) : vérifie les données saisies. "
                            "Une VALUE très élevée vient souvent d'une erreur de saisie ou d'un modèle incomplet, pas d'une vraie opportunité.")
    conf = st["confidence"]
    if bk["status"] == "insufficient" and conf == "high":
        conf = "medium"

    expl = [f"Buts attendus statistiques : {lg['name']} — {p['home_team']} {st['home']:.2f} / {p['away_team']} {st['away']:.2f}."]
    if adj["status"] == "applied":
        expl.append(f"Ajustement contextuel Groq : domicile {adj['delta_home']:+.2f}, extérieur {adj['delta_away']:+.2f} "
                    f"(incertitude {adj['uncertainty']}). {adj['justification']}")
    if bk["status"] in ("ok", "ok_incoherent"):
        gap = (lam_h + lam_a) - (bk["home"] + bk["away"])
        expl.append(f"Le bookmaker implique {bk['home']:.2f} / {bk['away']:.2f} buts ; le modèle final {lam_h:.2f} / {lam_a:.2f} "
                    f"(total {gap:+.2f} par rapport au marché).")
    expl.append(f"Dixon-Coles appliqué sur 0-0, 0-1, 1-0, 1-1 avec rho = {rho:+.2f} ({RHO_LABELS[rho_status]}).")

    result = {
        "ok": True, "prediction_id": None, "league": p["league"], "league_name": lg["name"],
        "home_team": p["home_team"], "away_team": p["away_team"],
        "top_score": {"score": top[0]["score"], "home": top[0]["home"], "away": top[0]["away"], "prob": _round(top[0]["prob"])},
        "top3": [{"score": t["score"], "prob": _round(t["prob"])} for t in top[:3]],
        "distribution_top10": [{"score": t["score"], "prob": _round(t["prob"])} for t in top],
        "p1x2": {k: _round(v) for k, v in p1x2.items()},
        "double_chance": {k: _round(v) for k, v in dc.items()},
        "over_under": {ln: {s: _round(v) for s, v in d.items()} for ln, d in ou.items()},
        "lambdas": {
            "statistical": {"home": _round(st["home"]), "away": _round(st["away"])},
            "bookmaker": {"status": bk["status"], "home": _round(bk["home"]), "away": _round(bk["away"]),
                          "fit_error": _round(bk["fit_error"]), "reason": bk["reason"], "markets_used": bk["markets_used"]},
            "adjusted": {"home": _round(lam_h), "away": _round(lam_a)},
        },
        "bookmaker_top3": bk_top3,
        "rho": {"value": rho, "status": rho_status, "note": rho_note},
        "grid": {"max_goals": grid["max_goals"], "omitted_mass": grid["omitted_mass"]},
        "groq": adj,
        "value": {**val, "markets": [_r(x) for x in val["markets"]], "detected": [_r(x) for x in val["detected"]],
                  "none": [_r(x) for x in val["none"]], "unavailable": [_r(x) for x in val["unavailable"]]},
        "data_quality": {"confidence": conf, "score": st["confidence_score"], "missing": missing, "warnings": warnings,
                         "components_used": st["components_used"]},
        "explanation": expl, "disclaimer": DISCLAIMER,
    }
    if db is not None:
        result["prediction_id"] = db.save_prediction(p["telegram_id"], p, result)
    return result


def _r(row):
    row = dict(row)
    for k in ("bookmaker_prob", "model_prob"):
        row[k] = _round(row[k])
    row["edge_points"] = _round(row["edge_points"], 3)
    return row
