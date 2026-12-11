"""Select disjoint paired starts from the archived CCPD records without engine scores."""

import argparse
from collections import Counter
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.insert(0, str(ROOT / "scripts/learning"))
from nnue_short_positions import ARCHIVE_SHA, REVISION, coordinates, game_key, legal_moves
from nnue_decision_positions import decode_pgn, replay_positions
from nnue_teacher_v2 import canonical
from nnue_decisions import history


SEED = "quiet-mate-gameplay-1s-20261211-v1"
CORES = [0, 2, 4, 6, *range(16, 32)]
CELLS = [(phase, turn) for phase in ("opening", "middlegame", "endgame") for turn in ("red", "black")]


def ordered(label):
    return sha256((SEED + "|" + label).encode("utf8")).hexdigest()


def read(file):
    return json.loads(file.read_bytes())


def save(file, value):
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def freeze(archive, rules):
    protocol_file = HERE / "protocol.json"
    if protocol_file.exists():
        raise ValueError("protocol already frozen")
    assert sha256(archive.read_bytes()).hexdigest() == ARCHIVE_SHA
    used_ids, used_paths, used_boards = set(), set(), set()

    for pool in ("train-pool", "dev-pool", "blind"):
        for row in read(ROOT / f"play/learning/nnue-v5/data/{pool}.json")["rows"]:
            used_ids.add(row["sourceId"])
            used_paths.add(row["repoPath"])
            used_boards.add(canonical(row["board"], row["turn"]))
    for row in read(ROOT / "scripts/learning/b0-positions.json")["positions"]:
        used_ids.add(row["id"].split("-p")[0])
        used_paths.add(row["source"])
        used_boards.add(canonical(row["board"], row["turn"]))
    for row in read(ROOT / "play/benchmarks/time-1s-vs-5s-2026-12-11/arena/protocol.json")["pairs"]:
        used_ids.add(row["sourceId"])
        used_paths.add(row["sourcePath"])
        used_boards.add(canonical(row["board"], row["positionTurn"]))
    for row in read(ROOT / "play/learning/nnue-v4/independent/manifest.json")["roots"]:
        used_paths.add(row["repoPath"])
        used_boards.add(canonical(row["board"], row["turn"]))
    for sub in ("public-records", "pairs-public-records"):
        used_paths.update(r.get("repoPath") or r["path"] for r in read(ROOT / f"play/learning/nnue-v3/{sub}/manifest.json")["files"])
    counts, starts = Counter(), []
    with ZipFile(archive) as z:
        # Use event families outside all six used in the v5 pools.
        pool = [n for n in z.namelist() if n.endswith(".pgn") and "/以賽事分類/" in n
                and n.split("/")[-2] in {"各地杯賽", "亞洲杯", "世界智力運動會"}]
        for name in sorted(pool, key=lambda n: ordered(n.partition("/")[2])):
            path = name.partition("/")[2]
            if path in used_paths:
                continue
            raw = z.read(name)
            try:
                header, notation = decode_pgn(raw)
                codes = coordinates(notation, rules)
                source_id = game_key(codes)
                rows, _ = replay_positions(codes, {"id": source_id, "group": path})
            except (ValueError, KeyError, IndexError, UnicodeError):
                continue
            if source_id in used_ids:
                continue
            candidates = [r for r in rows if counts[r["phase"], r["turn"]] < 6
                          and r["quietPlies"] < 44 and canonical(r["board"], r["turn"]) not in used_boards]
            candidates.sort(key=lambda r: (counts[r["phase"], r["turn"]], ordered(r["id"])))
            for row in candidates:
                if max(history(row).values()) > 1 or len(legal_moves(rules, row["board"], row["turn"])) < 2:
                    continue
                checked = subprocess.run([rules, "search", "start", "red", "1", "1", "1",
                                          *(arg for code in codes for arg in ("--play", code))],
                                         capture_output=True, timeout=30)
                if checked.returncode:
                    break
                start = {k: row[k] for k in ("id", "sourceId", "phase", "turn", "board", "rootBoard", "rootTurn", "prefixMoves")}
                start.update(repoPath=path, sourceSha256=sha256(raw).hexdigest(), event=header.get("Event", ""))
                starts.append(start)
                counts[row["phase"], row["turn"]] += 1
                used_ids.add(source_id)
                used_paths.add(path)
                used_boards.add(canonical(row["board"], row["turn"]))
                break
            if len(starts) == 36:
                break
    assert all(counts[cell] == 6 for cell in CELLS)
    starts.sort(key=lambda r: ordered("lanes|" + r["id"]))
    for i, row in enumerate(starts):
        row.update(pair=i + 1, core=CORES[i % len(CORES)], firstRed="baseline" if i % 2 == 0 else "candidate")
    save(protocol_file, {
        "frozenUTC": datetime.now(timezone.utc).isoformat(), "seed": SEED,
        "dataset": {"authors": "Yu-Han Tseng and Bo-Nian Chen", "name": "Chinese Chess Practical Dataset",
                    "source": "https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset", "revision": REVISION,
                    "archiveSha256": ARCHIVE_SHA, "license": "CC BY 4.0"},
        "sample": "36 different source games. 6 starts per phase by side stratum. Complete legal game prefixes. No score filter. Exclude B0, earlier time-match games, v5 pools by mirrored source game id or original path; exclude v3/v4 manifest paths and duplicate board classes.",
        "search": {"timeMs": 1000, "depth": 32, "threads": 1},
        "env": {"CHESS_CPP_STABLE_ROOT": "1", "CHESS_CPP_SKIP_ROOT_GRAPH": "0"},
        "maxPlies": 320, "games": 72, "targetedRegressionExcluded": True,
        "arenaSha256": sha256((ROOT / "scripts/learning/arena.mjs").read_bytes()).hexdigest(),
        "analysis": "Each start is one paired unit. Primary two-sided exact sign-randomization of pair half-point net differences among completed pairs. Also give descriptive stratified paired 95% percentile bootstrap (50000; seed 20261211), unresolved score extremes and a one-sided lower bound under pessimistic unresolved scoring. Release requires verified target repair, positive net, exact p<0.05 and >50% with unfinished scored as candidate losses. Otherwise retain baseline. -50 Elo/42.85% lower bound is a separate noticeable-regression check.",
        "starts": starts,
    })
    print(f"frozen {len(starts)} distinct starts", counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("--rules", type=Path, default=ROOT / "modules/xiangqi-engine/build/release/chess-cpp.exe")
    args = parser.parse_args()
    freeze(args.archive, args.rules)
