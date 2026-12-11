"""Frozen four-evaluator Xiangqi move comparison at the app's one-second search budget."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import random
import shutil
import statistics
from types import SimpleNamespace

from nnue_decisions import history, search
from nnue_short_labels import ENV, NETWORK, NODES, TEACHER_SHA, V4_SHA, forced_score
from nnue_teacher import sha
from openings import read_json
from run import league_lock, save


ROOT = Path(__file__).resolve().parents[2]
EXPERIMENT = ROOT / "play/learning/nnue-v5"
PHASES = ("opening", "middlegame", "endgame")
MODELS = ("classical", "v4", "head", "hidden")
BASE_PAIRS = (("head", "v4"), ("hidden", "v4"), ("head", "classical"), ("hidden", "classical"),
              ("v4", "classical"), ("hidden", "head"))
DEEP_NODES = 524288
BOOTSTRAP = 10000


def freeze(path, value):
    if path.exists():
        if read_json(path) != value:
            raise ValueError(f"Different frozen settings in {path}. Use a new output directory.")
    else:
        save(path, value)


def prepare(args):
    rows = read_json(args.input)["rows"]
    counts = Counter(row["phase"] for row in rows)
    if counts != Counter({p: 24 for p in PHASES}):
        raise ValueError(f"Expected 24 independent games per phase: {counts}")
    if len({r["sourceId"] for r in rows}) != len(rows) or len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Expected one position per distinct source game")
    # Interleave phases, rotating the first evaluator separately within each phase.
    groups = [sorted((r for r in rows if r["phase"] == phase), key=lambda r: r["id"]) for phase in PHASES]
    tasks = []
    for cycle, trio in enumerate(zip(*groups, strict=True)):
        for phase_index, row in enumerate(trio):
            history(row)
            start = (cycle + phase_index) % len(MODELS)
            tasks.append({"row": row, "order": list(MODELS[start:] + MODELS[:start])})
    scripts = ("nnue_short_arena", "nnue_short_labels", "nnue_decisions", "nnue_decision_pairs", "nnue_teacher",
               "nnue_teacher_v2", "openings", "run")
    plan = {
        "version": 1, "sourceSha256": sha(args.input), "engineSha256": sha(args.engine), "v4Sha256": V4_SHA,
        "scriptSha256": {s: sha(Path(__file__).with_name(s + ".py")) for s in scripts},
        "protocolSha256": sha(args.protocol), "searchWorkers": args.workers,
        "teacherSha256": TEACHER_SHA, "teacherNetwork": NETWORK, "teacherHashMiB": 4,
        "threads": 1, "engineMs": 1000, "depthLimit": 32, "engineEnvironment": ENV,
        "teacherNodes": NODES, "confirmationNodes": DEEP_NODES,
        "confirmationPairs": ["dev-selected-primary vs v4", "dev-selected-primary vs classical"],
        "metric": "Difference of exact same-parent forced-move cp scores for the side to move. "
                  "Identical moves count as zero. Mate and history/verification failures reported separately.",
        "ci": f"{BOOTSTRAP} phase-stratified source-game resamples of the finite paired mean, seed 1357911",
        "tasks": tasks,
    }
    freeze(args.output / "plan.json", plan)


def snapshot(source, destination, expected):
    if sha(source) != expected:
        raise ValueError(f"Incorrect SHA-256 for {source}")
    if not destination.exists():
        temp = destination.with_suffix(destination.suffix + ".tmp")
        shutil.copy2(source, temp)
        temp.replace(destination)
    if sha(destination) != expected:
        raise ValueError(f"Incorrect SHA-256 for snapshot {destination}")


def pin_artifacts(args, plan):
    if not (args.head and args.hidden and args.primary):
        raise ValueError("Freeze requires --head PATH SHA256, --hidden PATH SHA256 and --primary")
    sources = {"engine": (args.engine, plan["engineSha256"]), "teacher": (args.teacher, TEACHER_SHA),
               "v4": (args.v4, V4_SHA), "head": (Path(args.head[0]), args.head[1].lower()),
               "hidden": (Path(args.hidden[0]), args.hidden[1].lower())}
    files = {}
    folder = args.output / "artifacts"
    folder.mkdir(exist_ok=True)
    for name, (source, expected) in sources.items():
        dest = folder / (name + source.suffix)
        snapshot(source, dest, expected)
        files[name] = {"file": dest.name, "sha256": expected}
    freeze(args.output / "artifacts.json", {"planSha256": sha(args.output / "plan.json"),
                                           "primary": args.primary, "artifacts": files})


def batch(args, stage, plan, models, primary):
    if stage == "search" and args.workers != plan["searchWorkers"]:
        raise ValueError("Timed searches must use the frozen worker count")
    folder = args.output / stage
    folder.mkdir(exist_ok=True)
    stamp = sha(args.output / "artifacts.json")
    deep = stage == "confirm"
    budget = DEEP_NODES if deep else NODES
    def one(item):
        index, task = item
        row = task["row"]
        filename = f"{index:04}.json"
        path = folder / filename
        header = {"id": row["id"], "sourceId": row["sourceId"], "phase": row["phase"], "artifactsSha256": stamp}
        if stage != "search":
            searched = args.output / "search" / filename
            entry = read_json(searched)
            if any(entry.get(k) != v for k, v in header.items()) or entry["order"] != task["order"]:
                raise ValueError(f"Search result did not match frozen plan: {searched}")
            picks = entry["picks"]
            names = (primary, "v4", "classical") if deep else MODELS
            header.update({"searchSha256": sha(searched), "teacherNodes": budget,
                           "picks": {k: picks[k] for k in names}})
        if path.exists():
            cached = read_json(path)
            if any(cached.get(k) != v for k, v in header.items()):
                raise ValueError(f"Stale cache in {path}")
            return cached
        if stage == "search":
            picks = {}
            for name in task["order"]:
                opts = SimpleNamespace(engine=models["engine"], model=models.get(name))
                picks[name] = search(opts, row, "classical" if name == "classical" else "nnue", 32, 1000)
                if picks[name]["threads"] != 1 or ("legalMoves" in row and picks[name]["move"] not in row["legalMoves"]):
                    raise ValueError(f"Unexpected one-thread move for {row['id']}: {picks[name]}")
            result = {**header, "order": task["order"], "picks": picks}
        else:
            moves = sorted({pick["move"] for pick in header["picks"].values()})
            # A shared move is identical by construction; no teacher score is needed.
            forced = {m: forced_score(models["teacher"], row, m, budget) for m in moves} if len(moves) > 1 else {}
            result = {**header, "forced": forced}
        save(path, result)
        return result
    with ThreadPoolExecutor(args.workers) as pool:
        result = []
        for n, row in enumerate(pool.map(one, enumerate(plan["tasks"])), 1):
            result.append(row)
            if n % 12 == 0:
                print(stage, n, "/", len(plan["tasks"]), flush=True)
    return result


def paired_stats(rows, candidate, reference):
    strata = defaultdict(list)
    mate, unusable, identical = [], [], 0
    for r in rows:
        a, b = (r["picks"][k]["move"] for k in (candidate, reference))
        if a == b:
            identical += 1
            strata[r["phase"]].append(0)
            continue
        x, y = (r["forced"][k] for k in (a, b))
        if "unusable" in x or "unusable" in y:
            unusable.append({"id": r["id"], candidate: x.get("unusable"), reference: y.get("unusable")})
        elif x["unit"] == "mate" or y["unit"] == "mate":
            mate.append({"id": r["id"], candidate: [x["unit"], x["value"]], reference: [y["unit"], y["value"]]})
        else:
            strata[r["phase"]].append(x["value"] - y["value"])
    values = [v for group in strata.values() for v in group]
    # Exactly one independent row per game was enforced when the plan was written.
    rng = random.Random(1357911)
    if values:
        means = sorted(sum(sum(rng.choices(g, k=len(g))) for g in strata.values()) / len(values)
                       for _ in range(BOOTSTRAP))
        cutoffs = statistics.quantiles(means, n=40, method="inclusive")
        lo, hi = cutoffs[0], cutoffs[-1]
    return {"total": len(rows), "sameMove": identical, "finiteOrIdentical": len(values),
            "meanDeltaCp": statistics.mean(values) if values else None,
            "mean95PercentInterval": [lo, hi] if values else None,
            "better": sum(d > 0 for d in values), "equal": values.count(0), "worse": sum(d < 0 for d in values),
            "lossAtLeast150Cp": sum(d <= -150 for d in values), "gainAtLeast150Cp": sum(d >= 150 for d in values),
            "mate": mate, "unusable": unusable}


def report(folder, stage, rows, primary):
    pairs = ((primary, "v4"), (primary, "classical")) if stage == "confirm" else BASE_PAIRS
    def comparisons(subset):
        return {f"{a}-vs-{b}": paired_stats(subset, a, b) for a, b in pairs}
    summary = {"primary": primary, "artifactsSha256": sha(folder / "artifacts.json"),
               "teacherNodes": rows[0]["teacherNodes"], "overall": comparisons(rows),
               "phases": {p: comparisons([r for r in rows if r["phase"] == p]) for p in PHASES}}
    if stage == "judge":
        summary["timing"] = {k: {f"median{m.title()}": statistics.median(r["picks"][k][m] for r in rows)
                                 for m in ("ms", "depth", "nodes")} for k in MODELS}
    save(folder / f"{stage}-report.json", summary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("prepare", "freeze", "search", "judge", "confirm", "run"))
    parser.add_argument("--input", type=Path, default=EXPERIMENT / "data/blind.json")
    parser.add_argument("--protocol", type=Path, default=EXPERIMENT / "protocol.json")
    parser.add_argument("--output", type=Path, default=EXPERIMENT / "blind")
    parser.add_argument("--engine", type=Path, default=ROOT / "modules/xiangqi-engine/build/nnue-eval-check/chess-cpp.exe")
    parser.add_argument("--v4", type=Path, default=ROOT / "modules/xiangqi-engine/models/xiangqi-v4.nnue")
    parser.add_argument("--teacher", type=Path, default=Path("D:/games/Fairy对弈100盘/fairy-stockfish-14.0.1-xq-bmi2.exe"))
    parser.add_argument("--head", nargs=2, metavar=("MODEL", "SHA256"))
    parser.add_argument("--hidden", nargs=2, metavar=("MODEL", "SHA256"))
    parser.add_argument("--primary", choices=("head", "hidden"))
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    if args.workers < 1:
        parser.error("--workers must be positive")
    with league_lock(args.output):
        if args.stage == "prepare":
            prepare(args)
            return
        plan_path = args.output / "plan.json"
        plan = read_json(plan_path)
        if any(sha(Path(__file__).with_name(s + ".py")) != h for s, h in plan["scriptSha256"].items()):
            raise ValueError("Frozen experiment script checksum mismatch")
        if args.stage == "freeze":
            pin_artifacts(args, plan)
            return
        lock = read_json(args.output / "artifacts.json")
        if lock["planSha256"] != sha(plan_path):
            raise ValueError("Frozen plan checksum mismatch")
        models = {k: args.output / "artifacts" / v["file"] for k, v in lock["artifacts"].items()}
        if any(sha(path) != lock["artifacts"][k]["sha256"] for k, path in models.items()):
            raise ValueError("Frozen artifact checksum mismatch")
        os.environ.update(ENV)
        for stage in (("search", "judge", "confirm") if args.stage == "run" else (args.stage,)):
            rows = batch(args, stage, plan, models, lock["primary"])
            if stage in ("judge", "confirm"):
                report(args.output, stage, rows, lock["primary"])


if __name__ == "__main__":
    main()
