import importlib.util
import json
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(importlib.util.find_spec("numpy") and importlib.util.find_spec("torch"),
                     "optional NNUE trainer requires NumPy and PyTorch")
class NnueDatasetTests(unittest.TestCase):
    def test_king_file_rows_use_the_absolute_board_and_preserve_v1_on_upgrade(self):
        from nnue_train import (FEATURES, KING_FILE_FEATURES, Evaluator, active_indices,
                                initialize_from_export, pack_model)

        # Red king D0, black king F9, red cannon E2 and black rook A9.
        board = "80000c000/000000000/000000000/000000000/000000000/000000000/000000000/000060000/000000000/000500000"
        old = active_indices(board, "black")
        extra = active_indices(board, "black", KING_FILE_FEATURES)[len(old):]
        self.assertEqual(extra, [FEATURES+2*90, FEATURES+90+67, FEATURES+22*90, FEATURES+21*90+67])
        no_black = board.replace("c", "0")
        self.assertEqual(active_indices(no_black, "red", KING_FILE_FEATURES),
                         active_indices(no_black, "red") + extra[:2])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.nnue"
            v1 = Evaluator()
            path.write_bytes(pack_model(v1.quantize()))
            v2 = Evaluator(KING_FILE_FEATURES)
            initialize_from_export(v2, path)
            extended, *heads = v2.quantize()
            self.assertFalse(extended[FEATURES:].any())
            self.assertEqual(pack_model((extended[:FEATURES], *heads)), path.read_bytes())
            path.write_bytes(pack_model(v2.quantize()))
            initialize_from_export(v2, path)
            with self.assertRaises(ValueError):
                initialize_from_export(v1, path)

    def test_exported_checkpoint_is_exact_after_warm_start(self):
        import torch
        from nnue_train import Evaluator, initialize_from_export, pack_model

        torch.manual_seed(15)
        original = Evaluator()
        with torch.no_grad():
            original.output.weight.uniform_(-1,1)
            original.output.bias.fill_(1.34)
        blob = pack_model(original.quantize())
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "weights.nnue"
            path.write_bytes(blob)
            resumed = Evaluator()
            initialize_from_export(resumed, path)
            self.assertEqual(pack_model(resumed.quantize()), blob)
            path.write_bytes(blob[:-1])
            with self.assertRaises(ValueError):
                initialize_from_export(resumed, path)

    def test_frozen_source_and_challenge_exclude_cross_source_symmetries(self):
        from nnue_train import class_key, partition_labels, symmetries

        base = "000c00000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000005000"
        def placed(square):
            row = list(base)
            row[square] = "2"
            return "".join(row)
        rows = [(placed(i), "red", g) for i,g in ((0,"train"),(1,"valid"),(2,"challenge"),(3,"train"),(10,"challenge"))]
        shared, shared_turn, _ = symmetries(placed(0), "red")[2]
        rows.append((shared, shared_turn, "challenge"))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "labels"
            path.write_text("".join(json.dumps(dict(board=b,turn=t,groups=[g],teacherCpRed=33))+"\n" for b,t,g in rows))
            tr,va,te,report=partition_labels(path,1,["valid"],["challenge"],exclude_challenge={class_key(placed(10),"red")})
        self.assertEqual((len(tr),len(va),len(te)), (1,1,1))
        self.assertEqual(report["cross_split_classes_removed"], 2)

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
