import json
import unittest

from hsa_predict import groq_client, stats_model, service
from hsa_predict.validation import ValidationError, clean_team_stats
from .helpers import team, match, payload


class TestStats(unittest.TestCase):
    def test_symmetric_average_teams_give_league_ratio(self):
        avg = [match(1, 1)] * 6
        t = team(last6=avg, home5=(7, 7, 5), away5=(6, 6, 5))
        r = stats_model.compute_stat_lambdas(t, t)
        self.assertGreater(r["home"], r["away"])                      # avantage du terrain via moyennes de ligue
        self.assertAlmostEqual(r["home"] / r["away"], 1.45 / 1.15, delta=0.3)

    def test_strong_attack_raises_lambda(self):
        weak = team(last6=[match(0, 1)] * 6, home5=(2, 6, 5), away5=(2, 7, 5))
        strong = team(last6=[match(3, 0)] * 6, home5=(14, 2, 5), away5=(12, 3, 5))
        mid = team()
        self.assertGreater(stats_model.compute_stat_lambdas(strong, mid)["home"],
                           stats_model.compute_stat_lambdas(weak, mid)["home"])
        self.assertLess(stats_model.compute_stat_lambdas(mid, strong)["home"],
                        stats_model.compute_stat_lambdas(mid, weak)["home"])   # défense adverse

    def test_missing_xg_stay_missing_and_lower_confidence(self):
        with_xg = team(last6=[match(2, 1, 1.8, 0.9)] * 6)
        without = team(last6=[match(2, 1)] * 6)
        a = stats_model.compute_stat_lambdas(with_xg, with_xg)
        b = stats_model.compute_stat_lambdas(without, without)
        self.assertGreater(a["confidence_score"], b["confidence_score"])
        self.assertTrue(any("xG absents" in m for m in b["missing"]))
        self.assertFalse(any("xG absents" in m for m in a["missing"]))

    def test_xg_blend_changes_lambda_only_when_present(self):
        goals = team(last6=[match(1, 1, None, None)] * 6)
        xg_high = team(last6=[match(1, 1, 3.0, 0.2)] * 6)
        self.assertGreater(stats_model.compute_stat_lambdas(xg_high, goals)["home"],
                           stats_model.compute_stat_lambdas(goals, goals)["home"])

    def test_no_venue_data_low_confidence_not_fabricated(self):
        t = team(home5=None, away5=None)
        r = stats_model.compute_stat_lambdas(t, t)
        self.assertEqual(r["components_used"], {"form": True, "venue": False, "other_venue": False})
        self.assertEqual(r["confidence"], "low")

    def test_insufficient_data(self):
        with self.assertRaises(ValidationError) as cm:
            clean_team_stats({"last6": [match(1, 0), match(2, 2)], "home5": None, "away5": None}, "x")
        self.assertEqual(cm.exception.code, "insufficient_data")

    def test_bounds_validation(self):
        bad = team(last6=[match(99, 0)] * 6)
        with self.assertRaises(ValidationError):
            clean_team_stats(bad, "x")
        with self.assertRaises(ValidationError):
            clean_team_stats({"last6": [match(1, 1)] * 6, "home5": {"gf": 99, "ga": 0, "matches": 5}, "away5": None}, "x")


class TestGroq(unittest.TestCase):
    def _call(self, reply, ctx=None):
        ctx = ctx or {"injuries": "Attaquant titulaire absent", "form": None, "motivation": None, "weather": None}
        return groq_client.propose_adjustment("Ligue 1", "A", "B", 1.5, 1.2, ctx,
                                              transport=lambda m, k: reply, api_key="test")

    def good(self, **kw):
        d = {"delta_home": -0.2, "delta_away": 0.1, "justification": "Absence signalée.",
             "facts_provided": ["attaquant absent"], "hypotheses": [], "uncertainty": "medium"}
        d.update(kw)
        return json.dumps(d)

    def test_valid_adjustment_applied(self):
        r = self._call(self.good())
        self.assertEqual(r["status"], "applied")
        self.assertEqual((r["delta_home"], r["delta_away"]), (-0.2, 0.1))

    def test_limit_is_0_4_inclusive_and_out_of_limits_rejected(self):
        self.assertEqual(self._call(self.good(delta_home=0.4, delta_away=-0.4))["status"], "applied")
        for bad in (0.41, -0.41, 2.0):
            r = self._call(self.good(delta_home=bad))
            self.assertEqual(r["status"], "rejected_invalid")
            self.assertEqual(r["delta_home"], 0.0)

    def test_malformed_rejected(self):
        for reply in (self.good(delta_home="beaucoup"), self.good(justification=""), self.good(uncertainty="???"),
                      "pas du json", json.dumps([1, 2])):
            self.assertIn(self._call(reply)["status"], ("rejected_invalid", "unavailable_error"))

    def test_no_context_no_forced_adjustment(self):
        called = []
        r = groq_client.propose_adjustment("L", "A", "B", 1.5, 1.2, {k: None for k in ("injuries", "form", "motivation", "weather")},
                                           transport=lambda m, k: called.append(1) or "{}", api_key="x")
        self.assertEqual(r["status"], "skipped_no_context")
        self.assertEqual(called, [])

    def test_no_key_no_groq(self):
        r = groq_client.propose_adjustment("L", "A", "B", 1.5, 1.2, {"injuries": "x", "form": None, "motivation": None, "weather": None},
                                           api_key="")
        self.assertEqual(r["status"], "unavailable_no_key")

    def test_transport_error_is_contained_and_no_key_leaked(self):
        def boom(m, k):
            raise TimeoutError("secret-key-123")
        r = groq_client.propose_adjustment("L", "A", "B", 1.5, 1.2, {"injuries": "x", "form": None, "motivation": None, "weather": None},
                                           transport=boom, api_key="secret-key-123")
        self.assertEqual(r["status"], "unavailable_error")
        self.assertNotIn("secret-key-123", json.dumps(r))

    def test_service_works_without_groq_and_with_groq(self):
        p = payload(context={"injuries": "x", "form": None, "motivation": None, "weather": None})
        without = service.predict(p, groq_transport=None, groq_key="")
        self.assertEqual(without["groq"]["status"], "unavailable_no_key")
        self.assertEqual(without["lambdas"]["adjusted"], without["lambdas"]["statistical"])
        r = service.predict(p, groq_transport=lambda m, k: self.good(delta_home=-0.3, delta_away=0.3), groq_key="t")
        self.assertAlmostEqual(r["lambdas"]["adjusted"]["home"], r["lambdas"]["statistical"]["home"] - 0.3, places=5)
        self.assertAlmostEqual(r["lambdas"]["adjusted"]["away"], r["lambdas"]["statistical"]["away"] + 0.3, places=5)
        # le bookmaker n'est jamais modifié par Groq
        self.assertEqual(r["lambdas"]["bookmaker"]["home"], without["lambdas"]["bookmaker"]["home"])


class TestService(unittest.TestCase):
    def test_result_contract(self):
        r = service.predict(payload(), groq_key="")
        self.assertEqual(len(r["top3"]), 3)
        self.assertAlmostEqual(sum(r["p1x2"].values()), 1.0, places=5)
        self.assertEqual(r["rho"]["status"], "valeur_initiale_projet")
        self.assertEqual(r["rho"]["value"], -0.10)
        self.assertIn("estimations probabilistes", r["disclaimer"])
        self.assertTrue(all(row["market"] != "SCORE" for row in r["value"]["markets"]))

    def test_uncalibrated_leagues_use_neutral_and_say_so(self):
        for lg in ("bundesliga", "serie_a"):
            r = service.predict(payload(league=lg), groq_key="")
            self.assertEqual(r["rho"]["value"], 0.0)
            self.assertEqual(r["rho"]["status"], "non_calibre_neutre")

    def test_insufficient_bookmaker_data_flagged(self):
        r = service.predict(payload(odds={"O2.5": 1.9, "U2.5": 1.95}), groq_key="")
        self.assertEqual(r["lambdas"]["bookmaker"]["status"], "insufficient")
        self.assertIsNone(r["lambdas"]["bookmaker"]["home"])
        self.assertIsNone(r["bookmaker_top3"])
        # O/U complet (2.5) : VALUE évaluable ; le 1X2 absent n'invente rien
        self.assertTrue(all(row["market"] == "OU" for row in r["value"]["markets"]))

    def test_large_gap_with_market_warns(self):
        # marché très « bas en buts » vs statistiques moyennes : alerte de vérification des données
        from .helpers import synth_odds
        keep = ("1", "X", "2", "O1.5", "U1.5", "O2.5", "U2.5")
        low = {k: v for k, v in synth_odds(0.7, 0.5, -0.1).items() if k in keep}
        r = service.predict(payload(odds=low), groq_key="")
        self.assertTrue(any("Écart important avec le marché" in w for w in r["data_quality"]["warnings"]))
        ok = service.predict(payload(odds=synth_odds(1.45, 0.95, -0.1)), groq_key="")
        self.assertFalse(any("Écart important" in w for w in ok["data_quality"]["warnings"]))
        self.assertNotIn("valeur_initiale_projet", " ".join(ok["explanation"]))

    def test_validation_errors(self):
        for bad in (payload(league="foo"), payload(away_team="Alpha"), payload(odds={"1": 0.9}),
                    payload(odds={"ZZ": 2.0}), payload(telegram_id="x")):
            with self.assertRaises(ValidationError):
                service.predict(bad, groq_key="")


if __name__ == "__main__":
    unittest.main()
