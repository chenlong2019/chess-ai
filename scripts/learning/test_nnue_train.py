import importlib.util
import json
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(importlib.util.find_spec("numpy") and importlib.util.find_spec("torch"),
                     "optional NNUE trainer requires NumPy and PyTorch")
class NnueDatasetTests(unittest.TestCase):
    def test_scale_and_advantage_direction_use_distinct_populations(self):
        import numpy as np
        from nnue_train import advantage_sign, classical_scale

        self.assertEqual(classical_scale([-50, 25], [-100, 50]), 2)
        self.assertEqual(classical_scale([0, 0], [300, -200]), 0)
        labels = np.array([100, -100, 99, 500])
        hand = np.array([5, 0, -50, -100])
        network = np.array([200, -3, 0, 0])
        sign = advantage_sign(labels, hand, network)
        self.assertEqual(sign["positions"], 3)
        self.assertEqual(sign["classical"]["correct"], 1)
        self.assertEqual(sign["nnue"]["correct"], 2)

    def test_source_split_drops_shared_boards_including_rotated_colour_swaps(self):
        from nnue_train import split_labels, symmetries

        board = "000c00000/000000000/000000000/000000000/000070000/000000000/000000000/000000000/000000000/000005000"
        shared = board.replace("000070000", "007000000")
        other, turn, sign = symmetries(shared, "red")[2]
        self.assertEqual(sign, -1)
        samples = [
            (board, "red", "source-A"), (board, "black", "source-B"),
            (shared, "red", "source-A"), (other, turn, "source-B"),
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "labels.jsonl"
            rows = [dict(board=b, turn=t, teacherCpRed=12, groups=[g]) for b, t, g in samples]
            path.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
            train, holdout, report = split_labels(path, 42)
        self.assertEqual((len(train), len(holdout), report["cross_split_classes_removed"]), (1, 1, 1))
        self.assertTrue(set(report["train_groups"]).isdisjoint(report["validation_groups"]))

    def test_fixed_point_negative_residual_truncates_and_uses_the_turn_feature(self):
        import numpy as np
        from nnue_train import FEATURES, WIDTH, integer_scores

        board = "000c00000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000005000"
        weights = np.zeros((FEATURES, WIDTH), dtype=np.int16)
        weights[-1, 0] = 300
        output = np.zeros(WIDTH, dtype=np.int16)
        output[0] = -1
        params = weights, np.zeros(WIDTH, dtype=np.int16), output, np.array([-1], dtype=np.int32)
        # Red residual -1/64 truncates to 0. Black clips its activation to 127.
        result = integer_scores(params, [(board, "red", 0), (board, "black", 0)], [17, 17])
        self.assertEqual(result.tolist(), [17, 15])
