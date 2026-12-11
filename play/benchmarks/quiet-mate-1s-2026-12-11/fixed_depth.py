"""Paired cost of the cannon-screen mate check on the frozen B0 roots."""
import argparse
from pathlib import Path
from statistics import median
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "scripts/learning"))
from b0_benchmark import SUITE, affinity, read_json, search, sha, write_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("control", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--cpu", type=int, default=14)
    args = parser.parse_args()
    engines = {"control": args.control, "candidate": args.candidate}
    affinity(1 << args.cpu)
    rows = read_json(SUITE)["positions"]
    rounds = []
    roots = []
    for engine in engines.values():
        search(engine, rows[0], depth=6)
    for repeat in range(8):
        totals = dict.fromkeys(engines, 0)
        for index, row in enumerate(rows):
            if repeat == 0:
                roots.append({"id": row["id"], "runs": {}})
            names = list(engines)
            if (repeat + index) % 2:
                names.reverse()
            for name in names:
                result = search(engines[name], row, depth=6)
                elapsed = result.pop("elapsedMs")
                totals[name] += elapsed
                if repeat == 0:
                    roots[index]["runs"][name] = {**result, "elapsedMs": []}
                saved = roots[index]["runs"][name]
                assert result == {k:v for k,v in saved.items() if k != "elapsedMs"}
                saved["elapsedMs"].append(elapsed)
        rounds.append(totals)
    totals = {name:sum(row["runs"][name]["nodes"] for row in roots) for name in engines}
    paired = [100 * (r["candidate"]/r["control"] - 1) for r in rounds]
    summary = dict(roundMs=rounds, pairedTimePctMedian=median(paired), totalNodes=totals,
                   moveChanges=sum(row["runs"]["control"]["bestMove"] != row["runs"]["candidate"]["bestMove"]
                                   for row in roots))
    write_json(HERE / "fixed-depth.json", dict(summary=summary, roots=roots, depth=6, cpu=args.cpu,
               hashes={name:sha(path) for name,path in engines.items()}, suiteSha256=sha(SUITE),
               settings="Eight alternated pairs per root, cold processes, one thread, quiet diagnostics, "
                        "stable root, no root graph or exchange probe; engine-reported milliseconds."))
    print(summary)


if __name__ == "__main__":
    main()
