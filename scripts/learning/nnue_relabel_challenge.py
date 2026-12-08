"""Audit a held-out group against deeper scores with a fresh UCI process for every board."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import statistics

from nnue_teacher import label_block, sha
from openings import read_json
from run import league_lock, save


def run(args):
    if args.output.resolve() == args.labels.resolve():
        raise ValueError("The independent audit needs its own output file")
    work = args.output.with_suffix(".teacher")
    with league_lock(work):
        contract = {"sourceSha256": sha(args.labels), "group": args.group, "nodes": args.nodes,
                    "teacherSha256": sha(args.teacher), "threads": 1, "hashMiB": 4,
                    "useNNUE": False, "variant": "xiangqi", "freshProcessPerPosition": True}
        config = work/"config.json"
        if config.exists() and read_json(config) != contract:
            raise ValueError("Audit configuration changed. Choose a new output path.")
        save(config, contract)
        selected = []
        with args.labels.open(encoding="utf-8") as stream:
            for record in map(json.loads, stream):
                if set(record["groups"]) == {args.group}:
                    selected.append({k: record[k] for k in ("board", "turn", "group", "groups")})
        if not selected:
            raise ValueError("No independent positions in the requested group")

        def score(item):
            i, row = item
            result = work/f"position-{i:05d}.json"
            label_block(args.teacher, [row], args.nodes, result)
            stats, = read_json(result)["labels"]
            return row, stats

        skipped, depths = Counter(), []
        temp = args.output.with_suffix(".jsonl.tmp")
        with ThreadPoolExecutor(max_workers=args.workers) as pool, temp.open("w", encoding="utf-8", newline="\n") as stream:
            for row, stats in pool.map(score, enumerate(selected)):
                if "skip" in stats:
                    skipped[stats["skip"]] += 1
                else:
                    depths.append(stats["depth"])
                    stream.write(json.dumps({**row, **stats}) + "\n")
        if not depths:
            raise ValueError("No ordinary scores found")
        temp.replace(args.output)
        report = {**contract, "inputPositions": len(selected), "labeled": len(depths),
                  "skipped": dict(skipped), "depthMinMedianMax": [min(depths), statistics.median(depths), max(depths)],
                  "datasetSha256": sha(args.output)}
        save(args.output.with_suffix(".metadata.json"), report)
        print(json.dumps(report))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--teacher", type=Path, required=True)
    parser.add_argument("--labels", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--group", required=True)
    parser.add_argument("--nodes", type=int, default=65536)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    if args.workers < 1 or args.nodes < 128 or args.output.suffix != ".jsonl":
        parser.error("Expected --nodes >= 128, --workers >= 1 and a .jsonl output path.")
    run(args)
