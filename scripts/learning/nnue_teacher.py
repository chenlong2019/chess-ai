"""Label a frozen set of finished Xiangqi games using Fairy-Stockfish large-board UCI."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import re
import statistics
import subprocess
import threading

from openings import BOARD, START, read_json
from run import league_lock, save
from texel import OUTCOMES


BLOCK = 64
QUIET_CUTOFF = 50  # Avoid the final ten plies before the project's 60-ply draw.
SCHEMA = 1


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def snapshot(batches, teacher, nodes, work):
    config = {"version": SCHEMA, "batches": [str(p.resolve()) for p in batches], "teacherSha256": sha(teacher),
              "nodes": nodes, "blockSize": BLOCK, "quietCutoff": QUIET_CUTOFF,
              "variant": "xiangqi", "threads": 1, "hashMiB": 4, "useNNUE": False}
    path = work / "snapshot.json"
    if path.exists():
        frozen = read_json(path)
        if config != frozen["config"]:
            raise ValueError("Teacher or batch configuration changed. Choose a new output path.")
        return frozen
    files, reserved = [], set()
    for batch in batches:
        manifest = read_json(batch / "batch.json")
        if manifest.get("format") != "xiangqi-selfplay-batch":
            raise ValueError(f"Unrecognized batch: {batch}")
        reserved.update(tuple(key) for key in manifest["excludedPositions"])
        for entry in read_json(batch / "games/summary.json")["games"]:
            if entry["result"] not in OUTCOMES:
                continue
            name = entry["file"]
            if not re.fullmatch(r"pair-\d+-red-[ab]\.json", name):
                raise ValueError(f"Unexpected record name: {name}")
            source = (batch / "games" / name).resolve()
            files.append({"file": str(source), "sha256": sha(source), "group": entry["group"], "result": entry["result"]})
    if not files:
        raise ValueError("No adjudicated games in the selected batch summaries")
    frozen = {"config": config, "files": files, "reserved": sorted(reserved)}
    save(path, frozen)
    return frozen


def collect(frozen):
    positions, counts = {}, Counter()
    reserved = {tuple(key) for key in frozen["reserved"]}
    for source in frozen["files"]:
        path = Path(source["file"])
        if sha(path) != source["sha256"]:
            raise ValueError(f"Completed record changed: {path}")
        game = read_json(path)
        data, moves = game["learning"], game["moves"]
        board, turn = game.get("setup") or START, game["initialTurn"]
        prefix, line = data["prefixPlies"], data["timeline"]
        if (not BOARD.fullmatch(board) or turn not in ("red", "black") or prefix < 0
                or len(moves) != prefix + len(line)
                or (data["group"], data["result"]) != (source["group"], source["result"])):
            raise ValueError(f"Invalid completed record: {path}")
        cells = [list(rank) for rank in board.split("/")]
        quiet, repeated, seen, used = 0, False, set(), set()
        for i, (side, x, y, u, v) in enumerate(moves):
            if side != turn or not (0 <= x < 9 and 0 <= u < 9 and 0 <= y < 10 and 0 <= v < 10):
                raise ValueError(f"Invalid move at {path}:{i+1}")
            piece, capture = cells[y][x], cells[v][u]
            if (piece == "0" or (int(piece, 16) <= 7) != (turn == "red")
                    or (capture != "0" and (int(capture, 16) <= 7) == (turn == "red"))):
                raise ValueError(f"Invalid piece at {path}:{i+1}")
            key = ("/".join("".join(rank) for rank in cells), turn)
            repeated |= key in seen
            seen.add(key)
            if i >= prefix:
                step = line[i-prefix]
                if (step["board"], step["turn"]) != key or step["ply"] != i+1 or step["code"] != f"{x}{y}{u}{v}":
                    raise ValueError(f"Timeline mismatch at {path}:{i+1}")
                counts["visits"] += 1
                if key in reserved:
                    counts["reservedVisits"] += 1
                elif quiet >= QUIET_CUTOFF:
                    counts["clockVisits"] += 1
                elif repeated:
                    counts["repeatHistoryVisits"] += 1
                elif key not in used:
                    used.add(key)
                    groups, outcomes = positions.setdefault(key, (set(), []))
                    groups.add(data["group"])
                    outcomes.append(OUTCOMES[data["result"]])
            cells[y][x], cells[v][u] = "0", piece
            turn = "black" if turn == "red" else "red"
            if capture != "0":
                quiet, repeated = 0, False
                seen.clear()
            else:
                quiet += 1
        if turn != game["turn"]:
            raise ValueError(f"Final side mismatch at {path}")
    return [{"board": board, "turn": turn, "group": min(groups), "groups": sorted(groups),
             "resultRed": statistics.mean(outcomes)}
            for (board, turn), (groups, outcomes) in sorted(positions.items())], counts


def fen(board, turn):
    placement = "".join("0RNBAKCPrnbakcp"[int(p, 16)] if p != "/" else "/" for p in board)
    return re.sub("0+", lambda m: str(len(m[0])), placement) + (" w" if turn == "red" else " b") + " - - 0 1"


def send(proc, command):
    proc.stdin.write(command + "\n")
    proc.stdin.flush()


def until(proc, prefix):
    for raw in proc.stdout:
        line = raw.strip()
        yield line
        if line.startswith(prefix):
            return
    raise RuntimeError(f"Teacher exited before {prefix}")


def label(proc, row, budget):
    send(proc, "ucinewgame\nisready")
    list(until(proc, "readyok"))
    return evaluate_history(proc, "position fen " + fen(row["board"], row["turn"]), row["turn"], budget)


def evaluate_history(proc, position_command, turn, budget):
    send(proc, position_command)
    send(proc, f"go nodes {budget}")
    exact = None
    mate = False
    for line in until(proc, "bestmove"):
        if line.startswith("bestmove"):
            if line.split()[1] in ("(none)", "0000"):
                return {"skip": "terminal"}
            break
        if not line.startswith("info depth ") or " pv " not in line:
            continue
        score = re.search(r"\bscore (cp|mate) (-?\d+)\b", line)
        nodes = re.search(r"\bnodes (\d+)", line)
        if not score or not nodes:
            continue
        mate = score[1] == "mate"
        # A time/node interruption can emit an incomplete deeper iteration,
        # also when its score does not carry an explicit bound flag.
        if int(nodes[1]) >= budget or "upperbound" in line or "lowerbound" in line:
            continue
        exact = (score[1], int(score[2]), int(line.split()[2]), int(nodes[1]))
    if mate or (exact and exact[0] == "mate"):
        return {"skip": "mate"}
    if not exact:
        return {"skip": "noExactIteration"}
    _, cp, depth, count = exact
    return {"teacherCpRed": cp if turn == "red" else -cp, "depth": depth, "nodes": count}


def label_block(teacher, rows, budget, path):
    if path.exists():
        return
    with subprocess.Popen([str(teacher)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding="utf-8", errors="replace") as proc:
        # Bound even a malformed UCI engine which never emits readyok or bestmove.
        watchdog = threading.Timer(max(120, len(rows) * budget / 10000), proc.kill)
        watchdog.start()
        try:
            send(proc, "uci")
            options = list(until(proc, "uciok"))
            if not any(line.startswith("option name UCI_Variant ") and " var xiangqi " in line+" " for line in options):
                raise ValueError("Teacher does not advertise Fairy-Stockfish's xiangqi variant")
            ident = next(line[8:] for line in options if line.startswith("id name "))
            send(proc, "setoption name UCI_Variant value xiangqi\nsetoption name Threads value 1\n"
                       "setoption name Hash value 4\nsetoption name Use NNUE value false")
            labels = [label(proc, row, budget) for row in rows]
            send(proc, "quit")
            proc.wait(timeout=10)
            if proc.returncode:
                raise RuntimeError(f"Teacher exited with status {proc.returncode}")
        finally:
            watchdog.cancel()
            if proc.poll() is None:
                proc.kill()
    save(path, {"teacher": ident, "labels": labels})


def run(teacher, batches, output, nodes, workers):
    work = output.with_suffix(".teacher")
    output.parent.mkdir(parents=True, exist_ok=True)
    with league_lock(work):
        frozen = snapshot(batches, teacher, nodes, work)
        rows, visits = collect(frozen)
        label_rows(teacher, output, nodes, workers, frozen, rows, visits)


def label_rows(teacher, output, nodes, workers, frozen, rows, visits, extra=None):
    work = output.with_suffix(".teacher")
    blocks = [(rows[i:i+BLOCK], work / f"block-{i//BLOCK:05d}.json") for i in range(0, len(rows), BLOCK)]
    if not blocks:
        raise ValueError("No positions passed the rule filters")
    print(f"{len(frozen['files'])} games, {len(rows)} distinct eligible boards, {len(blocks)} teacher blocks", flush=True)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        jobs = [pool.submit(label_block, teacher, part, nodes, path) for part, path in blocks if not path.exists()]
        for i, job in enumerate(as_completed(jobs), 1):
            job.result()
            if i % 10 == 0 or i == len(jobs):
                print(f"Teacher blocks {len(blocks)-len(jobs)+i}/{len(blocks)}", flush=True)
    skipped, depths = Counter(), []
    temp = output.with_suffix(".jsonl.tmp")
    with temp.open("w", encoding="utf-8", newline="\n") as stream:
        for part, path in blocks:
            cache = read_json(path)
            for row, stats in zip(part, cache["labels"], strict=True):
                if "skip" in stats:
                    skipped[stats["skip"]] += 1
                else:
                    depths.append(stats["depth"])
                    stream.write(json.dumps({**row, **stats}, ensure_ascii=False) + "\n")
    if not depths:
        raise ValueError("Teacher returned no trainable scores")
    temp.replace(output)
    report = {**frozen["config"], "teacher": cache["teacher"], "sourceGames": len(frozen["files"]),
              "visits": dict(visits), "eligibleUnique": len(rows), "skipped": dict(skipped),
              "labeled": len(depths), "depthMinMedianMax": [min(depths), statistics.median(depths), max(depths)],
              "datasetSha256": sha(output)}
    if extra:
        report.update(extra)
    save(output.with_suffix(".metadata.json"), report)
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--teacher", type=Path, required=True)
    parser.add_argument("--batch", type=Path, action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--nodes", type=int, default=8192)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    if args.nodes < 128 or args.workers < 1 or args.output.suffix != ".jsonl":
        parser.error("Expected --nodes >= 128, --workers >= 1 and a .jsonl output path.")
    run(args.teacher.resolve(), args.batch, args.output, args.nodes, args.workers)
