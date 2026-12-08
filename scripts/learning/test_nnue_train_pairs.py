import unittest
from unittest.mock import patch

from nnue_teacher_v2 import play
from nnue_train import symmetries
from nnue_train_pairs import move_metrics, siblings, split_data, validate_parent
from openings import START


def example(board, side, group, moves):
    choices = []
    for move, score in zip(moves, (-120, 150), strict=True):
        b, t, _ = play(board, side, *map(int, move))
        choices.append({"move": move, "board": b, "turn": t, "teacherCpRed": score})
    return {"group": group, "board": board, "turn": side, "choices": choices}


class PairTrainingTests(unittest.TestCase):
    def setUp(self):
        self.red = example(START, "red", "old-A", ["2625", "6665"])
        board, turn, _ = play(START, "red", 0,6,0,5)
        self.black = example(board, turn, "old-B", ["2324", "6364"])

    def test_same_parent_and_red_score_under_symmetry(self):
        validate_parent(self.red)
        rows, pairs = siblings([self.red], True)
        self.assertEqual(pairs.tolist(), [[0,1],[2,3],[4,5],[6,7]])
        self.assertEqual([s for _,_,s in rows], [-120,150,-120,150,120,-150,120,-150])
        self.red["choices"][0]["board"] = START
        with self.assertRaises(ValueError):
            validate_parent(self.red)

    def test_regret_is_from_mover_perspective(self):
        # Both select the first child: red loses 270 cp, black picks its best.
        metrics = move_metrics([self.red, self.black], [99,-8,-8,99])
        self.assertEqual(metrics["severeRegrets"], 1)
        self.assertEqual(metrics["meanRegretCp"], 135)

    def test_drop_whole_pair_on_protected_mirrored_child_and_block_replay(self):
        board, turn, _ = play(START,"red",4,6,4,5)
        third = example(board,turn,"old-C",["2324","6364"])
        old = [{"board": p["board"],"turn":p["turn"],"teacherCpRed":0,"groups":[p["group"]]}
               for p in [self.red, self.black, third]]
        c = third["choices"][0]
        # Input exclusions use the same canonical representation as file import.
        protected = min((b,t) for b,t,_ in symmetries(c["board"],c["turn"]))
        with patch("nnue_train_pairs.validation_split",return_value={"old-B"}):
            train, replay, dev, groups = split_data([self.red,self.black,third],old,
                    {"train_groups":["old-A","old-B","old-C"]},{protected},1)
        self.assertEqual((train,dev,groups),([self.red],[self.black],["old-B"]))
        self.assertNotIn((self.black["board"],self.black["turn"],0),replay)
