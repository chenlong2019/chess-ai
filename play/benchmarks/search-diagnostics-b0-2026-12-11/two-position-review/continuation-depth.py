"""Compare iterative deepening for the rook and elephant on the frozen cannon root."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
sys.path.insert(0, str(REPO / "scripts/learning"))

from b0_benchmark import SUITE, read_json, search, sha, write_json
from b0_ordering_review import legal
from b0_two_position_reference import depth_search

MOVES = ("6242", "6947")
REFERENCE_DEPTHS = (7, 9, 11, 12, 13, 14, 15)


def iteration_trace(engine, position, moves, move, depth):
    bans = [m for m in moves if m != move] if move else []
    report = search(engine, position, depth=depth, bans=bans, mode="lite")
    iterations = [
        {key: row[key] for key in ("depth", "completed", "publishedDepth", "bestMove", "score",
                                    "nodes", "nodesDelta", "pv")}
        for row in report["iterations"]
    ]
    final = report["result"]
    assert [row["depth"] for row in iterations] == list(range(1, depth+1))
    assert all(row["completed"] and row["publishedDepth"] <= row["depth"] for row in iterations)
    assert final["completedDepth"] == iterations[-1]["publishedDepth"]
    assert final["nodes"] == sum(r["nodesDelta"] for r in iterations)
    assert final["score"] == iterations[-1]["score"] and final["bestMove"] == iterations[-1]["bestMove"]
    if move:
        assert all(row["bestMove"] == move and row["publishedDepth"] == row["depth"] for row in iterations)
    return dict(requestedDepth=depth, result={k:final[k] for k in ("completedDepth","bestMove","score","nodes","pv")},
                iterations=iterations)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=REPO/"modules/xiangqi-engine/build/release/chess-cpp.exe")
    parser.add_argument("--teacher", required=True, type=Path)
    parser.add_argument("--out", type=Path, default=HERE/"continuation-depth.json")
    args = parser.parse_args()
    saved = read_json(HERE/"reference.json")
    assert sha(args.engine) == saved["engineSha256"] and sha(args.teacher) == saved["teacherSha256"]
    assert sha(SUITE) == saved["suiteSha256"]
    position = saved["cases"]["cannon"]["position"]
    moves = legal(args.engine, position)
    assert set(MOVES) <= set(moves)
    with ThreadPoolExecutor(max_workers=4) as pool:
        local_jobs = {move:pool.submit(iteration_trace, args.engine, position, moves, move, 16 if move else 15)
                      for move in ("", *MOVES)}
        reference_jobs = {(move, depth):pool.submit(depth_search, args.teacher, position, depth, move)
                          for depth in REFERENCE_DEPTHS for move in MOVES}
        references = {move:{} for move in MOVES}
        for (move, depth),job in reference_jobs.items():
            r = job.result()
            assert r["historyRisk"] is None and r["unit"] == "cp"
            references[move][depth] = r
        local = {}
        for move,job in local_jobs.items():
            trace = job.result()
            local[move or "unrestricted"] = trace
            print(move or "unrestricted", [(i["depth"],i["publishedDepth"],i["bestMove"],i["score"])
                  for i in trace["iterations"] if i["depth"]>=7], flush=True)
    write_json(args.out, dict(engineSha256=saved["engineSha256"],teacherSha256=saved["teacherSha256"],
               suiteSha256=saved["suiteSha256"],position=position,scorePerspective="red",
               settings="Classical B0 gameplay preset, one thread, fresh TT per run. Each local column is "
                        "one full iterative-deepening run with completed and published depth recorded separately. "
                        "Teacher NNUE uses an independent cold 4 MiB TT for each fixed-depth forced search.",
               local=local, teacherForcedDepth=references))


if __name__ == "__main__":
    main()
