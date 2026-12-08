"""Freeze history-aware, score-blind decisions from licensed, archived tournament games."""
import argparse
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import unicodedata
from urllib.request import urlopen

from nnue_teacher import sha
from nnue_teacher_v2 import canonical, play
from openings import START, read_json, start_key
from run import save
from tactics import _puzzles


CHARS = str.maketrans("一二三四五六七八九車馬傌俥砲帥將仕相兵後進", "123456789车马马车炮帅帅士象卒后进")
KINDS = " 车马象士帅炮卒"
PGN_START = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w"
PHASE_TARGETS = {"opening": 20, "middlegame": 50, "endgame": 30}


def decode_pgn(data):
    text = data.decode("big5hkscs")
    headers = dict(re.findall(r'^\[(\w+) "(.*?)"\]', text, re.M))
    if headers.get("Result") not in {"1-0", "0-1", "1/2-1/2"} or not headers.get("FEN", "").startswith(PGN_START+" "):
        raise ValueError("Incomplete game or nonstandard starting position")
    body = re.sub(r"^\[.*?\]$|\{[^{}]*\}", "", text, flags=re.M)
    body = re.sub(r"\d+\.{1,3}|1/2-1/2|1-0|0-1", " ", body)
    moves = [unicodedata.normalize("NFKC", token).translate(CHARS) for token in body.split()]
    if not moves or any(len(t) != 4 for t in moves):
        raise ValueError("Unsupported or annotated PGN movetext")
    return headers, moves


def move_code(board, turn, token, engine=None):
    first, second, direction, final = token
    prefixed = first in "前中后"
    piece = (second if prefixed else first)
    kind = KINDS.index(piece)
    code = format(kind + (7 if turn == "black" else 0), "x")
    pts = [(x, y) for y, row in enumerate(board.split("/")) for x, p in enumerate(row) if p == code]
    def file_number(a):
        return 9-int(a) if turn == "red" else int(a)-1
    if not prefixed:
        pts = [pt for pt in pts if pt[0] == file_number(second)]
    else:
        by_file = Counter(p[0] for p in pts)
        stacked = [p for p in pts if by_file[p[0]] > 1]
        if len({p[0] for p in stacked}) != 1:
            raise ValueError("Ambiguous stacked pieces")
        stacked.sort(key=lambda p: p[1], reverse=turn == "black")
        pts = [stacked[{"前":0, "后":-1, "中":len(stacked)//2}[first]]]
    if not pts or direction not in "平进退":
        raise ValueError("Ambiguous source")
    def destination(x, y):
        sign = (1 if turn == "black" else -1) * (1 if direction == "进" else -1)
        if direction == "平":
            u, v = file_number(final), y
        elif kind in (2, 3, 4):
            u = file_number(final)
            step = 3-abs(u-x) if kind == 2 else abs(u-x)
            v = y+sign*step
        else:
            u, v = x, y+sign*int(final)
        if not (0 <= u <= 8 and 0 <= v <= 9):
            raise ValueError("Invalid destination")
        return f"{x}{y}{u}{v}"
    moves = []
    for x,y in pts:
        try:
            moves.append(destination(x,y))
        except ValueError:
            continue
    if len(moves)>1 and engine:
        legal = subprocess.check_output([str(engine),"legal",board,turn], text=True, timeout=5).split()
        moves = [move for move in moves if move in legal]
    if len(moves)!=1:
        raise ValueError("Ambiguous source")
    return moves[0]


def replay_positions(codes, source):
    board, turn, suffix = START, "red", []
    origin, first = board, turn
    positions, keys = [], set()
    for ply, code in enumerate(codes):
        keys.add(canonical(board, turn))
        majors = sum(p in "12689d" for p in board)
        phase = "endgame" if majors < 6 else "opening" if ply <= 14 else "middlegame"
        if ply >= 6 and ply+3 < len(codes) and len(suffix) < 50:
            positions.append({"id":f"{source['id']}-p{ply}", "group":source["group"], "sourceId":source["id"],
                              "board":board, "turn":turn, "phase":phase, "ply":ply, "majorPieces":majors,
                              "rootBoard":START, "rootTurn":"red", "prefixMoves":codes[:ply], "quietPlies":len(suffix),
                              "reversible":{"origin":origin, "first":first, "moves":suffix.copy()}})
        board, turn, captured = play(board, turn, *map(int, code))
        if captured:
            origin, first, suffix = board, turn, []
        else:
            suffix.append(code)
    keys.add(canonical(board, turn))
    return positions, keys


def parse_game(source, folder, engine, *, include_played=False):
    path = folder / source["file"]
    if not path.exists():
        raw = json.loads(urlopen(source["blobUrl"], timeout=25).read())
        data = base64.b64decode(raw["content"])
        if hashlib.sha256(data).hexdigest() != source["sha256"]:
            raise ValueError("Remote source hash mismatch")
        path.write_bytes(data)
    if sha(path) != source["sha256"]:
        raise ValueError("PGN hash mismatch")
    try:
        headers, tokens = decode_pgn(path.read_bytes())
        board, turn, codes = START, "red", []
        for token in tokens:
            code = move_code(board, turn, token, engine)
            board, turn, _ = play(board, turn, *map(int, code))
            codes.append(code)
    except (ValueError, KeyError, IndexError) as err:
        return [], set(), {"id":source["id"], "reason":str(err)}
    command = [str(engine), "search", "start", "red", "1", "5", "1",
               *(arg for move in codes for arg in ("--play", move))]
    # Current C++ replay verifies geometry, check evasions, repetition responsibility and the 60-ply clock.
    checked = subprocess.run(command, capture_output=True, text=True, timeout=15)
    if checked.returncode:
        return [], set(), {"id":source["id"], "reason":"C++ full game replay: " + checked.stderr.strip()}
    positions, keys = replay_positions(codes, source)
    if include_played:
        for row in positions:
            row["playedMove"] = codes[row["ply"]]
    return positions, keys, {**source, "plies":len(codes), "result":headers["Result"], "date":headers["Date"],
                             "red":headers["Red"], "black":headers["Black"], "event":headers["Event"]}


def exclusions(root):
    keys = set()
    for f in ("nnue-v1/positions.jsonl", "nnue-v2/positions.jsonl", "nnue-v2/challenge-65536.jsonl"):
        with (root/f).open(encoding="utf-8") as stream:
            keys.update(canonical(row["board"], row["turn"]) for row in map(json.loads, stream))
    for v in ("nnue-v1","nnue-v2"):
        snapshot = read_json(root/v/"positions.teacher/snapshot.json")
        keys.update(canonical(*k) for k in snapshot["reserved"])
        for f in (root/v).glob("paired-*/pair-*.json"):
            game = read_json(f)
            for step in game["learning"]["timeline"]:
                keys.add(canonical(step["board"],step["turn"]))
    for op in read_json(root/"nnue-v2/acceptance-openings.json")["openings"]:
        keys.add(canonical(op["board"], op["turn"]))
    for puzzle in _puzzles():
        keys.add(canonical(*start_key({"id":puzzle.name, "board":puzzle.board, "turn":puzzle.turn,
                                       "moves":list(puzzle.flags[1::2])})))
    arena = read_json(root/"nnue-v3/arena/excluded-positions.json")
    keys.update(tuple(pair) for pair in arena["positions"])
    return keys


def pick_positions(rows, blocked, minimum_gap=8, quotas=None):
    quotas = PHASE_TARGETS if quotas is None else quotas
    by_phase = {k:[] for k in PHASE_TARGETS}
    counts, side_counts, per_event = Counter(), Counter(), Counter()
    used, selected = set(blocked), []
    plies = {}
    # Fixed hash resolves ties, independent of scores or the candidate's preferred moves.
    for r in rows:
        if canonical(r["board"], r["turn"]) not in used:
            by_phase[r["phase"]].append((hashlib.sha256(("decision-v3:"+r["id"]).encode()).digest(), r))
    for phase in ("endgame","opening","middlegame"):
        for _ in range(quotas[phase]):
            eligible = [(counts[r["sourceId"]], per_event[phase,r["group"]], side_counts[phase,r["turn"]], h, r)
                        for h,r in by_phase[phase] if canonical(r["board"],r["turn"]) not in used
                        and all(abs(r["ply"]-p)>=minimum_gap for p in plies.get(r["sourceId"],()))]
            if not eligible:
                raise ValueError("Insufficient independent candidates in "+phase)
            r = min(eligible, key=lambda item:item[:-1])[-1]
            used.add(canonical(r["board"],r["turn"]))
            selected.append(r)
            counts[r["sourceId"]] += 1
            per_event[phase,r["group"]] += 1
            side_counts[phase,r["turn"]] += 1
            plies.setdefault(r["sourceId"],[]).append(r["ply"])
    return sorted(selected,key=lambda r:r["id"])


def run(folder, engine, root):
    manifest = read_json(folder/"manifest.json")
    with ThreadPoolExecutor(max_workers=3) as pool:
        games = list(pool.map(lambda g:parse_game(g,folder,engine), manifest["files"]))
    rows, all_keys, accepted, rejected = [], set(), [], []
    for positions, keys, meta in games:
        if not positions:
            rejected.append(meta)
            continue
        accepted.append(meta)
        rows.extend(positions)
        all_keys.update(keys)
    blocked = exclusions(root)
    selected = pick_positions(rows, blocked)
    output = root/"nnue-v3"
    save(output/"decision-excluded-positions.json", {"version":1, "groups":sorted({g["group"] for g in accepted}),
         "positions":sorted(all_keys), "sourceGames":[g["id"] for g in accepted],
         "note":"Deduplicate training parents and every child, including mirrors and colour rotations. Groups are reserved in full."})
    save(output/"decision-positions.json", {"version":1, "source":"CCPD historical human tournament records",
         "attribution":{k:v for k,v in manifest.items() if k!="files"}, "sourceManifestSha256":sha(folder/"manifest.json"),
         "rulesEngineSha256":sha(engine), "minimumWithinGamePlies":8, "phaseQuotas":PHASE_TARGETS,
         "excludedKnownClasses":len(blocked), "sourcesPerPhase":{p:len({r["sourceId"] for r in selected if r["phase"]==p}) for p in PHASE_TARGETS},
         "groupCounts":dict(Counter(r["group"] for r in selected)), "turnCounts":dict(Counter(r["turn"] for r in selected)),
         "sourceGames":accepted,"rejectedSources":rejected,"positions":selected})
    print(f"{len(selected)} decisions from {len({r['sourceId'] for r in selected})} games; {len(rejected)} unusable records")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("play/learning"))
    parser.add_argument("--sources", type=Path, default=Path("play/learning/nnue-v3/public-records"))
    parser.add_argument("--engine", type=Path, required=True)
    args=parser.parse_args()
    run(args.sources,args.engine.resolve(),args.root)
