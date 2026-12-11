import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from nnue_short_labels import collect
from openings import START


class ShortLabelTests(unittest.TestCase):
    def test_frozen_order_skips_agreements_mates_and_history_then_converts_parent_sign(self):
        rows = [{"id": str(i), "sourceId": str(i), "group": "test", "phase": "opening",
                 "board": START, "turn": turn, "quietPlies": 0,
                 "reversible": {"origin": START, "first": turn, "moves": []}}
                for i, turn in enumerate(("red", "red", "red", "black", "red", "black"))]
        states = ("agreement", "mate", "history", "cp", "cp")
        def entry(args, work, index, row):
            state = states[index]  # A sixth query would violate the predeclared stopping rule.
            moves = ("0605", "2625") if row["turn"] == "red" else ("0304", "2324")
            picks = {"classical": {"move": moves[0]}, "v4": {"move": moves[1]}}
            forced = {move: {"unit": "cp", "value": cp, "depth": 8, "nodes": 9000}
                      for move, cp in zip(moves, (37, -14), strict=True)}
            if state == "agreement":
                picks["v4"] = picks["classical"]
                forced = {}
            elif state == "mate":
                forced[moves[1]]["unit"] = "mate"
            elif state == "history":
                forced[moves[0]]["unusable"] = "threefoldOnTeacherPV"
            return {"id": row["id"], "picks": picks, "forced": forced}

        with TemporaryDirectory() as directory, patch("nnue_short_labels.annotate", entry):
            out = Path(directory)
            pool_path = out / "pool.json"
            pool_path.write_text(json.dumps({"rows": rows}), encoding="utf-8")
            report = collect(SimpleNamespace(workers=3, out=out), "dev", pool_path, 2)
            kept = [json.loads(line) for line in (out / "dev.jsonl").read_text().splitlines()]
        self.assertEqual([r["id"] for r in kept], ["3", "4"])
        self.assertEqual([[c["teacherCpRed"] for c in r["choices"]] for r in kept], [[-37, 14], [37, -14]])
        self.assertEqual([report[k] for k in ("examined", "agree", "disagree", "usable", "mate", "unusable")],
                         [5, 1, 4, 2, 1, 1])
