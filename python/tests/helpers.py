from hsa_predict import poisson


def match(gf, ga, xf=None, xa=None):
    return {"gf": gf, "ga": ga, "xg_for": xf, "xg_against": xa}


def team(last6=None, home5=(8, 4, 5), away5=(6, 5, 5)):
    last6 = last6 or [match(2, 1), match(1, 1), match(3, 0), match(0, 1), match(2, 2), match(1, 0)]
    v = lambda t: None if t is None else {"gf": t[0], "ga": t[1], "matches": t[2]}
    return {"last6": last6, "home5": v(home5), "away5": v(away5)}


def synth_odds(lh, la, rho, margin=0.06, ou=True):
    m = poisson.score_matrix(lh, la, rho)["matrix"]
    o = poisson.outcome_probs(m)
    d = {k: 1 / (o[k] * (1 + margin)) for k in ("1", "X", "2")}
    if ou:
        for ln in (0.5, 1.5, 2.5, 3.5):
            ov = poisson.over_prob(m, ln)
            d[f"O{ln}"] = 1 / (ov * (1 + margin))
            d[f"U{ln}"] = 1 / ((1 - ov) * (1 + margin))
    return d


def payload(**kw):
    p = {"telegram_id": 111, "league": "ligue_1", "home_team": "Alpha", "away_team": "Beta",
         "odds": {"1": 2.0, "X": 3.4, "2": 3.8, "O2.5": 1.9, "U2.5": 1.95},
         "home_stats": team(), "away_stats": team(home5=(7, 5, 5), away5=(4, 7, 5)),
         "context": {"injuries": None, "form": None, "motivation": None, "weather": None}}
    p.update(kw)
    return p
