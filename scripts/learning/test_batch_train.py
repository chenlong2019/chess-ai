import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import batch_train
import texel
from run import digest, read_json, save


class BatchTrainTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.batch = Path(temp.name)
        self.games = self.batch / "selfplay"
        self.games.mkdir()
        engine = self.batch / "engine"
        engine.write_bytes(b"frozen engine")
        baseline = self.batch / "baseline.weights"
        baseline.write_text(texel.MODEL_VERSION + "\n" + "".join(f"{f} 0\n" for f in texel.FEATURES), encoding="utf-8")
        pairs = []
        for i, group in enumerate(("train", "held", "reserve")):
            board = "/".join(["000c00000", *["000000000"] * 7, "0"*i + "1" + "0"*(8-i), "000005000"])
            pairs.append({"id": str(i), "opening": {"id": "start-" + str(i), "group": group, "board": board,
                          "turn": "red", "moves": [], "phase": "endgame"}})
        self.plan = {"version": 1, "engine": str(engine), "output": str(self.games), "singleGamePerStart": True,
                     "pairs": pairs, "players": {side: {"name": side, "weights": None} for side in ("a", "b")}}
        self.meta = {"version": 1, "format": "xiangqi-selfplay-batch", "games": 3, "seed": 10,
                     "engineSha256": digest(engine), "baselineSha256": digest(baseline),
                     "excludedPositions": [[pairs[2]["opening"]["board"], "red"]], "validationGroups": ["held"]}
        save(self.batch / "plan.json", self.plan)
        self.meta["planSha256"] = digest(self.batch / "plan.json")
        save(self.batch / "batch.json", self.meta)

    def publish(self, index, result="1-0", red=None):
        pair = self.plan["pairs"][index]
        start = pair["opening"]
        red = red or ("a" if index % 2 == 0 else "b")
        path = self.games / f"pair-{index + 1:05d}-red-{red}.json"
        move = f"{index}8{index}7"
        record = {"format": "xiangqi-record", "version": 1, "setup": start["board"], "initialTurn": "red",
                  "moves": [["red", index, 8, index, 7]], "learning": {
                      "pairId": pair["id"], "openingId": start["id"], "group": start["group"], "file": path.name,
                      "red": red, "phase": start["phase"], "players": self.plan["players"], "prefixPlies": 0,
                      "result": result, "timeline": [{"board": start["board"], "turn": "red", "code": move}]}}
        save(path, record)
        return path

    def test_online_snapshot_ignores_partial_records_and_reuses_fit(self):
        self.publish(0, red="b")  # Not a scheduled filename.
        (self.games / "pair-00002-red-b.json.tmp").write_text("{", encoding="ascii")
        self.assertEqual(batch_train.train_batch(self.batch)["readyGames"], 0)
        self.publish(0)
        self.assertEqual(batch_train.train_batch(self.batch)["status"], "waiting")
        self.publish(1)
        self.publish(2, "*")
        with patch.object(texel, "_extract", side_effect=lambda _, keys: {k: (0, ()) for k in keys}) as extract:
            result = batch_train.train_batch(self.batch)
            self.assertEqual((result["status"], result["readyGames"], result["unfinishedGames"]), ("trained", 2, 1))
            directory = Path(result["directory"])
            self.assertEqual(read_json(directory / "training.json")["samples"]["total_games"], 2)
            self.assertEqual(read_json(directory / "dataset.json")["validationGroups"], ["held"])
            self.assertEqual(batch_train.train_batch(self.batch)["status"], "cached")
            self.assertEqual(extract.call_count, 1)
            self.publish(2)
            second = batch_train.train_batch(self.batch)
            self.assertNotEqual(second["directory"], result["directory"])
            later = read_json(Path(second["directory"]) / "training.json")
            self.assertEqual(later["samples"]["excluded_position_visits"], 1)
            self.assertEqual(later["split"]["validation_groups"], ["held"])
            self.assertTrue((directory / "candidate.weights").is_file())

    def test_wrong_record_or_changed_weights_do_not_enter_training(self):
        path = self.publish(0)
        record = json.loads(path.read_text(encoding="utf-8"))
        record["learning"]["openingId"] = "different-game"
        save(path, record)
        with self.assertRaisesRegex(ValueError, "scheduled self-play game"):
            batch_train.train_batch(self.batch)
        (self.batch / "baseline.weights").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "have changed"):
            batch_train.train_batch(self.batch)

    def test_paired_schedule_counts_both_seats(self):
        self.plan["singleGamePerStart"] = False
        self.meta["games"] = 6
        save(self.batch / "plan.json", self.plan)
        self.meta["planSha256"] = digest(self.batch / "plan.json")
        save(self.batch / "batch.json", self.meta)
        self.publish(0, red="a")
        self.publish(0, red="b")
        result = batch_train.train_batch(self.batch)
        self.assertEqual((result["plannedGames"], result["readyGames"], result["status"]), (6, 2, "waiting"))


if __name__ == "__main__":
    unittest.main()
