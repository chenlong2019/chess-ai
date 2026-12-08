import unittest
from pathlib import Path
from unittest.mock import patch

from nnue_decision_positions import move_code, replay_positions
from nnue_teacher_v2 import play
from openings import START


class DecisionPositionTests(unittest.TestCase):
    def test_chinese_move_numbering_and_horse_leg_destination(self):
        self.assertEqual(move_code(START, "red", "炮2平5"), "7747")
        board, turn, _ = play(START, "red", 7, 7, 4, 7)
        self.assertEqual(move_code(board, turn, "马8进7"), "7062")
        self.assertEqual(move_code(START, "red", "象7进5"), "2947")

    def test_same_file_ambiguity_needs_unique_legal_answer(self):
        board = "0000c0000/000000000/000000000/000000000/000e00000/000000000/000000000/000000000/000040000/000045000"
        with patch("nnue_decision_positions.subprocess.check_output", return_value="4837 5958 4948"):
            self.assertEqual(move_code(board, "red", "士5进6", Path("engine")), "4837")

    def test_full_prefix_and_quiet_suffix_are_aligned(self):
        codes = ["7774", "1215", "7471", "1519", "0908", "0001", "0809", "0100", "0908", "0001", "0809"]
        rows, _ = replay_positions(codes, {"id":"r","group":"a"})
        for row in rows:
            for origin, first, path in [(START, "red", row["prefixMoves"]),
                                        (row["reversible"]["origin"],row["reversible"]["first"],row["reversible"]["moves"])]:
                for code in path:
                    origin, first, _ = play(origin, first, *map(int, code))
                self.assertEqual((origin, first), (row["board"], row["turn"]))
            self.assertEqual(row["quietPlies"], len(row["reversible"]["moves"]))
        self.assertTrue(rows)
