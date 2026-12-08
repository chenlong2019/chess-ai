"""Start, inspect or pause a persistent batch of C++ self-play games."""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from batch_train import train_batch
from openings import load_pools, read_json, sample, start_key
from run import FEATURES, MODEL_VERSION, PROGRAM, RELEASE, REPO, RULES, digest, league_lock, save
from texel import load_weights, validation_split


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def settings(args):
    cpus = getattr(os, "process_cpu_count", os.cpu_count)() or 1
    budget = max(1, cpus * 3 // 4)
    threads = args.threads or min(4, budget)
    jobs = args.jobs or max(1, budget // threads)
    if jobs * threads > cpus or threads > 32:
        raise ValueError(f"Requested {jobs} games x {threads} threads on {cpus} logical processors")
    return {"games": args.games or 200, "seed": args.seed if args.seed is not None else 1,
            "jobs": jobs, "threads": threads, "move_ms": args.move_ms or 60000, "depth": args.depth or 64}


def select_starts(pool, count, seed, validation):
    # Front-load a late historical position from each fold so the first usable
    # training snapshot need not wait for two full-length opening games.
    first = []
    for held_out in (False, True):
        choices = [s for s in pool if (s["group"] in validation) == held_out and s["moves"]]
        if choices and len(first) < count:
            first.append(max(choices, key=lambda s: len(s["moves"])))
    remaining = [s for s in pool if s not in first]
    return first + (sample(remaining, count - len(first), seed) if count > len(first) else [])


def prepare(root, args):
    manifest_path = root / "batch.json"
    plan_path = root / "plan.json"
    weights = root / "baseline.weights"
    frozen = root / PROGRAM
    if manifest_path.exists():
        manifest = read_json(manifest_path)
        if manifest.get("format") != "xiangqi-selfplay-batch" or manifest.get("version") != 1:
            raise ValueError(f"Unrecognized batch: {root}")
        for key, value in manifest["config"].items():
            if getattr(args, key) is not None and getattr(args, key) != value:
                raise ValueError(f"This batch has frozen {key}={value}; use another directory for another plan")
        if (digest(frozen) != manifest["engineSha256"] or digest(weights) != manifest["baselineSha256"]
                or digest(plan_path) != manifest["planSha256"]):
            raise ValueError("A frozen batch input was modified")
        if args.weights and load_weights(args.weights) != load_weights(weights):
            raise ValueError("This batch uses different weights")
        if args.engine and digest(args.engine) != manifest["engineSha256"]:
            raise ValueError("This batch uses a different engine")
        if args.openings and digest(args.openings) != manifest["openingsSha256"]:
            raise ValueError("This batch uses a different opening pool")
        return
    marker = root / ".initializing"
    if not marker.exists() and any(p.name != ".lock" for p in root.iterdir()):
        raise ValueError(f"Choose an empty batch directory inside {root.parent}")
    cfg = settings(args)
    engine = args.engine or next((p for p in (RELEASE / PROGRAM, RELEASE / "Release" / PROGRAM) if p.is_file()), None)
    if not engine:
        raise ValueError("Build the engine with npm run engine:build")
    formal = REPO / "play/learning/standard/champion.weights"
    values = load_weights(args.weights or (formal if formal.is_file() else None))
    pools = load_pools(REPO, args.openings, stride=1)
    validation = validation_split((s["group"] for s in pools["train"]), cfg["seed"])
    starts = select_starts(pools["train"], cfg["games"], cfg["seed"], validation)
    marker.touch()
    shutil.copy2(engine, frozen)
    weights.write_text(MODEL_VERSION + "\n" + "".join(f"{k} {v!r}\n" for k, v in zip(FEATURES, values)), encoding="utf-8")
    subprocess.run([str(frozen), "eval", "start", "red", "--weights", str(weights)], check=True, stdout=subprocess.DEVNULL)
    model = str(weights) if any(values) else None
    plan = {"version": 3, "resume": True, "singleGamePerStart": True,
            "engine": str(frozen), "output": str(root / "games"), "pauseFile": str(root / "pause.request"),
            "search": {"depth": cfg["depth"], "timeMs": cfg["move_ms"], "threads": cfg["threads"]},
            "concurrency": cfg["jobs"], "maxPlies": 2048,
            "players": {key: {"name": "champion", "weights": model} for key in ("a", "b")},
            "pairs": [{"id": s["id"], "opening": s} for s in starts]}
    save(plan_path, plan)
    save(manifest_path, {"format": "xiangqi-selfplay-batch", "version": 1, "createdAt": now(), "config": cfg,
                         "engineSha256": digest(frozen), "baselineSha256": digest(weights), "planSha256": digest(plan_path),
                         "openingsSha256": digest(args.openings) if args.openings else None,
                         "games": cfg["games"], "seed": cfg["seed"], "validationGroups": sorted(validation),
                         "excludedPositions": sorted(start_key(s) for s in pools["arena"])})
    marker.unlink()


def worker_active(root):
    try:
        with league_lock(root / ".worker"):
            return False
    except ValueError:
        return True


def worker(root, token):
    with league_lock(root / ".worker"):
        state = {"token": token, "pid": os.getpid(), "startedAt": now()}

        def update(phase, **fields):
            save(root / "worker.json", {**state, "state": phase, "updatedAt": now(), **fields})

        update("starting")
        try:
            for attempt in range(1, 4):
                command = ["node", str(RULES), "--plan", str(root / "plan.json"), "--supervised"]
                with subprocess.Popen(command, stdin=subprocess.PIPE, cwd=REPO) as proc:
                    update("playing", arenaPid=proc.pid, attempt=attempt)
                    code = proc.wait()
                if code == 0:
                    break
                if attempt == 3:
                    raise RuntimeError(f"Arena returned {code} after {attempt} attempts; see batch.log")
                print(f"{now()} Arena exited {code}; resuming saved games in 5 s", flush=True)
                time.sleep(5)
            summary = read_json(root / "games/summary.json")
            if not summary["complete"]:
                if not (root / "pause.request").exists():
                    raise RuntimeError("Arena stopped before finishing without a pause request")
                update("paused")
                return
            update("training")
            # A manual snapshot may be being fitted while the final game ends.
            while True:
                try:
                    training = train_batch(root)
                    break
                except ValueError as error:
                    if str(error) != f"League in use: {root / 'training'}":
                        raise
                    time.sleep(2)
            update("complete", training=training)
        except Exception as error:
            update("failed", error=str(error))
            raise


def status(root):
    manifest = read_json(root / "batch.json")
    is_active = worker_active(root)
    state = read_json(root / "worker.json") if (root / "worker.json").exists() else {}
    phase = state.get("state", "ready")
    if not is_active and phase in ("starting", "playing", "training"):
        phase = "interrupted"
    elif is_active and (root / "pause.request").exists() and phase == "playing":
        phase = "pausing"
    summary = root / "games/summary.json"
    games = read_json(summary)["games"] if summary.exists() else []
    ended = {g["file"] for g in games}
    checkpoints = []
    for path in sorted((root / "games/.checkpoints").glob("*.json")):
        if path.name in ended:
            continue
        try:
            check = read_json(path)
        except FileNotFoundError:
            continue  # the arena published this game during the status query
        checkpoints.append({"file": path.name, "opening": check["pairId"], "playedPlies": len(check["timeline"])})
    return {"state": phase, "batch": str(root), "planned": manifest["games"], "finished": len(games),
            "readyForTraining": sum(g["result"] != "*" for g in games), "checkpoints": checkpoints,
            "config": manifest["config"], **{k: state[k] for k in ("pid", "arenaPid", "training", "error") if k in state}}


def start(root, args):
    with league_lock(root):
        prepare(root, args)
        if worker_active(root):
            return status(root)
        state_file = root / "worker.json"
        if state_file.exists() and read_json(state_file)["state"] == "complete":
            return status(root)
        (root / "pause.request").unlink(missing_ok=True)
        token = uuid.uuid4().hex
        flags = ({"creationflags": subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP}
                 if os.name == "nt" else {"start_new_session": True})
        with (root / "batch.log").open("ab", buffering=0) as log:
            proc = subprocess.Popen([sys.executable, "-u", str(Path(__file__).resolve()), "worker", str(root), token],
                                    cwd=REPO, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, **flags)
        for _ in range(120):
            if state_file.exists() and read_json(state_file).get("token") == token:
                return status(root)
            if proc.poll() is not None:
                raise RuntimeError(f"Worker failed to start; see {root / 'batch.log'}")
            time.sleep(0.1)
        raise RuntimeError(f"No startup acknowledgement yet; check status and {root / 'batch.log'}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    launch = commands.add_parser("start", help="start in the background, or resume the frozen schedule")
    for name, high in (("games", None), ("jobs", None), ("threads", 32), ("move-ms", 60000), ("depth", 64)):
        def number(value, limit=high):
            n = int(value)
            if n < 1 or (limit is not None and n > limit):
                raise argparse.ArgumentTypeError("value outside supported range")
            return n
        launch.add_argument("--" + name, type=number)
    launch.add_argument("--seed", type=int)
    for field in ("engine", "weights", "openings"):
        launch.add_argument("--" + field, type=Path)
    for command in (launch, commands.add_parser("status"), commands.add_parser("pause"), commands.add_parser("worker")):
        command.add_argument("directory", type=Path)
    commands.choices["worker"].add_argument("token")
    args = parser.parse_args()
    root = args.directory.resolve()
    if args.action == "worker":
        worker(root, args.token)
        return
    if args.action == "start":
        result = start(root, args)
    else:
        if not (root / "batch.json").is_file():
            raise ValueError(f"No self-play batch in {root}")
        if args.action == "pause":
            with league_lock(root):
                (root / "pause.request").touch()
        result = status(root)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
