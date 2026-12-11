"""Recompute the 5-second side's score from the paired arena game records."""

import json
import math
import random
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path


def tally(outcomes):
    counts = Counter(outcomes)
    decided = len(outcomes) - counts["*"]
    points = counts["W"] + counts["D"] / 2
    return {
        **{result: counts[result] for result in ("W", "D", "L", "*")},
        "points": points,
        "score": points / decided if decided else None,
    }


def exact_sign_test(half_points):
    wins = sum(points > 2 for points in half_points)
    losses = sum(points < 2 for points in half_points)
    n = wins + losses
    tail = sum(math.comb(n, i) for i in range(min(wins, losses) + 1))
    return min(1.0, 2 * tail / 2**n)


def percentile_interval(half_points):
    rng = random.Random(20261211)
    n = len(half_points)
    scores = []
    for _ in range(50000):
        points = sum(rng.choices(half_points, k=n))
        scores.append(points / (4 * n))
    scores.sort()
    return [scores[math.ceil(p * len(scores)) - 1] for p in (0.025, 0.975)]


def analyze(folder):
    arena = folder / "arena"
    protocol = json.loads((arena / "protocol.json").read_text(encoding="utf-8"))
    starts_by_id = {p["positionId"]: p for p in protocol["pairs"]}
    assert len(starts_by_id) == protocol["starts"] == 20 and protocol["games"] == 40
    pairs = defaultdict(list)
    turns = defaultdict(list)
    sources = defaultdict(Counter)
    for pgn in sorted(arena.glob("pair-*/games/*.pgn")):
        record = json.loads(pgn.with_suffix(".json").read_text(encoding="utf-8-sig"))
        game = record["learning"]
        budgets = {seat: player["search"]["timeMs"] for seat, player in game["players"].items()}
        assert sorted(budgets.values()) == [1000, 5000]
        red_budget = budgets[game["red"]]
        long_color = "red" if red_budget == 5000 else "black"
        result = game["result"]
        if result in ("1-0", "0-1"):
            outcome = "W" if (result == "1-0") == (long_color == "red") else "L"
        else:
            outcome = {"1/2-1/2": "D", "*": "*"}[result]
        n = game["prefixPlies"]
        start = starts_by_id[game["openingId"]]
        assert (game["phase"], n) == (start["phase"], start["rootHistoryPlies"])
        first = game["timeline"][0]
        assert (first["board"], first["turn"]) == (start["board"], start["positionTurn"])
        pairs[game["openingId"]].append({
            "phase": game["phase"], "longColor": long_color, "outcome": outcome,
            "reason": game["reason"], "start": (record["setup"], record["initialTurn"], record["moves"][:n]),
        })
        for move in game["timeline"]:
            budget = red_budget if move["turn"] == "red" else 6000 - red_budget
            if "source" in move:
                sources[budget][move["source"]] += 1
            elif move["threads"] == 0:
                sources[budget]["direct"] += 1
            else:
                assert move["threads"] == 1
                turns[budget].append(move)

    assert len(pairs) == 20, f"expected 20 starting positions, found {len(pairs)}"
    halves = []
    by_color = defaultdict(list)
    by_phase = defaultdict(list)
    all_outcomes = []
    starts = []
    for opening, games in sorted(pairs.items()):
        assert len(games) == 2 and {g["longColor"] for g in games} == {"red", "black"}
        assert games[0]["start"] == games[1]["start"] and games[0]["phase"] == games[1]["phase"]
        outcomes = [g["outcome"] for g in games]
        phase = games[0]["phase"]
        all_outcomes.extend(outcomes)
        by_phase[phase].extend(outcomes)
        for g in games:
            by_color[g["longColor"]].append(g["outcome"])
        if "*" not in outcomes:
            half_points = sum({"W": 2, "D": 1, "L": 0}[result] for result in outcomes)
            halves.append(half_points)
        starts.append({"openingId": opening, "phase": phase,
                       "games": [{k: g[k] for k in ("longColor", "outcome", "reason")} for g in games]})

    all_scores = tally(all_outcomes)
    metrics = {}
    for budget in (1000, 5000):
        records = turns[budget]
        elapsed = sorted(move["ms"] for move in records)
        metrics[budget] = {
            "ordinary": len(records), "other": dict(sources[budget]),
            "depthMedian": statistics.median(m["depth"] for m in records),
            "nodesMedian": statistics.median(m["nodes"] for m in records),
            "msMedian": statistics.median(elapsed), "msP95": elapsed[math.ceil(.95 * len(elapsed)) - 1],
            "msMax": elapsed[-1],
        }
    n = len(all_outcomes)
    return {
        "all": all_scores, "sensitivityAllUnresolvedLossWin": [
            all_scores["points"] / n, (all_scores["points"] + all_scores["*"]) / n],
        "completePairs": len(halves), "pairHalfPointsHistogram": {i: halves.count(i) for i in range(5)},
        "completePairScore": sum(halves) / (4 * len(halves)) if halves else None,
        "twoSidedExactSignP": exact_sign_test(halves) if halves else None,
        "pairBootstrap95": percentile_interval(halves) if halves else None,
        "byLongColor": {color: tally(items) for color, items in by_color.items()},
        "byStartPhase": {phase: tally(items) for phase, items in by_phase.items()},
        "perMove": metrics, "starts": starts,
    }


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent
    print(json.dumps(analyze(root), ensure_ascii=False, indent=2))
