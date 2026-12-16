"""SQLite locale : historique (90 jours), statistiques personnelles, sessions du bot.

Toutes les requêtes sont paramétrées ET filtrées par telegram_id (isolation stricte).
"""
import json
import os
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from . import config
from .value import selection_won

SCHEMA = """
CREATE TABLE IF NOT EXISTS predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  league TEXT NOT NULL,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  inputs_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  top1 TEXT,
  top3_json TEXT NOT NULL,
  value_json TEXT NOT NULL,
  has_value INTEGER NOT NULL DEFAULT 0,
  actual_home INTEGER,
  actual_away INTEGER,
  evaluated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pred_user ON predictions (telegram_id, created_at DESC);
CREATE TABLE IF NOT EXISTS sessions (
  telegram_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"""


def iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def utcnow():
    return datetime.now(timezone.utc)


class Database:
    def __init__(self, path=None):
        self.path = path or config.db_path()
        d = os.path.dirname(self.path)
        if d:
            os.makedirs(d, exist_ok=True)
        with self.conn() as c:
            c.executescript(SCHEMA)

    @contextmanager
    def conn(self):
        c = sqlite3.connect(self.path, timeout=10)
        c.row_factory = sqlite3.Row
        try:
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("PRAGMA busy_timeout=10000")
            yield c
            c.commit()
        finally:
            c.close()

    # --- prédictions ----------------------------------------------------
    def save_prediction(self, tid, inputs, result, now=None):
        now = now or utcnow()
        top3 = [t["score"] for t in result["top3"]]
        sel = [{"market": r["market"], "selection": r["selection"], "line": r["line"], "label": r["label"]}
               for r in result["value"]["detected"]]
        with self.conn() as c:
            cur = c.execute(
                "INSERT INTO predictions (telegram_id, created_at, league, home_team, away_team, inputs_json,"
                " result_json, top1, top3_json, value_json, has_value) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (tid, iso(now), inputs["league"], inputs["home_team"], inputs["away_team"],
                 json.dumps(inputs, ensure_ascii=False), json.dumps(result, ensure_ascii=False),
                 result["top_score"]["score"], json.dumps(top3), json.dumps(sel, ensure_ascii=False), 1 if sel else 0))
            return cur.lastrowid

    @staticmethod
    def _summary(r):
        actual = None if r["actual_home"] is None else f"{r['actual_home']}-{r['actual_away']}"
        res = json.loads(r["result_json"])
        return {"id": r["id"], "created_at": r["created_at"], "league": r["league"],
                "league_name": res.get("league_name"), "home_team": r["home_team"], "away_team": r["away_team"],
                "top_score": r["top1"], "top3": json.loads(r["top3_json"]), "has_value": bool(r["has_value"]),
                "status": "evaluee" if actual else "en_attente", "actual": actual}

    def list_predictions(self, tid, page=1, page_size=5):
        page = max(1, int(page))
        page_size = min(max(1, int(page_size)), 20)
        with self.conn() as c:
            total = c.execute("SELECT COUNT(*) FROM predictions WHERE telegram_id=?", (tid,)).fetchone()[0]
            rows = c.execute("SELECT * FROM predictions WHERE telegram_id=? ORDER BY created_at DESC, id DESC"
                             " LIMIT ? OFFSET ?", (tid, page_size, (page - 1) * page_size)).fetchall()
        pages = max(1, -(-total // page_size))
        return {"items": [self._summary(r) for r in rows], "page": page, "page_size": page_size,
                "total": total, "total_pages": pages}

    def get_prediction(self, tid, pid):
        with self.conn() as c:
            r = c.execute("SELECT * FROM predictions WHERE telegram_id=? AND id=?", (tid, pid)).fetchone()
        if not r:
            return None
        d = self._summary(r)
        d["result"] = json.loads(r["result_json"])
        d["value_selections"] = json.loads(r["value_json"])
        return d

    def set_actual(self, tid, pid, hg, ag, now=None):
        now = now or utcnow()
        with self.conn() as c:
            cur = c.execute("UPDATE predictions SET actual_home=?, actual_away=?, evaluated_at=?"
                            " WHERE telegram_id=? AND id=?", (hg, ag, iso(now), tid, pid))
            return cur.rowcount == 1

    def delete_history(self, tid):
        with self.conn() as c:
            return c.execute("DELETE FROM predictions WHERE telegram_id=?", (tid,)).rowcount

    # --- statistiques personnelles ---------------------------------------
    def stats(self, tid):
        with self.conn() as c:
            rows = c.execute("SELECT top1, top3_json, value_json, actual_home, actual_away"
                             " FROM predictions WHERE telegram_id=?", (tid,)).fetchall()
        total = len(rows)
        ev = [r for r in rows if r["actual_home"] is not None]
        top1 = top3 = 0
        v_detected = v_eval = v_hit = 0
        for r in rows:
            sels = json.loads(r["value_json"])
            v_detected += len(sels)
            if r["actual_home"] is None:
                continue
            real = f"{r['actual_home']}-{r['actual_away']}"
            top1 += 1 if r["top1"] == real else 0
            top3 += 1 if real in json.loads(r["top3_json"]) else 0
            for s in sels:
                v_eval += 1
                v_hit += 1 if selection_won(s, r["actual_home"], r["actual_away"]) else 0

        def rate(a, b):
            return None if b == 0 else a / b

        return {"total": total, "evaluated": len(ev), "not_evaluated": total - len(ev),
                "top1_hits": top1, "top1_rate": rate(top1, len(ev)),
                "top3_hits": top3, "top3_rate": rate(top3, len(ev)),
                "value_detected": v_detected, "value_evaluated": v_eval, "value_hits": v_hit,
                "value_hit_rate": rate(v_hit, v_eval),
                "value_definition": ("Unité = une sélection VALUE (ex. Over 2.5). « Bilan » = sélections VALUE réalisées / "
                                     "sélections VALUE évaluées. Ce n'est PAS un ROI : aucune mise ni cote réellement jouée n'est enregistrée."),
                "roi": None}

    # --- sessions du bot ---------------------------------------------------
    def get_session(self, tid):
        with self.conn() as c:
            r = c.execute("SELECT data, updated_at FROM sessions WHERE telegram_id=?", (tid,)).fetchone()
        return None if not r else {"data": json.loads(r["data"]), "updated_at": r["updated_at"]}

    def put_session(self, tid, data, now=None):
        now = now or utcnow()
        with self.conn() as c:
            c.execute("INSERT INTO sessions (telegram_id, data, updated_at) VALUES (?,?,?)"
                      " ON CONFLICT(telegram_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at",
                      (tid, json.dumps(data, ensure_ascii=False), iso(now)))

    def delete_session(self, tid):
        with self.conn() as c:
            c.execute("DELETE FROM sessions WHERE telegram_id=?", (tid,))

    # --- maintenance -------------------------------------------------------
    def purge(self, now=None, retention_days=config.RETENTION_DAYS):
        now = now or utcnow()
        cut = iso(now - timedelta(days=retention_days))
        scut = iso(now - timedelta(hours=config.SESSION_MAX_AGE_HOURS))
        with self.conn() as c:
            p = c.execute("DELETE FROM predictions WHERE created_at < ?", (cut,)).rowcount
            s = c.execute("DELETE FROM sessions WHERE updated_at < ?", (scut,)).rowcount
        return {"predictions_deleted": p, "sessions_deleted": s}

    def backup(self, directory=None, keep=config.BACKUP_KEEP):
        directory = directory or config.backup_dir()
        os.makedirs(directory, exist_ok=True)
        name = datetime.now(timezone.utc).strftime("hsa_predict_%Y%m%d_%H%M%S_%f.sqlite3")
        dest = os.path.join(directory, name)
        src = sqlite3.connect(self.path)
        dst = sqlite3.connect(dest)
        try:
            src.backup(dst)   # copie cohérente même pendant l'activité
        finally:
            dst.close()
            src.close()
        files = sorted(f for f in os.listdir(directory) if f.startswith("hsa_predict_") and f.endswith(".sqlite3"))
        for old in files[:-keep]:
            os.remove(os.path.join(directory, old))
        return dest
