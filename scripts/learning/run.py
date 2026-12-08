"""Offline self-play, Texel fitting and paired promotion for the C++ engine."""
import argparse
import hashlib
import json
import os
import random
import shutil
import subprocess
import sys
import time
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

from openings import load_pools, read_json, sample, start_key
from promotion import assess
from tactics import check_tactics
from texel import FEATURES, MODEL_VERSION, InsufficientData, load_weights, train, validation_split

REPO = Path(__file__).resolve().parents[2]
PROGRAM = "chess-cpp.exe" if os.name == "nt" else "chess-cpp"
RELEASE = REPO / "modules/xiangqi-engine/build/release"
RULES = Path(__file__).with_name("arena.mjs")
PROFILES = {
    "smoke": dict(train_pairs=10, arena_pairs=4, train_ms=30, train_depth=3, arena_ms=30, max_plies=220),
    "standard": dict(train_pairs=24, arena_pairs=24, train_ms=200, train_depth=6, arena_ms=5000, max_plies=360),
}


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=PROFILES, default="smoke")
    parser.add_argument("--league", type=Path, help="persistent directory (default: play/learning/PROFILE)")
    parser.add_argument("--engine", type=Path, help="C++ CLI executable")
    parser.add_argument("--openings", type=Path, help="JSON file with train and arena start pools")
    parser.add_argument("--initial-weights", type=Path, help="starting model when creating a league")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--rounds", type=int, default=1)
    parser.add_argument("--jobs", type=int, default=4, help="maximum simultaneous games")
    for key in PROFILES["smoke"]:
        parser.add_argument("--" + key.replace("_", "-"), type=int)
    args = parser.parse_args()
    for key, value in PROFILES[args.profile].items():
        if getattr(args, key) is None:
            setattr(args, key, value)
    for name in ("rounds", "jobs", *PROFILES["smoke"]):
        if getattr(args, name) < 1:
            parser.error(f"{name} must be positive")
    if args.train_depth > 64 or args.max_plies > 4096:
        parser.error("train depth must be <= 64 and max plies <= 4096")
    args.league = (args.league or REPO / "play/learning" / args.profile).resolve()
    args.engine = (args.engine or next((p for p in (RELEASE / PROGRAM, RELEASE / "Release" / PROGRAM)
                                        if p.is_file()), RELEASE / PROGRAM)).resolve()
    return args


def save(path, data):
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    # A status reader can briefly hold worker.json open without FILE_SHARE_DELETE.
    deadline = time.monotonic() + 2
    while True:
        try:
            temp.replace(path)
            return
        except PermissionError as error:
            if getattr(error, "winerror", None) not in (5, 32) or time.monotonic() >= deadline:
                raise
            time.sleep(0.05)


def set_weights(path, model):
    temp = path.with_suffix(".tmp")
    shutil.copyfile(model, temp)
    temp.replace(path)


@contextmanager
def league_lock(league):
    league.mkdir(parents=True, exist_ok=True)
    with (league / ".lock").open("a+b") as lock:
        if lock.tell() == 0:
            lock.write(b"0")
            lock.flush()
        lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise ValueError(f"League in use: {league}") from error
        yield


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def setup(args, pools):
    league = args.league
    if not args.engine.is_file():
        raise ValueError(f"Build the C++ engine first (npm run engine:build): {args.engine}")
    engine_hash = digest(args.engine)
    engine = league / "engines" / engine_hash / PROGRAM
    engine.parent.mkdir(parents=True, exist_ok=True)
    if not engine.exists():
        temp = engine.with_suffix(".tmp")
        shutil.copy2(args.engine, temp)
        temp.replace(engine)
    if digest(engine) != engine_hash:
        raise ValueError(f"Engine snapshot checksum mismatch: {engine}")
    pool_hash = hashlib.sha256(json.dumps(pools, sort_keys=True).encode()).hexdigest()
    config = {"version": 1, "engineSha256": engine_hash, "poolSha256": pool_hash, "profile": args.profile}
    path = league / "league.json"
    initial = league / "initial.weights"
    if path.exists():
        manifest = read_json(path)
        if any(manifest.get(k) != v for k, v in config.items()):
            raise ValueError("Engine, opening pools or profile changed. Choose a separate --league.")
        if args.initial_weights and load_weights(args.initial_weights) != load_weights(initial):
            raise ValueError("The league has a different initial model. Choose a separate --league.")
    else:
        weights = load_weights(args.initial_weights)
        initial.write_text(MODEL_VERSION + "\n" + "".join(f"{k} {v!r}\n" for k, v in zip(FEATURES, weights)),
                           encoding="utf-8")
        subprocess.run([str(engine), "eval", "start", "red", "--weights", str(initial)], check=True,
                       stdout=subprocess.DEVNULL)
        groups = {s["group"] for s in pools["train"]}
        save(path, {**config, "trainingSeed": args.seed, "validationGroups": sorted(validation_split(groups, args.seed))})
    return engine, initial


def bouts(folder, name, items, engine, a, b, search, jobs, max_plies):
    pairs = [{"id": item["id"], "opening": item} for item in items]
    directory = folder / name
    plan = {"version": 3, "engine": str(engine), "output": str(directory), "maxPlies": max_plies,
            "concurrency": jobs, "search": search, "pairs": pairs,
            "players": {k: {"name": p[0], "weights": str(p[1])} for k, p in zip(("a", "b"), (a, b))}}
    path = folder / (name.replace("/", "-") + "-plan.json")
    save(path, plan)
    print(f"{name}: {2 * len(pairs)} games, {search}, concurrent games={jobs}", flush=True)
    subprocess.run(["node", str(RULES), "--plan", str(path)], check=True)
    games = read_json(directory / "summary.json")["games"]
    return pairs, games


def train_games(folder, starts, engine, baseline, archive, args, seed, jobs):
    current = ("champion", baseline)
    split = len(starts) - len(starts) // 4 if archive else len(starts)
    batches = [("current", starts[:split], current)]
    if split < len(starts):
        previous = random.Random(seed).choice(archive)
        batches.append(("archive", starts[split:], (previous.parent.name, previous)))
    search = dict(depth=args.train_depth, timeMs=args.train_ms, threads=1)
    games = []
    for name, items, opponent in batches:
        _, batch = bouts(folder, f"selfplay/{name}", items, engine, current, opponent, search, jobs, args.max_plies)
        for game in batch:
            entry = {**game, "file": f"{name}/{game['file']}"}
            if "replayFile" in game:
                entry["replayFile"] = f"{name}/{game['replayFile']}"
            games.append(entry)
    save(folder / "selfplay/summary.json", {"version": 1, "games": games})
    return dict(Counter(g["result"] for g in games))


def generation(args, pools, engine, history, current, archive, number):
    seed = args.seed + number - 1
    train_starts = sample(pools["train"], args.train_pairs, seed)
    gate_starts = sample(pools["arena"], args.arena_pairs, seed)
    folder = args.league / f"round-{number:04}"
    folder.mkdir()
    baseline = folder / "baseline.weights"
    shutil.copyfile(current, baseline)
    cpus = (getattr(os, "process_cpu_count", os.cpu_count)() or 1)
    slots = max(1, cpus - 1)
    threads = max(1, min(8, cpus // 2)) if args.profile == "standard" else 1
    report = {"version": 1, "round": number, "seed": seed, "profile": args.profile,
              "engineSha256": engine.parent.name, "baselineSha256": digest(baseline)}
    print(f"Round {number} in {folder}", flush=True)
    report["selfplayResults"] = train_games(folder, train_starts, engine, baseline, archive, args, seed,
                                            min(args.jobs, slots))
    sources = [d / "selfplay" for d in history if (d / "selfplay/summary.json").is_file()][-2:]
    sources.append(folder / "selfplay")
    report["trainingSources"] = [p.parent.name for p in sources]
    manifest = read_json(args.league / "league.json")
    try:
        fit = train(engine, sources, folder / "training", baseline=baseline, seed=manifest["trainingSeed"],
                    validation_groups=manifest["validationGroups"], exclude_positions=map(start_key, pools["arena"]))
    except InsufficientData as error:
        report.update(status="insufficient_data", reasons=[str(error)])
        save(folder / "report.json", report)
        print(error, flush=True)
        return current
    report["loss"] = fit["loss"]
    candidate = folder / "training/candidate.weights"
    report["candidateSha256"] = digest(candidate)
    tactics = check_tactics(engine, baseline, candidate)
    save(folder / "tactics.json", tactics)
    report["tacticsPassed"] = tactics["passed"]
    search = dict(depth=32 if args.profile == "standard" else 3, timeMs=args.arena_ms, threads=threads)
    pairs, games = bouts(folder, "arena", gate_starts, engine, ("candidate", candidate), ("champion", baseline),
                         search, max(1, min(args.jobs, slots // threads)), args.max_plies)
    stats = assess(pairs, games)
    report["arena"] = stats
    reasons = []
    if args.profile != "standard" or args.arena_ms != 5000:
        reasons.append("promotion requires the standard 5000 ms arena")
    if not stats["allComplete"]:
        reasons.append("not all scheduled pairs finished")
    if stats["scoreRate"] is None or stats["scoreRate"] <= 0.5:
        reasons.append("candidate did not score above 50%")
    if stats["pValue"] is None or stats["pValue"] > 0.05:
        reasons.append("one-sided paired p-value above 0.05 or unavailable")
    if not tactics["passed"]:
        reasons.append("tactical regression")
    if fit["loss"]["validation"]["candidate"] > fit["loss"]["validation"]["baseline"]:
        reasons.append("validation loss increased")
    if load_weights(candidate) == load_weights(baseline):
        reasons.append("weights unchanged")
    status = ("smoke_only" if args.profile == "smoke" else "retained") if reasons else "promoted"
    report.update(status=status, reasons=reasons)
    # A completed report is the commit point. On restart rebuild champion.weights
    # from immutable promoted snapshots even if interrupted during the mirror copy.
    save(folder / "report.json", report)
    print(json.dumps({k: report[k] for k in ("status", "loss", "arena", "tacticsPassed", "reasons")}), flush=True)
    return candidate if status == "promoted" else current


def run(args):
    pools = load_pools(REPO, args.openings)
    with league_lock(args.league):
        engine, current = setup(args, pools)
        history = sorted((p for p in args.league.glob("round-*") if p.is_dir() and p.name[6:].isdigit()),
                         key=lambda p: int(p.name[6:]))
        archive = []
        for folder in history:
            record = folder / "report.json"
            if record.is_file() and read_json(record)["status"] == "promoted":
                archive.append(folder / "baseline.weights")
                current = folder / "training/candidate.weights"
        champion = args.league / "champion.weights"
        set_weights(champion, current)
        first = int(history[-1].name[6:]) + 1 if history else 1
        for number in range(first, first + args.rounds):
            model = generation(args, pools, engine, history, current, archive, number)
            folder = args.league / f"round-{number:04}"
            if model != current:
                set_weights(champion, model)
                archive.append(folder / "baseline.weights")
                current = model
            history.append(folder)


if __name__ == "__main__":
    try:
        run(arguments())
    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
