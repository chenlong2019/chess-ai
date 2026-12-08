import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from nnue_teacher import collect, fen, label, sha
from openings import START


class MockUci:
    def __init__(self, info):
        self.stdin = io.StringIO()
        self.stdout = io.StringIO("readyok\n" + info + "bestmove a1a2\n")


class NnueTeacherTests(unittest.TestCase):
    def test_fen_and_score_orientation_use_the_same_side(self):
        self.assertEqual(fen(START, "black"), "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 0 1")
        info = ("info depth 4 score cp 32 nodes 810 pv a1a2\n"
                "info depth 5 score cp 53 lowerbound nodes 900 pv a1a2\n"
                "info depth 5 score cp 61 nodes 1000 pv a1a2\n")
        for turn, cp in [("red", 32), ("black", -32)]:
            proc = MockUci(info)
            self.assertEqual(label(proc, {"board": START, "turn": turn}, 1000),
                             {"teacherCpRed": cp, "depth": 4, "nodes": 810})
            self.assertIn("position fen " + fen(START, turn), proc.stdin.getvalue())
        self.assertEqual(label(MockUci(info+"info depth 6 score mate 2 nodes 1002 pv a1a2\n"),
                               {"board": START, "turn": "red"}, 1000), {"skip": "mate"})

    def test_prefix_contributes_to_rules_but_not_labels(self):
        setup = "0000c0000/000000008/000000000/000000000/000000000/000000000/e00000000/000000000/100000000/000005000"
        cells = [list(rank) for rank in setup.split("/")]
        moves, line = [], []
        for i, code in enumerate(["0807", "8182", "0708", "8281", "0806", "8182"]):
            board = "/".join("".join(rank) for rank in cells)
            turn = ("red", "black")[i % 2]
            x, y, u, v = map(int, code)
            if i >= 2:
                line.append({"board": board, "turn": turn, "code": code, "ply": i+1})
            moves.append([turn, x, y, u, v])
            cells[y][x], cells[v][u] = "0", cells[y][x]
        record = {"setup": setup, "initialTurn": "red", "turn": "red", "moves": moves,
                  "learning": {"prefixPlies": 2, "timeline": line, "result": "1-0", "group": "A"}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"game.json"
            path.write_text(json.dumps(record), encoding="utf-8")
            frozen = {"files": [{"file": str(path), "sha256": sha(path), "result": "1-0", "group": "A"}], "reserved": []}
            rows, counts = collect(frozen)
            self.assertEqual((len(rows), counts["visits"], counts["repeatHistoryVisits"]), (3, 4, 1))
            self.assertNotIn((setup, "red"), [(row["board"], row["turn"]) for row in rows])
            with patch("nnue_teacher.QUIET_CUTOFF", 2):
                rows, counts = collect(frozen)
            self.assertEqual((len(rows), counts["clockVisits"]), (1, 3))
            self.assertEqual(rows[0]["board"], line[-1]["board"])
