"""Compare two real-time search budgets on every root in the frozen B0 suite."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import statistics
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "scripts/learning"))

from b0_benchmark import NETWORK, SUITE, affinity, hardware, read_json, search, sha, write_json
from b0_ordering_review import legal
from b0_two_position_reference import node_search
from nnue_decisions import history


TIMES = (1000, 5000)
REFERENCES = (1_000_000, 4_000_000)


def timed_lane(cpu, lane, nlanes, engine, positions):
    affinity(1 << cpu)
    results = []
    for i in range(lane, len(positions), nlanes):
        row = positions[i]
        history(row)
        allowed = set(legal(engine, row))
        order = TIMES if (i // nlanes + lane) % 2 == 0 else TIMES[::-1]
        found = {}
        for ms in order:
            result = search(engine, row, depth=32, ms=ms, threads=1, graph=True)
            if result["bestMove"] not in allowed:
                raise ValueError((row["id"], ms, result))
            found[str(ms)] = result
        results.append(dict(index=i, id=row["id"], category=row["category"], turn=row["turn"],
                            cpu=cpu, order=order, search=found, forced={}))
        if len(results) % 6 == 0:
            print(f"timed cpu {cpu}: {len(results)}", flush=True)
    return results


def judge_lane(cpu, teacher, nodes, queue):
    affinity(1 << cpu)
    results = {}
    for row, moves in queue:
        results[row["id"]] = {m:node_search(teacher, row, nodes, m) for m in sorted(moves)}
        print(f"referee {nodes} cpu {cpu} {len(results)}/{len(queue)}", flush=True)
    return results


def compare(row, nodes):
    moves = [row["search"][str(ms)]["bestMove"] for ms in TIMES]
    if moves[0] == moves[1]:
        return dict(result="sameMove", deltaCp=0)
    pair = [row["forced"][str(nodes)][m] for m in moves]
    if any(r.get("unusable") or r.get("historyRisk") for r in pair):
        return dict(result="unusable", deltaCp=None)
    if all(r["unit"] == "cp" for r in pair):
        delta = pair[1]["value"] - pair[0]["value"]
        return dict(result=("5s" if delta > 0 else "1s" if delta < 0 else "equal"), deltaCp=delta)
    # Winning mate outranks cp and losing mate. Prefer faster wins and slower losses.
    def rank(r):
        if r["unit"] == "cp":
            return (0, r["value"])
        return (1 if r["value"] > 0 else -1, -r["value"])
    a,b = map(rank,pair)
    return dict(result=("5s" if b > a else "1s" if b < a else "equal"), deltaCp=None)


def summarize(rows, nodes):
    comparisons = [compare(row, nodes) for row in rows]
    cp = [c["deltaCp"] for c in comparisons if c["deltaCp"] is not None]
    return dict(counts=dict(Counter(c["result"] for c in comparisons)),
                numericCount=len(cp), meanCp=statistics.mean(cp) if cp else None,
                medianCp=statistics.median(cp) if cp else None,
                atLeast50cpFor5s=sum(n >= 50 for n in cp), atLeast50cpFor1s=sum(n <= -50 for n in cp))


def search_summary(rows):
    result = {}
    for ms in TIMES:
        samples = [r["search"][str(ms)] for r in rows]
        result[str(ms)] = {
            "positionCount":len(rows), "depthMedian":statistics.median(s["completedDepth"] for s in samples),
            "nodesMedian":statistics.median(s["nodes"] for s in samples),
            "elapsedMsMedian":statistics.median(s["elapsedMs"] for s in samples),
            "totalNodes":sum(s["nodes"] for s in samples),
        }
    result["depthDifferenceCounts"] = dict(sorted(Counter(
        r["search"]["5000"]["completedDepth"] - r["search"]["1000"]["completedDepth"] for r in rows).items()))
    result["changedMoves"] = sum(r["search"]["1000"]["bestMove"] != r["search"]["5000"]["bestMove"]
                                  for r in rows)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=ROOT / "modules/xiangqi-engine/build/release/chess-cpp.exe")
    parser.add_argument("--teacher", type=Path, required=True)
    parser.add_argument("--cpus", type=int, nargs="+", default=[8, 10])
    parser.add_argument("--out", type=Path, default=HERE / "positions.json")
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    positions = read_json(SUITE)["positions"]
    for p in positions:
        h = p.setdefault("reversible", dict(origin=p["board"], first=p["turn"], moves=[]))
        p["quietPlies"] = len(h["moves"])
    assert len({r["id"] for r in positions}) == len(positions)
    cpus = args.cpus
    if len(set(cpus)) != len(cpus):
        parser.error("provide distinct CPUs")
    meta = dict(engineSha256=sha(args.engine), teacherSha256=sha(args.teacher), suiteSha256=sha(SUITE),
                suite="scripts/learning/b0-positions.json", network=NETWORK,
                budgetsMs=TIMES, depthCap=32, searchThreads=1, evaluation="classical",
                stableRoot=True, rootGraph=True, exchangeProbe=True, diagnosis="off", coldProcess=True,
                judgeHashMiB=4, judgeThreads=1, referenceNodes=REFERENCES, cpus=cpus, hardware=hardware())
    with ProcessPoolExecutor(max_workers=len(cpus)) as pool:
        if args.resume:
            data = read_json(args.out)
            for key in ("engineSha256","teacherSha256","suiteSha256","cpus"):
                if data["settings"][key] != meta[key]:
                    raise ValueError(f"resume metadata mismatch: {key}")
            rows = data["rows"]
        else:
            futures = [pool.submit(timed_lane, cpu, l, len(cpus), args.engine, positions)
                       for l,cpu in enumerate(cpus)]
            rows = sorted([r for f in futures for r in f.result()], key=lambda r:r["index"])
            data = dict(settings=meta, rows=rows, summaries={})
            write_json(args.out, data)
        if [r["id"] for r in rows] != [p["id"] for p in positions]:
            raise ValueError("missing / mismatched timed positions")
        groups = {"all":rows, "gamePositions":[], "fixtures":[]}
        for p,r in zip(positions,rows):
            groups["fixtures" if p["category"] in ("sparse","mate") else "gamePositions"].append(r)
        data["searchSummary"] = {tag:search_summary(group) for tag,group in groups.items()}
        for nodes in REFERENCES:
            if str(nodes) in data["summaries"]:
                continue
            queue = []
            for r in rows:
                moves = {item["bestMove"] for item in r["search"].values()}
                if len(moves) == 2:
                    queue.append((positions[r["index"]], moves))
            futures = [pool.submit(judge_lane, cpu, args.teacher, nodes, queue[l::len(cpus)])
                       for l,cpu in enumerate(cpus)]
            by_id = {k:v for f in futures for k,v in f.result().items()}
            for r in rows:
                if r["id"] in by_id:
                    r["forced"][str(nodes)] = by_id[r["id"]]
                r.setdefault("comparison", {})[str(nodes)] = compare(r, nodes)
            data["summaries"][str(nodes)] = summarize(rows, nodes)
            write_json(args.out, data)
            print("summary", nodes, data["summaries"][str(nodes)], flush=True)
        data["judgeGroups"] = {tag:{str(n):summarize(group, n) for n in REFERENCES} for tag,group in groups.items()}
        write_json(args.out, data)


if __name__ == "__main__":
    main()
