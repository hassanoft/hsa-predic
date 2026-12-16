import unittest

from hsa_predict import odds, value
from .helpers import synth_odds


class TestOdds(unittest.TestCase):
    def test_to_odd(self):
        self.assertEqual(odds.to_odd("1,85"), 1.85)
        self.assertEqual(odds.to_odd(2), 2.0)
        for bad in (1.0, 0.5, "abc", None, True, float("inf"), 5000):
            with self.assertRaises(ValueError):
                odds.to_odd(bad)

    def test_margin_removal(self):
        probs, over = odds.normalize_complete([2.0, 3.5, 4.0])
        self.assertAlmostEqual(sum(probs), 1.0, places=12)
        self.assertAlmostEqual(over, 1 / 2 + 1 / 3.5 + 1 / 4 - 1, places=12)
        self.assertAlmostEqual(probs[0], 0.5 / (0.5 + 1 / 3.5 + 0.25), places=12)

    def test_double_chance_normalized_to_two(self):
        f = odds.fair_double_chance({"1X": 1.3, "X2": 1.9, "12": 1.4})
        self.assertAlmostEqual(f["1X"] + f["X2"] + f["12"], 2.0, places=12)
        self.assertIsNone(odds.fair_double_chance({"1X": 1.3, "X2": 1.9, "12": None}))

    def test_ou_needs_both_sides(self):
        self.assertIsNone(odds.fair_ou({"O2.5": 1.9}, 2.5))
        f = odds.fair_ou({"O2.5": 1.9, "U2.5": 1.95}, 2.5)
        self.assertAlmostEqual(f["over"] + f["under"], 1.0, places=12)

    def test_bookmaker_lambdas_recovered(self):
        for lh, la in [(1.6, 1.1), (2.3, 0.7), (0.9, 2.0)]:
            r = odds.estimate_bookmaker_lambdas(synth_odds(lh, la, -0.1), -0.1)
            self.assertEqual(r["status"], "ok")
            self.assertAlmostEqual(r["home"], lh, delta=0.02)
            self.assertAlmostEqual(r["away"], la, delta=0.02)
            r2 = odds.estimate_bookmaker_lambdas(synth_odds(lh, la, -0.1, ou=False), -0.1)
            self.assertAlmostEqual(r2["home"], lh, delta=0.05)

    def test_bookmaker_insufficient(self):
        r = odds.estimate_bookmaker_lambdas({"1": 2.0, "X": 3.4}, -0.1)
        self.assertEqual(r["status"], "insufficient")
        self.assertIsNone(r["home"])
        r = odds.estimate_bookmaker_lambdas({"O2.5": 1.9, "U2.5": 1.95}, -0.1)   # O/U seul : pas de séparation
        self.assertEqual(r["status"], "insufficient")

    def test_coherence_warnings(self):
        self.assertTrue(odds.coherence_warnings({"1": 1.5, "X": 3.0, "2": 2.5}))      # marge négative
        ok = synth_odds(1.6, 1.1, -0.1)
        self.assertEqual(odds.coherence_warnings(ok), [])


class TestValue(unittest.TestCase):
    def test_threshold_is_points_not_relative(self):
        self.assertEqual(value.classify(0.55, 0.50)[1], value.VALUE)        # +5 pts
        self.assertEqual(value.classify(0.52, 0.50)[1], value.NO_VALUE)     # +2 pts
        self.assertEqual(value.classify(0.5149, 0.50)[1], value.NO_VALUE)   # +1,49 pt (= +2,98 % relatif)

    def test_exactly_at_threshold_is_not_value(self):
        # 0.53 - 0.50 = 0.0300000000000003 en flottant : doit rester « pas de VALUE »
        e, s = value.classify(0.53, 0.50)
        self.assertEqual(e, 3.0)
        self.assertEqual(s, value.NO_VALUE)
        self.assertEqual(value.classify(0.5301, 0.50)[1], value.VALUE)      # juste au-dessus
        self.assertEqual(value.classify(0.5299, 0.50)[1], value.NO_VALUE)   # juste en dessous

    def _model(self):
        return ({"1": 0.5, "X": 0.25, "2": 0.25}, {"1X": 0.75, "X2": 0.5, "12": 0.75},
                {"2.5": {"over": 0.6, "under": 0.4}, "0.5": {"over": 0.9, "under": 0.1},
                 "1.5": {"over": 0.75, "under": 0.25}, "3.5": {"over": 0.3, "under": 0.7}})

    def test_same_market_only_and_no_exact_score_value(self):
        p, dc, ou = self._model()
        r = value.analyze({"1": 2.0, "X": 3.4, "2": 3.8, "O2.5": 1.9, "U2.5": 1.95}, p, dc, ou)
        for row in r["markets"]:
            self.assertIn(row["market"], ("1X2", "OU", "DC"))      # jamais de « score exact »
        self.assertEqual({(x["market"], x["selection"]) for x in r["markets"]},
                         {("1X2", "1"), ("1X2", "X"), ("1X2", "2"), ("OU", "over"), ("OU", "under")})

    def test_incomplete_markets_unavailable_not_invented(self):
        p, dc, ou = self._model()
        r = value.analyze({"1": 2.0, "X": 3.4, "2": None, "O2.5": 1.9, "U2.5": None, "1X": 1.3}, p, dc, ou)
        self.assertTrue(all(x["status"] == value.INSUFFICIENT for x in r["markets"]))
        self.assertTrue(all(x["bookmaker_prob"] is None and x["edge_points"] is None for x in r["markets"]))
        self.assertEqual(r["detected"], [])

    def test_selection_won(self):
        S = lambda m, s, l=None: {"market": m, "selection": s, "line": l}
        self.assertTrue(value.selection_won(S("1X2", "1"), 2, 1))
        self.assertFalse(value.selection_won(S("1X2", "X"), 2, 1))
        self.assertTrue(value.selection_won(S("DC", "1X"), 1, 1))
        self.assertTrue(value.selection_won(S("DC", "12"), 0, 2))
        self.assertTrue(value.selection_won(S("OU", "over", 2.5), 2, 1))
        self.assertTrue(value.selection_won(S("OU", "under", 2.5), 1, 1))


if __name__ == "__main__":
    unittest.main()
