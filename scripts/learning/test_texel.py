import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import texel


class TexelTests(unittest.TestCase):
    def test_game_weights_ignore_game_length(self):
        games = [("A", "1-0", [1, 2, 3]), ("A", "0-1", [4])]
        features = {key: (0, ()) for key in range(1, 5)}
        rows = texel._rows(games, features)
        self.assertAlmostEqual(sum(mass for _, _, target, mass in rows if target == 1), 0.5)
        self.assertAlmostEqual(sum(mass for _, _, target, mass in rows if target == 0), 0.5)

    def test_feature_sign_and_prior(self):
        prior = [0.0] * len(texel.FEATURES)
        prior[1] = 5.0
        # Positive feature predicts a red win, negative predicts a black win.
        rows = [(0, ((0, 2),), 1.0, 0.5), (0, ((0, -2),), 0.0, 0.5)]
        weights, _ = texel._fit(rows, prior)
        self.assertGreater(weights[0], 0)
        self.assertEqual(weights[1:], prior[1:])
        self.assertLess(texel._loss(rows, weights), texel._loss(rows, prior))

    def test_league_split_stays_fixed_across_batches(self):
        groups = list("ABCDEFGHIJ")
        held = texel.validation_split(groups, 11)
        self.assertEqual(len(held), 2)
        self.assertEqual(held, texel.validation_split(reversed(groups + groups), 11))
        val_a, val_b = sorted(held)
        train_a, train_b = sorted(set(groups) - held)[:2]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            def record(group, board):
                path = root / f"{group}.json"
                timeline = [{"board": board, "turn": "red", "code": "0818"}]
                path.write_text(json.dumps({"learning": {"group": group, "result": "1-0",
                                                         "timeline": timeline}}), encoding="utf-8")
                return path
            def board(file):
                rows = ["000c00000", *["000000000"] * 7, "0" * file + "1" + "0" * (8-file), "000005000"]
                return "/".join(rows)
            a, b = record(train_a, board(0)), record(train_b, board(1))
            x, y = record(val_a, board(2)), record(val_b, board(3))
            with patch.object(texel, "_extract", side_effect=lambda _, keys: {k: (0, ()) for k in keys}):
                first = texel.train("unused", [a, x], root / "first", seed=1, validation_groups=held)
                later = texel.train("unused", [a, b, x, y], root / "later", seed=2, validation_groups=held)
                self.assertEqual(first["split"]["train_groups"], [train_a])
                self.assertEqual(first["split"]["validation_groups"], [val_a])
                self.assertEqual(later["split"]["train_groups"], [train_a, train_b])
                self.assertEqual(later["split"]["validation_groups"], [val_a, val_b])
                with self.assertRaisesRegex(texel.InsufficientData, "validation groups"):
                    texel.train("unused", [a, b], root / "none", validation_groups=held)
                with self.assertRaisesRegex(texel.InsufficientData, "training groups"):
                    texel.train("unused", [x, y], root / "none", validation_groups=held)
                # One held-out group only visited a training position in this batch.
                y = record(val_b, board(0))
                overlap = texel.train("unused", [a, b, x, y], root / "overlap", validation_groups=held)
                self.assertEqual(overlap["split"]["validation_groups"], [val_a])

    def test_paired_split_overlap_and_incomplete_games(self):
        def position(i):
            board = list("0" * 90)
            board[3], board[86], board[20 + i] = "c", "5", "1"
            return {"board": "/".join("".join(board[i:i+9]) for i in range(0, 90, 9)),
                    "turn": "black", "code": "3040"}

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            files = []
            for i, (group, result) in enumerate([("A", "1-0"), ("A", "0-1"),
                                                  ("B", "1-0"), ("B", "0-1"), ("C", "*")]):
                path = root / f"{i}.json"
                timeline = [position(0), position(i + 1), position(i + 1), position(6)]
                game = {"learning": {"group": group, "result": result, "timeline": timeline}}
                path.write_text(json.dumps(game), encoding="utf-8")
                files.append(path)
            (root / "summary.json").write_text(json.dumps({
                "games": [{"file": p.name} for p in files]}), encoding="utf-8")
            exclude = {(position(6)["board"], "black")}
            with patch.object(texel, "_extract", side_effect=lambda _, keys: {k: (0, ()) for k in keys}):
                report = texel.train("unused", [root, files[0]], root / "weights", exclude_positions=exclude)
                with self.assertRaises(texel.InsufficientData):
                    texel.train("unused", [files[4]], root / "none")
            self.assertEqual(len(report["split"]["train_groups"]), 1)
            self.assertEqual(len(report["split"]["validation_groups"]), 1)
            self.assertTrue(set(report["split"]["train_groups"]).isdisjoint(report["split"]["validation_groups"]))
            self.assertEqual(report["split"]["train_games"], 2)
            self.assertEqual(report["split"]["validation_games"], 2)
            self.assertEqual(report["samples"]["overlap_removed_from_validation"], 2)
            self.assertEqual(report["samples"]["excluded_position_visits"], 4)
            self.assertEqual(report["samples"]["unfinished_games"], 1)
            self.assertEqual(report["samples"]["repeat_position_visits"], 4)
            self.assertEqual(report["loss"]["validation"]["baseline"], 0.25)
            self.assertEqual(texel.load_weights(root / "weights" / "candidate.weights"), [0] * 10)

    def test_replayed_line_counts_once_per_group_and_result_before_sampling(self):
        board = "000c00000/" + "000000000/" * 7 + "100000000/000005000"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            def persist(index, group, result, final_move, *, board_after=None):
                path = root / f"round-{index}" / "game.json"
                path.parent.mkdir()
                timeline = [{"board": board, "turn": "red", "code": "0818", "ms": index},
                            {"board": board_after or board, "turn": "black", "code": final_move}]
                path.write_text(json.dumps({"learning": {"group": group, "result": result,
                    "red": "a" if index % 2 else "b", "timeline": timeline}}), encoding="utf-8")
                return path
            files = [persist(1, "A", "1-0", "3040"), persist(2, "A", "1-0", "3040"),
                     persist(3, "A", "1-0", "3031"), persist(4, "B", "1-0", "3040"),
                     persist(5, "A", "0-1", "3040"),
                     persist(6, "A", "1-0", "3040", board_after=board.replace("100000000", "010000000"))]
            games, stats = texel._games(files + [files[0]], 1, 1, set())
            self.assertEqual((stats["total_games"], stats["duplicate_games"], len(games)), (6, 1, 5))


if __name__ == "__main__":
    unittest.main()
