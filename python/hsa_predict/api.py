"""Routeur indépendant du framework : handle(method, path, query, body, headers) -> (status, json).

FastAPI (main.py) et le serveur de développement (dev_server.py) délèguent tous deux ici,
ce qui permet de tester les contrats JSON sans FastAPI.

Contrats : voir docs/API.md.
"""
import hmac
import re

from . import config, service
from .db import Database
from .leagues import LEAGUES
from .validation import ValidationError, clean_actual_result, clean_telegram_id


def _err(status, code, details=None):
    return status, {"ok": False, "error": {"code": code, "details": details or []}}


def _tid(query, body=None):
    raw = (query or {}).get("telegram_id")
    if raw is None and isinstance(body, dict):
        raw = body.get("telegram_id")
    return clean_telegram_id(raw)


class Api:
    def __init__(self, db=None, groq_transport=None):
        self.db = db or Database()
        self.groq_transport = groq_transport

    def handle(self, method, path, query=None, body=None, headers=None):
        query = query or {}
        headers = {k.lower(): v for k, v in (headers or {}).items()}
        token = config.env("INTERNAL_API_TOKEN")
        if token and path != "/health" and not hmac.compare_digest(headers.get("x-internal-token", ""), token):
            return _err(401, "unauthorized")
        try:
            return self._route(method.upper(), path.rstrip("/") or "/", query, body)
        except ValidationError as e:
            status = 422
            return _err(status, e.code, e.errors)
        except Exception as e:  # jamais de détails internes ni de secrets vers le client
            return _err(500, "internal_error", [type(e).__name__])

    def _route(self, method, path, query, body):
        db = self.db
        if method == "GET" and path == "/health":
            return 200, {"ok": True, "service": "hsa-predict-engine"}
        if method == "GET" and path == "/leagues":
            return 200, {"ok": True, "leagues": {k: {"name": v["name"], "rho": v["rho"]} for k, v in LEAGUES.items()}}
        if method == "POST" and path == "/predict":
            return 200, service.predict(body, db=db, groq_transport=self.groq_transport)
        if method == "GET" and path == "/history":
            tid = _tid(query)
            return 200, {"ok": True, **db.list_predictions(tid, query.get("page", 1), query.get("page_size", 5))}
        if method == "DELETE" and path == "/history":
            return 200, {"ok": True, "deleted": db.delete_history(_tid(query))}
        m = re.fullmatch(r"/history/(\d+)", path)
        if m and method == "GET":
            d = db.get_prediction(_tid(query), int(m.group(1)))
            return (200, {"ok": True, **d}) if d else _err(404, "not_found")
        m = re.fullmatch(r"/history/(\d+)/result", path)
        if m and method == "POST":
            hg, ag = clean_actual_result(body)
            tid = _tid(query, body)
            return (200, {"ok": True, "saved": f"{hg}-{ag}"}) if db.set_actual(tid, int(m.group(1)), hg, ag) else _err(404, "not_found")
        if method == "GET" and path == "/stats":
            return 200, {"ok": True, **db.stats(_tid(query))}
        m = re.fullmatch(r"/sessions/(\d+)", path)
        if m:
            tid = clean_telegram_id(m.group(1))
            if method == "GET":
                s = db.get_session(tid)
                return (200, {"ok": True, **s}) if s else _err(404, "not_found")
            if method == "PUT":
                if not isinstance(body, dict):
                    raise ValidationError("corps JSON : objet attendu")
                if len(str(body)) > 200_000:
                    raise ValidationError("session trop volumineuse")
                db.put_session(tid, body)
                return 200, {"ok": True}
            if method == "DELETE":
                db.delete_session(tid)
                return 200, {"ok": True}
        if method == "POST" and path == "/maintenance/purge":
            return 200, {"ok": True, **db.purge()}
        return _err(404, "route_not_found")
