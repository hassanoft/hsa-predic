"""Validation stricte des entrées de /predict et des résultats réels."""
import math

from . import config
from .leagues import LEAGUES
from .odds import MARKET_KEYS, to_odd


class ValidationError(Exception):
    def __init__(self, errors, code="validation_error"):
        self.errors = errors if isinstance(errors, list) else [errors]
        self.code = code
        super().__init__("; ".join(self.errors))


def _num(v, label, lo, hi, integer=False):
    if isinstance(v, bool):
        raise ValueError(f"{label} : valeur invalide")
    if isinstance(v, str):
        v = v.strip().replace(",", ".")
        try:
            v = float(v)
        except ValueError:
            raise ValueError(f"{label} : non numérique")
    if not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError(f"{label} : non numérique")
    if integer:
        if float(v) != int(v):
            raise ValueError(f"{label} : doit être un entier")
        v = int(v)
    if v < lo or v > hi:
        raise ValueError(f"{label} : doit être entre {lo} et {hi}")
    return v


def clean_odds(odds):
    errs, out = [], {k: None for k in MARKET_KEYS}
    if not isinstance(odds, dict):
        raise ValidationError("odds : objet attendu")
    for k, v in odds.items():
        if k not in MARKET_KEYS:
            errs.append(f"odds : marché inconnu « {k} »")
            continue
        if v is None:
            continue
        try:
            out[k] = to_odd(v)
        except ValueError as e:
            errs.append(f"odds[{k}] : {e}")
    if errs:
        raise ValidationError(errs)
    return out


def clean_team_stats(ts, label):
    errs = []
    if not isinstance(ts, dict):
        raise ValidationError(f"{label} : objet attendu")
    last6 = []
    raw6 = ts.get("last6")
    if not isinstance(raw6, list) or not (1 <= len(raw6) <= 6):
        raise ValidationError(f"{label}.last6 : liste de 1 à 6 matchs attendue")
    for i, m in enumerate(raw6, 1):
        try:
            if not isinstance(m, dict):
                raise ValueError("objet attendu")
            gf = _num(m.get("gf"), f"{label}.last6[{i}].gf", 0, 15, integer=True)
            ga = _num(m.get("ga"), f"{label}.last6[{i}].ga", 0, 15, integer=True)
            xf, xa = m.get("xg_for"), m.get("xg_against")
            xf = None if xf is None else _num(xf, f"{label}.last6[{i}].xg_for", 0, 8)
            xa = None if xa is None else _num(xa, f"{label}.last6[{i}].xg_against", 0, 8)
            last6.append({"gf": gf, "ga": ga, "xg_for": xf, "xg_against": xa})
        except ValueError as e:
            errs.append(str(e))
    venues = {}
    for key in ("home5", "away5"):
        v = ts.get(key)
        if v is None:
            venues[key] = None
            continue
        try:
            if not isinstance(v, dict):
                raise ValueError(f"{label}.{key} : objet attendu")
            n = _num(v.get("matches"), f"{label}.{key}.matches", 0, 5, integer=True)
            if n == 0:
                venues[key] = None
                continue
            gf = _num(v.get("gf"), f"{label}.{key}.gf", 0, 12 * n, integer=True)
            ga = _num(v.get("ga"), f"{label}.{key}.ga", 0, 12 * n, integer=True)
            venues[key] = {"gf": gf, "ga": ga, "matches": n}
        except ValueError as e:
            errs.append(str(e))
    if errs:
        raise ValidationError(errs)
    if len(last6) < 3:
        raise ValidationError(f"{label} : au moins 3 scores récents sont nécessaires", code="insufficient_data")
    return {"last6": last6, "home5": venues["home5"], "away5": venues["away5"]}


CONTEXT_KEYS = ("injuries", "form", "motivation", "weather")


def clean_context(ctx):
    if ctx is None:
        ctx = {}
    if not isinstance(ctx, dict):
        raise ValidationError("context : objet attendu")
    out = {}
    for k in CONTEXT_KEYS:
        v = ctx.get(k)
        if v is None:
            out[k] = None
            continue
        if not isinstance(v, str):
            raise ValidationError(f"context.{k} : texte attendu")
        v = " ".join(v.split())[:500]
        out[k] = v or None
    return out


def clean_telegram_id(v):
    try:
        return _num(v, "telegram_id", 1, 10**15, integer=True)
    except ValueError as e:
        raise ValidationError(str(e))


def clean_payload(p):
    if not isinstance(p, dict):
        raise ValidationError("corps JSON : objet attendu")
    errs = []
    tid = clean_telegram_id(p.get("telegram_id"))
    league = p.get("league")
    if league not in LEAGUES:
        errs.append("league : championnat inconnu")
    names = []
    for k in ("home_team", "away_team"):
        v = p.get(k)
        if not isinstance(v, str) or not v.strip() or len(v) > 60:
            errs.append(f"{k} : nom d'équipe invalide")
        names.append((v or "").strip())
    if not errs and names[0].lower() == names[1].lower():
        errs.append("les deux équipes doivent être différentes")
    if errs:
        raise ValidationError(errs)
    odds = clean_odds(p.get("odds") or {})
    hs = clean_team_stats(p.get("home_stats"), "home_stats")
    as_ = clean_team_stats(p.get("away_stats"), "away_stats")
    ctx = clean_context(p.get("context"))
    return {"telegram_id": tid, "league": league, "home_team": names[0], "away_team": names[1],
            "odds": odds, "home_stats": hs, "away_stats": as_, "context": ctx}


def clean_actual_result(body):
    if not isinstance(body, dict):
        raise ValidationError("corps JSON : objet attendu")
    try:
        h = _num(body.get("home_goals"), "home_goals", 0, 20, integer=True)
        a = _num(body.get("away_goals"), "away_goals", 0, 20, integer=True)
    except ValueError as e:
        raise ValidationError(str(e))
    return h, a
