"""Audit the official arena records and compute the predeclared paired statistics."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import random
import statistics
import subprocess


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]


def read(path):
    return json.loads(path.read_bytes())


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def percentile(values, p):
    return sorted(values)[math.ceil(len(values) * p) - 1]


def sign_randomization(pair_half_points):
    ways = Counter({0: 1})
    for points in pair_half_points:
        updated = Counter()
        for subtotal, n in ways.items():
            for sign in (-1, 1):
                updated[subtotal + sign * (points - 2)] += n
        ways = updated
    observed = abs(sum(points - 2 for points in pair_half_points))
    return sum(count for margin, count in ways.items() if abs(margin) >= observed) / sum(ways.values())


def stratified_bootstrap(strata):
    rng = random.Random(20261211)
    n = sum(len(items) for items in strata.values())
    samples = [sum(sum(rng.choices(group, k=len(group))) for group in strata.values()) / (4*n)
               for _ in range(50000)]
    return {"twoSided95":[percentile(samples, .025), percentile(samples, .975)], "oneSidedLower95":percentile(samples, .05)}


def wdl(points):
    counts = Counter(points)
    n = len(points) - counts[None]
    net = sum(p or 0 for p in points) / 2
    return {"W":counts[2], "D":counts[1], "L":counts[0], "unresolved":counts[None],
            "points":net, "ratedScore":net/n if n else None}


def replay_with_official_tools(pair):
    summary = pair / "games/summary.json"
    before = read(summary)
    assert before["complete"] and len(before["games"]) == 2
    program = ROOT / "scripts/learning"
    checked = []
    for args in ([program/"arena.mjs", "--plan", pair/"plan.json"],
                 [program/"verify-arena-pgn.mjs", "--dir", pair/"games"]):
        result = subprocess.run(["node", *args], cwd=ROOT, env={**os.environ, **read(HERE/"protocol.json")["env"]},
                                capture_output=True, encoding="utf8", timeout=180)
        assert not result.returncode, (pair.name, result.stdout, result.stderr)
        checked.append(result.stdout.strip().splitlines()[-1])
    assert before == read(summary)
    hashes = {f.name:sha256(f.read_bytes()).hexdigest() for f in sorted((pair/"games").iterdir()) if f.is_file()}
    return {"pair":pair.name, "sha256":hashes, "officialReplay":checked}


def analyze():
    protocol = read(HERE / "protocol.json")
    builds = read(HERE / "builds.json")
    assert all(sha256(Path(b["path"]).read_bytes()).hexdigest()==b["sha256"] for b in builds.values())
    all_points, rows = [], []
    reasons = Counter()
    times, depths = defaultdict(list), defaultdict(list)
    sources = defaultdict(Counter)
    by_color, by_phase = defaultdict(list), defaultdict(list)
    strata, pessimistic = defaultdict(list), defaultdict(list)
    for r in protocol["starts"]:
        pair = HERE / f"pair-{r['pair']:02}"
        summary = read(pair / "games/summary.json")
        assert summary["complete"] and len(summary["games"]) == 2 and summary["search"] == protocol["search"]
        assert {game["red"] for game in summary["games"]} == {"a", "b"}
        points, games = [], []
        for game in summary["games"]:
            f = pair / "games" / game["file"]
            record = read(f)
            g = record["learning"]
            players = g["players"]
            cand = next(k for k,p in players.items() if p["name"] == "candidate")
            assert players == summary["players"] and all(Path(p["engine"]) == Path(builds[p["name"]]["path"]) for p in players.values())
            red = g["red"]
            result = g["result"]
            assert result == game["result"] and red == game["red"]
            red_half = {"1-0":2, "1/2-1/2":1, "0-1":0, "*":None}[result]
            points_scored = None if red_half is None else red_half if red == cand else 2-red_half
            points.append(points_scored)
            by_color["red" if red==cand else "black"].append(points_scored)
            by_phase[r["phase"]].append(points_scored)
            assert g["openingId"] == r["id"] and g["group"] == r["sourceId"] and g["phase"] == r["phase"]
            prefix = record["moves"][:g["prefixPlies"]]
            assert ["".join(str(i) for i in m[1:]) for m in prefix] == r["prefixMoves"]
            first = g["timeline"][0]
            assert (first["board"], first["turn"]) == (r["board"], r["turn"])
            reasons[g["reason"]] += 1
            for step in g["timeline"]:
                name = players[red if step["turn"]=="red" else "b" if red=="a" else "a"]["name"]
                if step.get("source") == "forced":
                    sources[name]["forced"] += 1
                elif step["threads"] == 0:
                    sources[name]["direct"] += 1
                else:
                    assert step["threads"] == 1 and "source" not in step
                    sources[name]["search"] += 1
                    times[name].append(step["ms"])
                    depths[name].append(step["depth"])
            games.append({"candidateColor":"red" if red==cand else "black", "resultRed":result, "reason":g["reason"], "continuationPlies":len(g["timeline"])})
        if None not in points:
            strata[r["phase"]].append(sum(points))
        pessimistic[r["phase"]].append(sum(p or 0 for p in points))
        all_points.extend(points)
        rows.append({"pair":r["pair"], "phase":r["phase"], "positionId":r["id"], "games":games})

    complete = [p for cell in strata.values() for p in cell]
    count = len(all_points)
    assert len(rows)==36 and count==72
    totals = wdl(all_points)
    net_p = sign_randomization(complete) if complete else None
    mean = sum(complete)/(4*len(complete)) if complete else None
    worst = totals["points"]/count
    by_phase_ci = stratified_bootstrap(strata) if complete else None
    conservative_ci = by_phase_ci if not totals["unresolved"] else stratified_bootstrap(pessimistic)
    outcome = {"candidate":totals, "completePairs":len(complete), "completePairScore":mean,
               "pairScoreHalfPointHistogram":{i:complete.count(i) for i in range(5)},
               "twoSidedExactPairedSignFlipP":net_p, "stratifiedPairedBootstrap":by_phase_ci,
               "sensitivityUnresolvedAllLossWin":[worst,(totals["points"]+totals["unresolved"])/count],
               "pessimisticOneSidedLower95":conservative_ci["oneSidedLower95"],
               "passesNetGainGate":bool(complete and mean>.5 and net_p<.05 and worst>.5),
               "passesMinus50EloCheck":conservative_ci["oneSidedLower95"]>1/(1+10**(50/400)),
               "byCandidateColor":{k:wdl(v) for k,v in by_color.items()},
               "byStartingPhase":{k:wdl(v) for k,v in by_phase.items()}, "reasons":dict(reasons),
               "byEngine":{k:{**v,"searchMsMedian":statistics.median(times[k]),"searchMsP95":percentile(times[k],.95),
                              "searchMsMax":max(times[k]),"depthMedian":statistics.median(depths[k])} for k,v in sources.items()},
               "starts":rows}
    write(HERE / "results.json", outcome)
    print(json.dumps({k:v for k,v in outcome.items() if k!="starts"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--audit", action="store_true")
    args = parser.parse_args()
    if args.audit:
        with ThreadPoolExecutor(max_workers=4) as pool:
            audits = list(pool.map(replay_with_official_tools, sorted(HERE.glob("pair-*"))))
        assert len(audits)==36
        write(HERE/"audit.json", {"atUTC":datetime.now(timezone.utc).isoformat(), "validatedPairs":36,"validatedGames":72,"pairs":audits})
    analyze()
