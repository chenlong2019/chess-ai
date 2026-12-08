"""Fit Texel weights from the completed games of a running self-play batch."""
import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from openings import read_json, start_key
from run import digest, league_lock, save
from texel import BOARD, OUTCOMES, InsufficientData, train


def completed_records(plan):
    """Only the final, atomically published filenames from the schedule are eligible."""
    records = []
    unfinished = planned = 0
    for index, pair in enumerate(plan["pairs"], start=1):
        opening = pair["opening"]
        prefix = opening.get("moves", [])
        start = start_key(opening)
        colors = (("a" if index % 2 else "b"),) if plan.get("singleGamePerStart") else ("a", "b")
        for red in colors:
            planned += 1
            file = Path(plan["output"]) / f"pair-{index:05d}-red-{red}.json"
            try:
                raw = file.read_bytes()
            except FileNotFoundError:
                continue
            record = json.loads(raw)
            learning = record.get("learning", {})
            expected = {"file": file.name, "pairId": pair["id"], "group": opening["group"],
                        "openingId": opening["id"], "red": red, "phase": opening["phase"],
                        "players": plan["players"], "prefixPlies": len(prefix)}
            if (record.get("format") != "xiangqi-record" or record.get("version") != 1
                    or record.get("setup") != opening["board"] or record.get("initialTurn") != opening["turn"]
                    or any(learning.get(k) != v for k, v in expected.items())):
                raise ValueError(f"{file}: record does not match scheduled self-play game")
            if learning.get("result") == "*":
                unfinished += 1
                continue
            timeline = learning.get("timeline")
            if (learning.get("result") not in OUTCOMES or not timeline
                    or (timeline[0]["board"], timeline[0]["turn"]) != start
                    or len(record["moves"]) != len(prefix) + len(timeline)):
                raise ValueError(f"{file}: invalid adjudicated game or starting position")
            records.append((file, hashlib.sha256(raw).hexdigest()))
    return records, planned, unfinished


def train_batch(batch_dir):
    """Return waiting (too little data), trained or cached. Data/engine errors raise."""
    batch = Path(batch_dir).resolve()
    manifest = read_json(batch / "batch.json")
    if manifest.get("format") != "xiangqi-selfplay-batch" or manifest.get("version") != 1:
        raise ValueError(f"{batch}: expected a v1 self-play batch")
    plan_path = batch / "plan.json"
    if digest(plan_path) != manifest["planSha256"]:
        raise ValueError(f"{batch}: frozen self-play plan has changed")
    plan = read_json(plan_path)
    engine, baseline = Path(plan["engine"]), batch / "baseline.weights"
    if digest(engine) != manifest["engineSha256"] or digest(baseline) != manifest["baselineSha256"]:
        raise ValueError(f"{batch}: frozen training engine or baseline weights have changed")
    excluded = {tuple(row) for row in manifest["excludedPositions"]}
    if any(len(row) != 2 or not BOARD.fullmatch(row[0]) or row[1] not in ("red", "black") for row in excluded):
        raise ValueError(f"{batch}: invalid reserved position")
    with league_lock(batch / "training"):
        records, planned, unfinished = completed_records(plan)
        if planned != manifest["games"]:
            raise ValueError(f"{batch}: scheduled games do not match batch size")
        result = {"plannedGames": planned, "readyGames": len(records), "unfinishedGames": unfinished}
        if not records:
            return {**result, "status": "waiting", "reason": "No adjudicated self-play games are available yet."}
        # File content, frozen split, model and trainer inputs identify this snapshot.
        dataset = {"version": 1, "seed": manifest["seed"], "engineSha256": manifest["engineSha256"],
                   "baselineSha256": manifest["baselineSha256"], "validationGroups": sorted(manifest["validationGroups"]),
                   "excludedPositions": sorted(excluded),
                   "games": [{"file": f.name, "sha256": sha} for f, sha in records]}
        key = hashlib.sha256(json.dumps(dataset, sort_keys=True).encode()).hexdigest()[:20]
        destination = batch / "training" / f"{len(records):04d}-games-{key}"
        if destination.is_dir():
            return {**result, "status": "cached", "directory": str(destination)}
        with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".fitting-") as temp:
            output = Path(temp) / "model"
            try:
                train(engine, [f for f, _ in records], output, baseline=baseline, seed=manifest["seed"],
                      validation_groups=dataset["validationGroups"], exclude_positions=excluded)
            except InsufficientData as error:
                return {**result, "status": "waiting", "reason": str(error)}
            save(output / "dataset.json", dataset)
            output.rename(destination)
        return {**result, "status": "trained", "directory": str(destination)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batch", required=True, type=Path, help="directory containing batch.json and plan.json")
    try:
        print(json.dumps(train_batch(parser.parse_args().batch), ensure_ascii=False))
    except (KeyError, OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
