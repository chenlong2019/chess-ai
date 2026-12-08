import unittest
import json
from argparse import Namespace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from openings import START
from nnue_teacher_v2 import canonical, compose, play, uci_coords
import nnue_relabel_challenge as audit


class ExpandedTeacherTests(unittest.TestCase):
    def test_teacher_coordinates_include_tenth_rank_and_mirror(self):
        self.assertEqual(uci_coords("a10b8"), (0, 0, 1, 2))
        board, turn, captured = play(START, "red", *uci_coords("c1e3"))
        self.assertFalse(captured)
        self.assertEqual(turn, "black")
        self.assertEqual(board.split("/")[7][4], "3")
        mirrored, other, _ = play(START, "red", *uci_coords("g1e3"))
        self.assertEqual(canonical(board, turn), canonical(mirrored, other))

    def test_exclude_reserved_and_keep_all_mirrored_and_protected_sources(self):
        b, t, _ = play(START, "red", *uci_coords("b3e3"))
        mirror, _, _ = play(START, "red", *uci_coords("h3e3"))
        key = canonical(b, t)
        game = {"board": b, "turn": t, "group": "game", "groups": ["game"], "resultRed": 1}
        generated = {"group": "independent", "positions": [{"board": mirror, "turn": t}]}
        same, count = compose([game], [generated], set(), {key: {"original-holdout"}})
        self.assertEqual((len(same), count), (1, 0))
        self.assertEqual(same[0]["groups"], ["game", "independent", "original-holdout"])
        self.assertEqual(compose([game], [generated], {key}, {}), ([], 2))

    def test_challenge_audit_labels_only_pure_groups_and_uses_one_process_per_board(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            teacher, labels, output = root/"teacher", root/"labels.jsonl", root/"audit.jsonl"
            teacher.write_bytes(b"test")
            rows = [{"board": START, "turn": turn, "group": "A", "groups": groups}
                    for turn, groups in [("red", ["A"]), ("black", ["A"]), ("red", ["A", "B"])]]
            labels.write_text("".join(json.dumps(r)+"\n" for r in rows), encoding="utf-8")
            original = labels.read_bytes()

            def single(_, part, nodes, path):
                self.assertEqual((len(part), nodes), (1, 65536))
                stats = ({"skip": "mate"} if part[0]["turn"] == "red" else
                         {"teacherCpRed": -43, "nodes": 45000, "depth": 13})
                path.write_text(json.dumps({"labels": [stats]}), encoding="utf-8")

            params = Namespace(teacher=teacher, labels=labels, output=output, nodes=65536, workers=2, group="A")
            with patch.object(audit, "label_block", side_effect=single) as label, patch("builtins.print"):
                audit.run(params)
            self.assertEqual(label.call_count, 2)
            self.assertEqual(labels.read_bytes(), original)
            self.assertEqual(json.loads(output.read_text())["turn"], "black")
            self.assertEqual(json.loads(output.with_suffix(".metadata.json").read_text())["skipped"], {"mate": 1})
