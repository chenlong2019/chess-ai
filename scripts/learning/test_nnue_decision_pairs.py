import unittest
from unittest.mock import patch

from nnue_decision_pairs import child_state, label_child, history, search_lines
from nnue_teacher_v2 import play
from openings import START


class DecisionPairTests(unittest.TestCase):
    def test_quiet_and_capture_reversible_origins(self):
        parent={"id":"test","board":START,"turn":"red","reversible":{"origin":START,"first":"red","moves":[]}}
        after=child_state(parent,"0605")
        self.assertEqual((after["quietPlies"],after["reversible"]["moves"]), (1,["0605"]))
        self.assertEqual(history(after)[after["board"],after["turn"]], 1)
        board="0000c0000/000000000/000000000/000000000/1000e0000/000000000/000000000/000000000/000000000/000005000"
        cap=child_state({"id":"cap","board":board,"turn":"red","reversible":{"origin":board,"first":"red","moves":[]}},"0444")
        self.assertEqual(cap["reversible"],{"origin":cap["board"],"first":"black","moves":[]})
        self.assertEqual(cap["quietPlies"],0)

    def test_teaches_red_score_even_when_black_to_play(self):
        board,turn,_=play(START,"red",0,6,0,5)
        row={"id":"test","move":"0605","board":board,"turn":turn,"quietPlies":1,
             "reversible":{"origin":START,"first":"red","moves":["0605"]}}
        mock_lines=["info depth 9 score cp 42 nodes 40000 pv a7a6",
                    "info depth 10 score cp 13 nodes 65536 pv c7c6","bestmove c7c6"]
        with patch("nnue_decision_pairs.new_teacher"),patch("nnue_decision_pairs.send"),patch(
                "nnue_decision_pairs.until",return_value=mock_lines):
            result, reason=label_child(None,row,65536)
            self.assertIsNone(reason)
            self.assertEqual((result["teacherCpRed"],result["depth"],result["nodes"]),(-42,9,40000))

    def test_requires_confirmation_for_the_requested_network(self):
        lines = ["info string NNUE evaluation using wrong.nnue enabled", "bestmove a7a6"]
        with patch("nnue_decision_pairs.send"), patch("nnue_decision_pairs.until", return_value=lines):
            with self.assertRaisesRegex(ValueError, "expected.nnue"):
                search_lines(None, "go depth 1", "expected.nnue")

    def test_nnue_teacher_skips_unstable_final_move(self):
        row = child_state({"id":"test","board":START,"turn":"red",
                           "reversible":{"origin":START,"first":"red","moves":[]}}, "0605")
        lines = ["info string NNUE evaluation using expected.nnue enabled",
                 "info depth 9 score cp 42 nodes 40000 pv a7a6",
                 "info depth 10 score cp 13 nodes 65536 pv c7c6", "bestmove c7c6"]
        with patch("nnue_decision_pairs.new_teacher"), patch("nnue_decision_pairs.send"), patch(
                "nnue_decision_pairs.until", return_value=lines):
            self.assertEqual(label_child(None, row, 65536, "expected.nnue"),
                             (None, "bestmoveChangedAfterExactIteration"))
