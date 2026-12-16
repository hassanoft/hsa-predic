import math
import unittest

from hsa_predict import poisson


class TestPoisson(unittest.TestCase):
    def test_pmf_reference(self):
        # P(X=2 | lam=1.5) = e^-1.5 * 1.5^2 / 2
        self.assertAlmostEqual(poisson.pois_pmf(2, 1.5), math.exp(-1.5) * 2.25 / 2, places=12)
        self.assertAlmostEqual(poisson.pois_pmf(0, 2.0), math.exp(-2.0), places=12)

    def test_matrix_sums_to_one_and_positive(self):
        for lh, la, rho in [(1.6, 1.1, -0.1), (0.4, 0.3, -0.12), (3.8, 2.9, 0.05), (1.2, 1.2, 0.0)]:
            g = poisson.score_matrix(lh, la, rho)
            self.assertAlmostEqual(sum(map(sum, g["matrix"])), 1.0, places=12)
            self.assertTrue(all(p > 0 for r in g["matrix"] for p in r))
            self.assertLess(g["omitted_mass"], 1e-6)

    def test_dixon_coles_reference_values(self):
        lh, la, rho = 1.5, 1.2, -0.10
        self.assertAlmostEqual(poisson.tau(0, 0, lh, la, rho), 1 - lh * la * rho, places=12)   # 1.18
        self.assertAlmostEqual(poisson.tau(0, 1, lh, la, rho), 1 + lh * rho, places=12)        # 0.85
        self.assertAlmostEqual(poisson.tau(1, 0, lh, la, rho), 1 + la * rho, places=12)        # 0.88
        self.assertAlmostEqual(poisson.tau(1, 1, lh, la, rho), 1 - rho, places=12)             # 1.10
        for x, y in [(2, 0), (0, 2), (2, 2), (3, 1)]:
            self.assertEqual(poisson.tau(x, y, lh, la, rho), 1.0)

    def test_dc_changes_only_four_cells_and_preserves_mass(self):
        lh, la, rho = 1.5, 1.2, -0.10
        base = poisson.score_matrix(lh, la, 0.0)
        dc = poisson.score_matrix(lh, la, rho)
        # masse totale conservée : la renormalisation ne compense que la troncature (identique des 2 côtés)
        for x in range(6):
            for y in range(6):
                b, d = base["matrix"][x][y], dc["matrix"][x][y]
                if (x, y) in {(0, 0), (0, 1), (1, 0), (1, 1)}:
                    self.assertAlmostEqual(d / b, poisson.tau(x, y, lh, la, rho), places=9)
                else:
                    self.assertAlmostEqual(d / b, 1.0, places=9)
        # rho < 0 : plus de 0-0 et de 1-1, moins de 0-1 et de 1-0
        self.assertGreater(dc["matrix"][0][0], base["matrix"][0][0])
        self.assertGreater(dc["matrix"][1][1], base["matrix"][1][1])
        self.assertLess(dc["matrix"][0][1], base["matrix"][0][1])
        self.assertLess(dc["matrix"][1][0], base["matrix"][1][0])

    def test_dc_raw_mass_conservation(self):
        lh, la, rho = 1.5, 1.2, -0.10
        raw = sum(poisson.pois_pmf(x, lh) * poisson.pois_pmf(y, la) * poisson.tau(x, y, lh, la, rho)
                  for x in range(40) for y in range(40))
        self.assertAlmostEqual(raw, 1.0, places=12)

    def test_invalid_rho_rejected(self):
        with self.assertRaises(ValueError):
            poisson.score_matrix(1.5, 1.2, -0.9)      # tau(0,1) = 1 + 1.5*(-0.9) < 0
        with self.assertRaises(ValueError):
            poisson.score_matrix(0, 1.2, 0.0)
        with self.assertRaises(ValueError):
            poisson.score_matrix(float("nan"), 1.2, 0.0)

    def test_top3_and_markets(self):
        g = poisson.score_matrix(1.6, 1.1, -0.1)["matrix"]
        top = poisson.top_scores(g, 3)
        self.assertEqual(len(top), 3)
        self.assertTrue(top[0]["prob"] >= top[1]["prob"] >= top[2]["prob"])
        o = poisson.outcome_probs(g)
        self.assertAlmostEqual(sum(o.values()), 1.0, places=12)
        ou = poisson.over_under(g)
        for ln, d in ou.items():
            self.assertAlmostEqual(d["over"] + d["under"], 1.0, places=12)
        self.assertGreater(ou["0.5"]["over"], ou["1.5"]["over"])
        self.assertGreater(ou["1.5"]["over"], ou["2.5"]["over"])
        dc = poisson.double_chance(o)
        self.assertAlmostEqual(dc["1X"] + dc["X2"] + dc["12"], 2.0, places=12)


if __name__ == "__main__":
    unittest.main()
