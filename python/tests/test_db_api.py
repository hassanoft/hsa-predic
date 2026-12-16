import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

from hsa_predict import service
from hsa_predict.api import Api
from hsa_predict.db import Database
from .helpers import payload


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.db = Database(os.path.join(self.dir, "t.sqlite3"))
        self.api = Api(self.db)

    def predict(self, tid, **kw):
        return service.predict(payload(telegram_id=tid, **kw), db=self.db, groq_key="")


class TestDb(Base):
    def test_save_and_read(self):
        r = self.predict(1)
        d = self.db.get_prediction(1, r["prediction_id"])
        self.assertEqual(d["status"], "en_attente")
        self.assertEqual(d["top_score"], r["top_score"]["score"])
        self.assertEqual(d["result"]["lambdas"]["adjusted"], r["lambdas"]["adjusted"])

    def test_user_isolation(self):
        a = self.predict(1)
        b = self.predict(2)
        self.assertIsNone(self.db.get_prediction(2, a["prediction_id"]))
        self.assertIsNone(self.db.get_prediction(1, b["prediction_id"]))
        self.assertFalse(self.db.set_actual(2, a["prediction_id"], 1, 1))
        self.assertEqual(self.db.list_predictions(1)["total"], 1)
        self.assertEqual(self.db.stats(2)["total"], 1)
        self.db.delete_history(1)
        self.assertEqual(self.db.list_predictions(1)["total"], 0)
        self.assertEqual(self.db.list_predictions(2)["total"], 1)

    def test_pagination(self):
        for _ in range(7):
            self.predict(1)
        p1 = self.db.list_predictions(1, 1, 5)
        p2 = self.db.list_predictions(1, 2, 5)
        self.assertEqual((len(p1["items"]), len(p2["items"]), p1["total_pages"]), (5, 2, 2))
        self.assertTrue({i["id"] for i in p1["items"]}.isdisjoint({i["id"] for i in p2["items"]}))

    def test_purge_after_90_days(self):
        old = datetime.now(timezone.utc) - timedelta(days=91)
        recent = datetime.now(timezone.utc) - timedelta(days=89)
        r = service.predict(payload(telegram_id=1), groq_key="")
        self.db.save_prediction(1, payload(telegram_id=1) | {"league": "ligue_1", "home_team": "A", "away_team": "B"}, r, now=old)
        self.db.save_prediction(1, payload(telegram_id=1) | {"league": "ligue_1", "home_team": "A", "away_team": "B"}, r, now=recent)
        self.assertEqual(self.db.list_predictions(1)["total"], 2)
        out = self.db.purge()
        self.assertEqual(out["predictions_deleted"], 1)
        self.assertEqual(self.db.list_predictions(1)["total"], 1)

    def test_stats_only_count_evaluated(self):
        r1 = self.predict(1)
        self.predict(1)                       # non évalué : ne doit PAS compter comme un échec
        s = self.db.stats(1)
        self.assertEqual((s["total"], s["evaluated"], s["not_evaluated"]), (2, 0, 2))
        self.assertIsNone(s["top1_rate"])
        self.assertIsNone(s["roi"])
        hg, ag = r1["top_score"]["home"], r1["top_score"]["away"]
        self.db.set_actual(1, r1["prediction_id"], hg, ag)
        s = self.db.stats(1)
        self.assertEqual((s["evaluated"], s["top1_hits"], s["top3_hits"]), (1, 1, 1))
        self.assertEqual(s["top1_rate"], 1.0)

    def test_top3_exact_match_only(self):
        r = self.predict(1)
        top3 = {t["score"] for t in r["top3"]}
        outside = next(f"{x}-{y}" for x in range(8) for y in range(8) if f"{x}-{y}" not in top3)
        hg, ag = map(int, outside.split("-"))
        self.db.set_actual(1, r["prediction_id"], hg, ag)
        self.assertEqual(self.db.stats(1)["top3_hits"], 0)

    def test_value_stats_definition(self):
        r = self.predict(1, odds={"1": 4.5, "X": 3.4, "2": 1.8, "O2.5": 3.0, "U2.5": 1.5})
        n = len(r["value"]["detected"])
        s = self.db.stats(1)
        self.assertEqual((s["value_detected"], s["value_evaluated"]), (n, 0))
        self.db.set_actual(1, r["prediction_id"], 1, 0)
        s = self.db.stats(1)
        self.assertEqual(s["value_evaluated"], n)
        self.assertLessEqual(s["value_hits"], n)

    def test_session_roundtrip_survives_new_connection(self):
        self.db.put_session(5, {"step": "odds", "answers": {"odds.1": 2.0}})
        db2 = Database(self.db.path)       # « redémarrage » : nouvelle instance, même fichier
        self.assertEqual(db2.get_session(5)["data"]["answers"]["odds.1"], 2.0)
        self.assertIsNone(db2.get_session(6))
        db2.delete_session(5)
        self.assertIsNone(db2.get_session(5))

    def test_backup_rotation_and_restore(self):
        self.predict(1)
        d = os.path.join(self.dir, "bk")
        for _ in range(4):
            last = self.db.backup(d, keep=2)
        self.assertEqual(len(os.listdir(d)), 2)             # rotation : seules les 2 plus récentes restent
        restored = Database(last)                            # restauration = ouvrir la copie
        self.assertEqual(restored.list_predictions(1)["total"], 1)


class TestApi(Base):
    def test_predict_route_and_errors(self):
        st, r = self.api.handle("POST", "/predict", {}, payload())
        self.assertEqual(st, 200)
        self.assertIsInstance(r["prediction_id"], int)
        st, r = self.api.handle("POST", "/predict", {}, payload(league="nope"))
        self.assertEqual((st, r["error"]["code"]), (422, "validation_error"))
        st, r = self.api.handle("GET", "/inconnue", {}, None)
        self.assertEqual(st, 404)

    def test_history_result_flow_and_isolation(self):
        _, r = self.api.handle("POST", "/predict", {}, payload(telegram_id=10))
        pid = r["prediction_id"]
        st, _ = self.api.handle("GET", f"/history/{pid}", {"telegram_id": "11"})
        self.assertEqual(st, 404)
        st, _ = self.api.handle("POST", f"/history/{pid}/result", {}, {"telegram_id": 11, "home_goals": 1, "away_goals": 0})
        self.assertEqual(st, 404)
        st, _ = self.api.handle("POST", f"/history/{pid}/result", {}, {"telegram_id": 10, "home_goals": 1, "away_goals": 0})
        self.assertEqual(st, 200)
        st, d = self.api.handle("GET", f"/history/{pid}", {"telegram_id": "10"})
        self.assertEqual((d["status"], d["actual"]), ("evaluee", "1-0"))
        st, _ = self.api.handle("POST", f"/history/{pid}/result", {}, {"telegram_id": 10, "home_goals": -1, "away_goals": 0})
        self.assertEqual(st, 422)
        st, _ = self.api.handle("GET", "/history", {})
        self.assertEqual(st, 422)

    def test_sessions_routes(self):
        self.assertEqual(self.api.handle("GET", "/sessions/9")[0], 404)
        self.assertEqual(self.api.handle("PUT", "/sessions/9", {}, {"a": 1})[0], 200)
        self.assertEqual(self.api.handle("GET", "/sessions/9")[1]["data"], {"a": 1})
        self.assertEqual(self.api.handle("DELETE", "/sessions/9")[0], 200)

    def test_internal_token(self):
        os.environ["INTERNAL_API_TOKEN"] = "s3cret"
        try:
            self.assertEqual(self.api.handle("GET", "/stats", {"telegram_id": "1"})[0], 401)
            self.assertEqual(self.api.handle("GET", "/stats", {"telegram_id": "1"}, None, {"X-Internal-Token": "s3cret"})[0], 200)
            self.assertEqual(self.api.handle("GET", "/health")[0], 200)
        finally:
            del os.environ["INTERNAL_API_TOKEN"]

    def test_no_secret_in_error_responses(self):
        os.environ["GROQ_API_KEY"] = "gsk_SUPERSECRET"
        try:
            st, r = self.api.handle("POST", "/predict", {}, payload(league="nope"))
            self.assertNotIn("gsk_SUPERSECRET", str(r))
        finally:
            del os.environ["GROQ_API_KEY"]


if __name__ == "__main__":
    unittest.main()
