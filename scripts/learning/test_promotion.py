import unittest

from promotion import assess


def pair(name, group):
    return {"id": name, "opening": {"id": f"start-{name}", "group": group}}


def game(planned, red, result):
    return {"pairId": planned["id"], "group": planned["opening"]["group"],
            "openingId": planned["opening"]["id"], "red": red, "result": result}


class PromotionTests(unittest.TestCase):
    def test_color_swap_and_group_dependence(self):
        for groups, p in [(["one"]*5, 0.5), (list("abcde"), 1/32)]:
            pairs = [pair(str(i), g) for i, g in enumerate(groups)]
            games = [game(x, red, r) for x in pairs for red, r in [("a", "1-0"), ("b", "0-1")]]
            scores = assess(pairs, games)
            self.assertEqual((scores["wins"], scores["scoreRate"], scores["pValue"]), (10, 1, p))
            self.assertTrue(scores["allComplete"])
            self.assertEqual(assess(pairs, games, candidate="b")["scoreRate"], 0)

    def test_incomplete_pair_is_not_a_draw(self):
        a, b, c = (pair(n, n) for n in "abc")
        games = [game(a, "a", "1/2-1/2"), game(a, "b", "1/2-1/2"), game(b, "a", "1-0"), game(c, "a", "*")]
        result = assess([a, b, c], games)
        self.assertEqual((result["wins"], result["draws"], result["unfinished"]), (1, 2, 3))
        self.assertEqual((result["completePairs"], result["scoreRate"], result["pValue"]), (1, 0.5, 1.0))
        self.assertFalse(result["allComplete"])
        self.assertIsNone(assess([b], [game(b, "a", "1-0")])["scoreRate"])
        self.assertIsNone(assess([c], [])["pValue"])

    def test_ties_in_tail_are_counted(self):
        a, b, c = (pair(n, n) for n in "abc")
        games = [game(a, "a", "1-0"), game(a, "b", "0-1"),
                 game(b, "a", "1-0"), game(b, "b", "1/2-1/2"),
                 game(c, "a", "0-1"), game(c, "b", "1/2-1/2")]
        self.assertEqual(assess([a, b, c], games)["pValue"], 3/8)

    def test_wrong_pair_and_duplicate_color_are_rejected(self):
        a, b = pair("a", "one"), pair("b", "two")
        leg = game(a, "a", "1-0")
        for games in ([leg, leg], [game(b, "a", "1-0")], [dict(leg, group="two")],
                      [dict(leg, openingId="other")], [dict(leg, result="aborted")]):
            with self.assertRaises(ValueError):
                assess([a], games)


if __name__ == "__main__":
    unittest.main()
