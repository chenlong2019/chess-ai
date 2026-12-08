"""Summarize the preregistered match against the hand evaluator using an independent teacher."""

import argparse
import collections
import concurrent.futures as futures
import hashlib
import json
import subprocess
import threading
from pathlib import Path

from nnue_teacher import evaluate_history, fen, send, sha, until
from nnue_teacher_v2 import play
from openings import START, read_json
from run import save

NODES = 131072


def text_move(x, y, u, v):
    return f"{chr(97 + x)}{10 - y}{chr(97 + u)}{10 - v}"


def teacher_position(item, teacher, cache):
    key, (board, first, moves, turn) = item
    dst = cache / (key + ".json")
    if dst.exists():
        return key, read_json(dst)
    with subprocess.Popen(
        [str(teacher)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    ) as proc:
        timer = threading.Timer(35, proc.kill)
        timer.start()
        try:
            send(proc, "uci")
            list(until(proc, "uciok"))
            send(
                proc,
                "setoption name UCI_Variant value xiangqi\nsetoption name Threads value 1\nsetoption name Hash value 8\nsetoption name Use NNUE value false\nucinewgame\nisready",
            )
            list(until(proc, "readyok"))
            position = "position fen " + fen(board, first)
            if moves:
                position += " moves " + " ".join(moves)
            evaluation = evaluate_history(proc, position, turn, NODES)
            send(proc, "quit")
            proc.wait(timeout=6)
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()
    value = dict(evaluation)
    if "teacherCpRed" in value:
        value["cpRed"] = value.pop("teacherCpRed")
    save(dst, value)
    return key, value


def focus(player, red, outcome):
    if outcome == "*":
        return "undecided"
    if outcome == "1/2-1/2":
        return "draw"
    winner = "red" if outcome == "1-0" else "black"
    seat = "red" if player == red else "black"
    return "win" if seat == winner else "loss"


def summarize(directory, teacher):
    games_dir = directory / "games"
    cache = directory / "review-cache"
    registry = read_json(directory / "evaluation-plan.json")
    assert sha(directory / "openings.json") == registry["openingsSha256"]
    openings = read_json(directory / "openings.json")
    assert sha(teacher) == openings["teacherSha256"]
    pairs = {r["id"]: r for r in openings["positions"]}
    metadata = read_json(games_dir / "summary.json")
    assert metadata["complete"] and len(metadata["games"]) == 2 * len(pairs)
    plan = read_json(directory / "plan.json")
    assert plan["search"] == metadata["search"]
    assert plan["players"] == metadata["players"]
    assert {item["id"]: item["opening"] for item in plan["pairs"]} == {
        key: item["opening"] for key, item in pairs.items()
    }
    assert all(plan["search"][k] == registry["search"][k] for k in ("timeMs", "threads", "depth"))
    assert not plan.get("singleGamePerStart") and plan["maxPlies"] == registry["search"]["maxNewHalfMoves"]
    assert {(g["openingId"], g["red"]) for g in metadata["games"]} == {
        (key, side) for key in pairs for side in ("a", "b")
    }
    assert plan["players"]["b"].get("weights") is None and plan["players"]["b"].get("nnue") is None
    outcomes = collections.defaultdict(collections.Counter)
    samples = []
    requests = {}
    games = []

    def request(board, first, moves, turn):
        identity = [openings["teacherSha256"], NODES, board, first, moves]
        key = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
        requests.setdefault(key, (board, first, list(moves), turn))
        return key

    for item in metadata["games"]:
        data = read_json(games_dir / item["file"])
        start = pairs[item["openingId"]]
        phase = start["phase"]
        balance = start["balance"]
        red = item["red"]
        outcome = item["result"]
        assert (games_dir / item["file"]).with_suffix(".pgn").exists()
        player_names = {"a": "candidate", "b": "classical"}
        for pid, player in player_names.items():
            seat = "red" if pid == red else "black"
            role = "even" if balance == "even" else ("superior" if seat == balance else "inferior")
            result = focus(pid, red, outcome)
            for term in ["all", phase, role, f"{phase}/{role}"]:
                outcomes[f"{player}/{term}"][result] += 1
        timeline = data["learning"]["timeline"]
        prefix = start["ply"]
        moves = []
        game_info = {
            **item,
            "teacherCpRed": start["teacher"]["cpRed"],
            "startingBalance": balance,
            "phase": phase,
            "newPlies": len(timeline),
        }
        games.append(game_info)
        assert timeline and timeline[0]["board"] == start["board"] and timeline[0]["turn"] == start["turn"]
        assert data["learning"]["prefixPlies"] == prefix and len(timeline) + prefix == len(data["moves"])
        origin = data.get("setup") or START
        first = data.get("initialTurn", "red")
        assert (origin, first) == (start["opening"]["board"], start["opening"]["turn"])
        b, t = origin, first
        quiet = 0
        seen = {(b, t)}
        rep = False
        for index, (seat, x, y, u, v) in enumerate(data["moves"]):
            assert seat == t
            before, bside = b, t
            before_repeated = rep
            before_quiet = quiet
            b, t, captured = play(b, t, x, y, u, v)
            if captured:
                quiet = 0
                seen = set()
                rep = False
            else:
                quiet += 1
            rep |= (b, t) in seen
            seen.add((b, t))
            delta = index - prefix
            move = text_move(x, y, u, v)
            if delta >= 0:
                step = timeline[delta]
                assert (step["board"], step["turn"], step["code"]) == (
                    before,
                    bside,
                    "".join(map(str, (x, y, u, v))),
                )
            if delta >= 0 and delta % 12 in (0, 1):
                player = player_names[red if seat == "red" else ("b" if red == "a" else "a")]
                sample = {
                    "game": item["file"],
                    "id": item["openingId"],
                    "phase": phase,
                    "newPly": delta + 1,
                    "turn": seat,
                    "player": player,
                    "move": move,
                }
                if timeline[delta].get("source") == "forced":
                    sample["skip"] = "forced"
                elif delta == len(timeline) - 1 and outcome != "*":
                    sample["skip"] = "terminal-child"
                elif before_repeated or rep:
                    sample["skip"] = "repeated-history"
                elif before_quiet >= 48 or quiet >= 48:
                    sample["skip"] = "near-draw-clock"
                else:
                    sample["beforeKey"] = request(origin, first, moves, bside)
                    sample["afterKey"] = request(origin, first, [*moves, move], t)
                samples.append(sample)
            moves.append(move)
    cache.mkdir(exist_ok=True)
    with futures.ThreadPoolExecutor(6) as pool:
        ratings = dict(pool.map(lambda item: teacher_position(item, teacher, cache), requests.items()))
    errors = {}
    for player in ("candidate", "classical"):
        row = {
            "scheduled": 0,
            "rated": 0,
            "reasonsSkipped": collections.Counter(),
            "drop150": 0,
            "drop200": 0,
            "positiveDropSum": 0,
        }
        for s in samples:
            if s["player"] != player:
                continue
            row["scheduled"] += 1
            if "skip" not in s:
                s["before"] = ratings[s["beforeKey"]]
                s["after"] = ratings[s["afterKey"]]
                skip = s["before"].get("skip") or s["after"].get("skip")
                if skip:
                    s["skip"] = skip
            if "skip" in s:
                row["reasonsSkipped"][s["skip"]] += 1
                continue
            delta = (s["before"]["cpRed"] - s["after"]["cpRed"]) * (1 if s["turn"] == "red" else -1)
            s["dropCp"] = delta
            row["rated"] += 1
            row["drop150"] += delta >= 150
            row["drop200"] += delta >= 200
            row["positiveDropSum"] += max(delta, 0)
        for n in (150, 200):
            row[f"rate{n}"] = row[f"drop{n}"] / row["rated"] if row["rated"] else None
        row["meanPositiveDropCp"] = row.pop("positiveDropSum") / row["rated"] if row["rated"] else None
        errors[player] = row
    by_seat = {
        k: {field: v.get(field, 0) for field in ("win", "draw", "loss", "undecided")}
        for k, v in outcomes.items()
    }
    save(
        directory / "teacher-review.json",
        {
            "teacherSha256": sha(teacher),
            "nodesPerPosition": NODES,
            "evaluatedUniqueHistoricalPositions": len(ratings),
            "comparison": errors,
            "samples": samples,
        },
    )
    save(
        directory / "results.json",
        {
            "registrationSha256": sha(directory / "evaluation-plan.json"),
            "planSha256": sha(directory / "plan.json"),
            "teacherSha256": sha(teacher),
            "arenaFingerprint": read_json(games_dir / ".arena-plan.json")["fingerprint"],
            "openingsSha256": sha(directory / "openings.json"),
            "summary": by_seat,
            "sampledErrors": errors,
            "games": games,
        },
    )
    print(
        "outcomes",
        by_seat["candidate/all"],
        "superior candidate",
        by_seat["candidate/superior"],
        "superior classical",
        by_seat["classical/superior"],
    )
    print("sampling", errors, flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument(
        "--dir",
        required=True,
        type=Path,
        help="Folder containing a locked evaluation plan, openings and games/",
    )
    cli.add_argument(
        "--teacher", required=True, type=Path, help="Preregistered xiangqi Fairy-Stockfish executable"
    )
    args = cli.parse_args()
    summarize(args.dir.resolve(), args.teacher.resolve())
