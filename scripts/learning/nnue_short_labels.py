"""Label 1-second hand/v4 disagreements with equally budgeted forced parent searches."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path

from nnue_decision_pairs import child_state, new_teacher, position_command, search_lines
from nnue_decisions import history, history_risk, move_uci, search, teacher_line
from nnue_teacher import sha
from openings import read_json
from run import league_lock, save


NETWORK = "xiangqi-83f16c17fe26.nnue"
TEACHER_SHA = "3e95f29fc5ce4d8f7fb3df433bc8323f4ff0386cfa1bd8195316e7db35d3d503"
V4_SHA = "b98b389c4b7dc56c065aaed5473091f5b4e33242f0ed87e35c8041da7fa9167a"
MODELS = ("classical", "v4")
NODES = 131072
ENV = {"CHESS_CPP_STABLE_ROOT": "1", "CHESS_CPP_SKIP_ROOT_GRAPH": "1"}


def forced_score(teacher, row, move, nodes=NODES):
    forced = move_uci(move)
    command = position_command(row) + f"\ngo nodes {nodes} searchmoves {forced}"
    with new_teacher(teacher, 1, NETWORK) as proc:
        lines = search_lines(proc, command, NETWORK)
    result = teacher_line(lines, nodes, forced)
    if "unusable" not in result:
        risk = history_risk(row, result["pv"])
        if risk:
            result["unusable"] = risk
    return result


def annotate(args, work, index, row):
    history(row)
    order = list(MODELS if index % 2 == 0 else MODELS[::-1])
    path = work / f"{index:05}.json"
    entry = {"id": row["id"], "index": index, "order": order, "picks": {}, "forced": {}}
    if path.exists():
        entry = read_json(path)
        if (entry["id"], entry["index"], entry["order"]) != (row["id"], index, order):
            raise ValueError(f"Different row or evaluator order at {path}")

    for name in order:
        if name not in entry["picks"]:
            opts = "nnue" if name == "v4" else "classical"
            result = search(args, row, opts, 32, 1000)
            if result["move"] not in row["legalMoves"] or result["threads"] != 1:
                raise ValueError(f"Unexpected search result at {row['id']}: {result}")
            entry["picks"][name] = result
            save(path, entry)
    moves = {pick["move"] for pick in entry["picks"].values()}
    if len(moves) > 1:
        for move in sorted(moves):
            if move not in entry["forced"]:
                entry["forced"][move] = forced_score(args.teacher, row, move)
                save(path, entry)
    return entry


def classify(entry):
    scores = list(entry["forced"].values())
    if not scores:
        return "agreement"
    if len(scores) != 2:
        raise ValueError("Missing a forced teacher result")
    if any("unusable" in score for score in scores):
        return "unusable"
    if any(score["unit"] == "mate" for score in scores):
        return "mate"
    if not all(score["unit"] == "cp" for score in scores):
        raise ValueError("Unknown teacher score unit")
    return "cp"


def labeled_parent(split, row, entry):
    # Both forced scores originate at the parent, including when the child is black to move.
    sign = 1 if row["turn"] == "red" else -1
    choices = []
    for name in MODELS:
        move = entry["picks"][name]["move"]
        child = child_state(row, move)
        score = entry["forced"][move]
        choices.append({"move": move, "board": child["board"], "turn": child["turn"],
                        "teacherCpRed": sign * score["value"], "depth": score["depth"],
                        "nodes": score["nodes"], "pickedBy": name})
    return {**row, "split": split, "choices": choices}


def collect(args, split, pool_path, limit):
    rows = read_json(pool_path)["rows"]
    if len({r["id"] for r in rows}) != len(rows):
        raise ValueError(f"Duplicate parent ids in {pool_path}")
    work = args.out / split
    work.mkdir(exist_ok=True)
    usable, skipped, counts = [], [], Counter()
    examined = 0
    with ThreadPoolExecutor(args.workers) as executor:
        while examined < len(rows) and len(usable) < limit:
            # Never submit beyond the last potentially needed ordinary pair.
            end = min(len(rows), examined + min(args.workers, limit - len(usable)))
            indices = range(examined, end)
            entries = executor.map(lambda i: annotate(args, work, i, rows[i]), indices)
            for index, entry in zip(indices, entries, strict=True):
                state = classify(entry)
                counts[state] += 1
                if state == "cp":
                    usable.append(labeled_parent(split, rows[index], entry))
                elif state != "agreement":
                    skipped.append({"id": entry["id"], "index": index, "state": state,
                                    "forced": entry["forced"]})
            if end // 24 > examined // 24:
                print(f"{split}: {end}/{len(rows)} examined, {len(usable)}/{limit} usable", flush=True)
            examined = end

    data_path = args.out / f"{split}.jsonl"
    temp = data_path.with_suffix(".jsonl.tmp")
    with temp.open("w", encoding="utf-8", newline="\n") as stream:
        for row in usable:
            stream.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
    temp.replace(data_path)
    save(args.out / f"{split}-skipped.json", skipped)
    report = {"available": len(rows), "target": limit, "examined": examined,
              "agree": counts["agreement"], "disagree": examined - counts["agreement"],
              "usable": len(usable), "mate": counts["mate"], "unusable": counts["unusable"],
              "unusableReasons": dict(Counter(s["unusable"] for item in skipped
                                              for s in item["forced"].values() if "unusable" in s)),
              "examinedSources": len({r["sourceId"] for r in rows[:examined]}),
              "usableSources": len({r["sourceId"] for r in usable}),
              "usableByGroup": dict(Counter(r["group"] for r in usable)),
              "usableByPhase": dict(Counter(r["phase"] for r in usable)),
              "datasetSha256": sha(data_path)}
    save(args.out / f"{split}-report.json", report)
    print(f"{split}: {examined} examined, {len(usable)} usable, {report['datasetSha256']}", flush=True)
    return report


def run(args):
    pools = {s: args.data / f"{s}-pool.json" for s in ("dev", "train")}
    if sha(args.teacher) != TEACHER_SHA or sha(args.model) != V4_SHA:
        raise ValueError("Teacher executable or v4 model differs from the pinned experiment")
    with league_lock(args.out):
        scripts = ("nnue_short_labels", "nnue_decisions", "nnue_decision_pairs", "nnue_teacher",
                   "nnue_teacher_v2", "openings", "run")
        config = {"schema": 1, "engineSha256": sha(args.engine), "modelSha256": V4_SHA,
                  "teacherSha256": TEACHER_SHA, "teacherNetwork": NETWORK, "teacherNodes": NODES,
                  "teacherHashMiB": 4, "threads": 1, "ms": 1000, "depth": 32, "environment": ENV,
                  "processes": "fresh per timed pick and per forced parent move",
                  "score": "exact completed forced parent score, negated only for black parents to obtain red cp",
                  "selection": "first ordinary disagreements in frozen order; even indices classical first",
                  "limits": {"train": args.train, "dev": args.dev}, "workers": args.workers,
                  "poolSha256": {s: sha(f) for s, f in pools.items()},
                  "scriptSha256": {s: sha(Path(__file__).with_name(s + ".py")) for s in scripts}}
        path = args.out / "config.json"
        if path.exists() and config != read_json(path):
            raise ValueError("Inputs or search protocol changed. Use a separate output directory.")
        save(path, config)
        os.environ.update(ENV)
        reports = {s: collect(args, s, f, config["limits"][s]) for s, f in pools.items()}
        save(args.out / "report.json", {"configSha256": sha(path), "splits": reports})


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data", type=Path, default=Path("play/learning/nnue-v5/data"))
    p.add_argument("--out", type=Path, default=Path("play/learning/nnue-v5/labels"))
    p.add_argument("--engine", type=Path, default=Path("modules/xiangqi-engine/build/nnue-eval-check/chess-cpp.exe"))
    p.add_argument("--model", type=Path, default=Path("modules/xiangqi-engine/models/xiangqi-v4.nnue"))
    p.add_argument("--teacher", type=Path, default=Path("D:/games/Fairy对弈100盘/fairy-stockfish-14.0.1-xq-bmi2.exe"))
    p.add_argument("--workers", type=int, default=6)
    p.add_argument("--train", type=int, default=160)
    p.add_argument("--dev", type=int, default=32)
    args = p.parse_args()
    if not 1 <= args.workers <= 12 or min(args.train, args.dev) <= 0:
        p.error("Expected 1–12 workers and positive target counts")
    run(args)
