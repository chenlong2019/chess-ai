import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from batch import REPO, save
from openings import read_json


class BatchCommandTests(unittest.TestCase):
    def test_detached_schedule_finishes_and_existing_batch_is_reused(self):
        # Both starts end immediately in a forced mate or stalemate. Use the
        # normal detached CLI and actual engine even on hosts with a single CPU.
        boards = [
            "0000c0000/100000000/010000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",
            "0000c0000/200000020/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",
            "000c00000/000000000/000000000/000000000/000000000/000080000/000000000/000000000/000000000/000050000",
        ]
        items = [dict(id=str(i), group=str(i), phase="endgame", board=b, turn="red") for i, b in enumerate(boards)]
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / "复盘"
            openings = Path(tmp) / "starts.json"
            save(openings, {"train": items[:2], "arena": items[2:]})
            cli = [sys.executable, "-X", "utf8", str(REPO / "scripts/learning/batch.py")]

            def call(action, *args):
                return json.loads(subprocess.check_output([*cli, action, str(directory), *args], encoding="utf-8"))

            first = call("start", "--openings", str(openings), "--games", "2", "--jobs", "1",
                         "--threads", "1", "--depth", "4", "--move-ms", "500")
            deadline = time.monotonic() + 20
            state = first
            while state["state"] not in ("complete", "failed") and time.monotonic() < deadline:
                time.sleep(0.10)
                state = call("status")
            self.assertEqual(state["state"], "complete", (directory / "batch.log").read_bytes())
            self.assertEqual((state["finished"], state["readyForTraining"]), (2, 2))
            self.assertTrue((Path(state["training"]["directory"]) / "candidate.weights").is_file())
            self.assertTrue(read_json(directory / "games/summary.json")["complete"])
            self.assertEqual(call("start")["pid"], first["pid"])
