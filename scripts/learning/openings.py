"""Start positions for paired Xiangqi games. A group stays on one side of the split."""
import json
import random
import re
import subprocess
from collections import Counter
from pathlib import Path

START = "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321"
PHASES = ("opening", "middlegame", "endgame")
BOARD = re.compile(r"[0-9a-e]{9}(?:/[0-9a-e]{9}){9}\Z")
# Keep whole source games together, including when the sampling seed changes.
GATE_RECORDS = {
    "cpp-60000ms-black-fairy-d9", "cpp-1000ms-red-fairy-d4",
    "cpp-5000ms-red-fairy-d9", "cpp-1000ms-black-fairy-d4",
}


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def start_key(opening):
    board = [list(row) for row in opening["board"].split("/")]
    side = opening["turn"]
    for code in opening["moves"]:
        if not re.fullmatch(r"[0-8][0-9][0-8][0-9]", code):
            raise ValueError(f"Invalid move in {opening['id']}: {code}")
        x, y, u, v = map(int, code)
        piece = board[y][x]
        if piece == "0" or (int(piece, 16) <= 7) != (side == "red"):
            raise ValueError(f"Invalid prefix in {opening['id']}: {code}")
        board[y][x], board[v][u] = "0", piece
        side = "black" if side == "red" else "red"
    return "/".join(map("".join, board)), side


def builtin(repo, stride=4):
    pools = read_json(Path(__file__).with_name("endgames.json"))
    records = sorted((repo / "play").glob("fairy-*/*.json"))
    script = Path(__file__).with_name("arena.mjs")
    options = [] if stride == 4 else ["--stride", str(stride)]
    result = subprocess.run(["node", str(script), "--historical-starts", START, *options, *map(str, records)],
                            capture_output=True, text=True, encoding="utf-8")
    if result.returncode:
        raise ValueError("Could not replay historical openings: " + result.stderr.strip())
    for item in json.loads(result.stdout):
        target = "arena" if item["group"] in GATE_RECORDS else "train"
        pools[target].append(item)
    return pools


def load_pools(repo, file=None, *, stride=4):
    source = read_json(file) if file else builtin(repo, stride)
    pools = {"arena": [], "train": []}
    group_split, seen_ids, seen_positions = {}, set(), set()
    for split in pools:  # Reserve the evaluation starts before admitting training starts.
        for raw in source[split]:
            item = {"moves": [], **raw}
            group, name = item["group"], item["id"]
            if not group or not name or name in seen_ids or group_split.setdefault(group, split) != split:
                raise ValueError(f"Duplicate id or group shared between train and arena: {name}")
            seen_ids.add(name)
            if not BOARD.fullmatch(item["board"]) or item["turn"] not in ("red","black") or item["phase"] not in PHASES:
                raise ValueError(f"Invalid start {name}")
            key = start_key(item)
            if key in seen_positions:
                if file:
                    raise ValueError(f"Duplicate start position: {name}")
                continue
            seen_positions.add(key)
            pools[split].append(item)
        if not pools[split]:
            raise ValueError(f"Empty {split} pool")
    return pools


def sample(pool, count, seed):
    if not 1 <= count <= len(pool):
        raise ValueError(f"Requested {count} pairs from {len(pool)} distinct starts")
    remaining = list(pool)
    random.Random(seed).shuffle(remaining)
    families, phases = Counter(), Counter()
    selected = []
    for _ in range(count):
        index = min(range(len(remaining)), key=lambda i: (
            families[remaining[i]["group"]], phases[remaining[i]["phase"]]))
        item = remaining.pop(index)
        families[item["group"]] += 1
        phases[item["phase"]] += 1
        selected.append(item)
    return selected
