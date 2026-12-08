"""Freeze an expanded NNUE distillation set and isolate the original evaluation sources."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import random
import re
import subprocess
import threading

from nnue_teacher import QUIET_CUTOFF, collect, label_rows, send, sha, snapshot, until
from openings import GATE_RECORDS, START, read_json, start_key
from run import league_lock, save
from tactics import _puzzles


# Fairy-Stockfish uses ranks 1..10 in its xiangqi UCI variant.
FAMILIES = {"central-cannon": "b3e3", "horse": "b1c3", "elephant": "c1e3",
            "advisor": "d1e2", "pawn": "c4c5", "river-cannon": "b3b5"}
CHALLENGE = "teacher-lines-elephant"
SWAP = str.maketrans("123456789abcde", "89abcde1234567")
UCI_MOVE = re.compile(r"([a-i])(10|[1-9])([a-i])(10|[1-9])\Z")
ROOT = Path(__file__).resolve().parents[2]


def canonical(board, turn):
    mirror = "/".join(rank[::-1] for rank in board.split("/"))
    other = "black" if turn == "red" else "red"
    return min((board, turn), (mirror, turn), (board[::-1].translate(SWAP), other),
               (mirror[::-1].translate(SWAP), other))


def play(board, turn, x, y, u, v):
    a, b = y * 10 + x, v * 10 + u
    moving, victim = board[a], board[b]
    if moving == "0" or (int(moving, 16) <= 7) != (turn == "red") or (
            victim != "0" and (int(victim, 16) <= 7) == (turn == "red")):
        raise ValueError("Invalid move or side")
    ranks = list(board)
    ranks[a], ranks[b] = "0", moving
    return "".join(ranks), "black" if turn == "red" else "red", victim != "0"


def uci_coords(move):
    m = UCI_MOVE.fullmatch(move)
    if not m:
        raise ValueError("Invalid xiangqi UCI move: " + move)
    return ord(m[1])-97, 10-int(m[2]), ord(m[3])-97, 10-int(m[4])


def record_keys(path):
    game = read_json(path)
    board, turn = game.get("setup") or START, game.get("initialTurn", "red")
    yield canonical(board, turn)
    for side, x, y, u, v in game["moves"]:
        if turn != side:
            raise ValueError("Side mismatch in " + str(path))
        board, turn, _ = play(board, turn, x, y, u, v)
        yield canonical(board, turn)


def generate_line(teacher, group, number, work, seed):
    path = work / f"line-{group}-{number}.json"
    if path.exists():
        return read_json(path)
    start = FAMILIES[group]
    rng = random.Random(f"{seed}:{group}:{number}")
    moves, seen = [start], {(START, "red")}
    board, turn, _ = play(START, "red", *uci_coords(start))
    line, quiet = [], 1
    with subprocess.Popen([str(teacher)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding="utf-8", errors="replace") as proc:
        watchdog = threading.Timer(120, proc.kill)
        watchdog.start()
        try:
            send(proc, "uci")
            list(until(proc, "uciok"))
            send(proc, "setoption name UCI_Variant value xiangqi\nsetoption name Hash value 4\n"
                       "setoption name Threads value 1\nsetoption name Use NNUE value false\n"
                       "setoption name MultiPV value 4\nucinewgame\nisready")
            list(until(proc, "readyok"))
            while len(moves) <= 120 and (board, turn) not in seen and quiet < QUIET_CUTOFF:
                seen.add((board, turn))
                send(proc, "position startpos moves " + " ".join(moves) + "\ngo depth 2")
                choices = []
                for info in until(proc, "bestmove"):
                    if info.startswith("info depth 2 ") and " pv " in info:
                        move = info.split(" pv ", 1)[1].split()[0]
                        if move not in choices:
                            choices.append(move)
                if not choices:  # Terminal position, omit it from ordinary score labels.
                    break
                if len(moves) >= 5 and (len(moves) + number) % 2 == 0:
                    line.append({"board": board, "turn": turn})
                if len(moves) == 120:
                    break
                move = rng.choices(choices, weights=[4, 3, 2, 1][:len(choices)])[0]
                board, turn, captured = play(board, turn, *uci_coords(move))
                quiet = 0 if captured else quiet + 1
                moves.append(move)
            send(proc, "quit")
            if proc.wait(timeout=10):
                raise RuntimeError("Teacher exited abnormally")
        finally:
            watchdog.cancel()
            if proc.poll() is None:
                proc.kill()
    data = {"group": "teacher-lines-"+group, "number": number, "uciMoves": moves, "positions": line}
    save(path, data)
    return data


def compose(rows, lines, blocked, protected):
    # Keep every source associated with a position, including its reflections.
    # On a mixed class the trainer can then remove the entire observation.
    by_key, skipped = {}, 0
    for row in rows:
        key = canonical(row["board"], row["turn"])
        if key in blocked:
            skipped += 1
            continue
        existing = by_key.setdefault(key, {**row, "groups": set()})
        existing["groups"].update(row["groups"])
    for line in lines:
        for row in line["positions"]:
            key = canonical(row["board"], row["turn"])
            if key in blocked:
                skipped += 1
                continue
            existing = by_key.setdefault(key, {**row, "groups": set()})
            existing["groups"].add(line["group"])
    for key, row in by_key.items():
        row["groups"] = sorted(row["groups"] | protected.get(key, set()))
        row["group"] = row["groups"][0]
    return [by_key[k] for k in sorted(by_key)], skipped


def run(args):
    work = args.output.with_suffix(".teacher")
    previous = read_json(args.v1 / "report.json")
    validation = set(previous["split"]["validation_groups"])
    old = read_json(args.v1 / "positions.teacher/snapshot.json")
    with league_lock(work):
        frozen = snapshot(args.batch, args.teacher, args.nodes, work)
        sources = {s["group"] for s in frozen["files"]}
        reserved_groups = GATE_RECORDS | {item["group"] for item in read_json(Path(__file__).with_name("endgames.json"))["arena"]}
        if sources & reserved_groups:
            raise ValueError("A gate source was supplied as training data")
        rows, visits = collect(frozen)
        blocked = {canonical(*k) for k in frozen["reserved"]}
        protected = defaultdict(set)
        paired = args.v1 / "paired-5s"
        summary = read_json(paired / "summary.json")
        if not summary["complete"] or len(summary["games"]) != summary["totalGames"]:
            raise ValueError("The v1 acceptance match is incomplete")
        exclusions = [paired / game["file"] for game in summary["games"]]
        exclusions += [p for p in (ROOT/"play").glob("fairy-*/*.json") if p.stem in GATE_RECORDS]
        if {p.stem for p in exclusions if p.stem in GATE_RECORDS} != GATE_RECORDS:
            raise ValueError("Missing historical gate records")
        for path in exclusions:
            blocked.update(record_keys(path))
        for puzzle in _puzzles():
            codes = list(puzzle.flags[1::2])
            blocked.add(canonical(*start_key({"board": puzzle.board, "turn": puzzle.turn,
                                              "moves": codes, "id": puzzle.name})))
        for source in frozen["files"]:
            if source["group"] in validation:
                for key in record_keys(Path(source["file"])):
                    protected[key].add(source["group"])
        for path in (ROOT/"play").glob("fairy-*/*.json"):
            if path.stem in validation:
                for key in record_keys(path):
                    protected[key].add(path.stem)
        # Freeze the complete admission contract before generating any new lines.
        manifest = {"version": 2, "teacher": frozen["config"], "seed": args.seed, "linesPerFamily": 6,
                    "maxHalfMoves": 120, "families": FAMILIES, "challengeGroup": CHALLENGE,
                    "heldoutV1Groups": sorted(validation), "v1ReportSha256": sha(args.v1/"report.json"),
                    "v1SnapshotSha256": sha(args.v1/"positions.teacher/snapshot.json"),
                    "reservedClasses": len(blocked), "protectedClasses": len(protected),
                    "reservedRecords": {str(p.resolve()): sha(p) for p in sorted(exclusions)},
                    "recordSha256": [f["sha256"] for f in frozen["files"]]}
        contract = work/"expansion.json"
        if contract.exists() and read_json(contract) != manifest:
            raise ValueError("Expansion contract changed. Choose a new output directory.")
        save(contract, manifest)
        tasks = [(g, i) for g in FAMILIES for i in range(6)]
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            lines = list(pool.map(lambda item: generate_line(args.teacher, *item, work, args.seed), tasks))
        rows, skipped = compose(rows, lines, blocked, protected)
        # Bind cached teacher blocks to their ordered inputs as well as the budget.
        digest = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
        material = work/"input-digest.json"
        if material.exists() and read_json(material) != digest:
            raise ValueError("Ordered teacher inputs changed. Choose a new output directory.")
        save(material, digest)
        extra = {"admission": manifest, "extraCompletedGames": len(set(manifest["recordSha256"])
                 - {s["sha256"] for s in old["files"]}), "generatedLines": len(lines),
                 "generatedLineObservations": sum(len(line["positions"]) for line in lines),
                 "excludedReservedObservations": skipped, "inputsSha256": digest}
        label_rows(args.teacher, args.output, args.nodes, args.workers, frozen, rows, visits, extra)
        group_counts = Counter()
        with args.output.open(encoding="utf-8") as stream:
            for line in stream:
                group_counts.update(json.loads(line)["groups"])
        report_path = args.output.with_suffix(".metadata.json")
        report = read_json(report_path)
        report["labeledBySourceGroup"] = dict(sorted(group_counts.items()))
        save(report_path, report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--teacher", type=Path, required=True)
    parser.add_argument("--v1", type=Path, required=True)
    parser.add_argument("--batch", type=Path, action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--nodes", type=int, default=16384)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--seed", type=int, default=20261208)
    args = parser.parse_args()
    if args.workers < 1 or args.nodes < 128 or args.output.suffix != ".jsonl":
        parser.error("Expected --nodes >= 128, --workers >= 1 and a .jsonl output path.")
    run(args)
