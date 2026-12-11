"""Check a pre-instrumentation binary against the B0 matrix and a same-weight NNUE sample."""
import argparse
from pathlib import Path

from b0_benchmark import SUITE, affinity, read_json, records, search, sha, signature, spaced, write_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path, help="completed matrix and manifest directory")
    parser.add_argument("--engine", required=True, type=Path)
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--nnue", type=Path, default=Path("modules/xiangqi-engine/models/xiangqi-v4.nnue"))
    parser.add_argument("--affinity", type=lambda value: int(value, 0), default=0)
    args = parser.parse_args()
    manifest = read_json(args.out / "manifest.json")
    if (sha(args.engine), sha(args.baseline), sha(SUITE)) != (
            manifest["binarySha256"], manifest["baselineSha256"], manifest["suiteSha256"]):
        raise ValueError("parity inputs differ from matrix inputs")
    affinity(args.affinity)
    positions = read_json(SUITE)["positions"]
    matrix = {}
    for rec in records(args.out, ("matrix",)):
        if rec["arm"] == "both" and rec["repeat"] == 0:
            matrix[rec["id"], rec["mode"]] = rec["result"]
    classical, neural = [], []
    # The old CLI returns a move/score signature, but does not emit a PV.
    for row in positions:
        old = search(args.baseline, row)
        variants = [matrix[row["id"], mode] for mode in ("off", "lite", "deep")]
        if any(signature(result) != signature(old) for result in variants) or variants[1]["pv"] != variants[2]["pv"]:
            raise ValueError(f"classical mismatch at {row['id']}")
        classical.append(dict(id=row["id"], baseline=old, currentOff=variants[0],
                              pvLite=variants[1]["pv"], pvDeep=variants[2]["pv"]))
    for row in spaced(positions, 1):
        options = dict(nnue=args.nnue, experiment=manifest["experimentId"])
        old = search(args.baseline, row, **options)
        off = search(args.engine, row, **options)
        reports = [search(args.engine, row, mode=mode, label=f"parity-nnue-{row['id']}-{mode}", **options)
                   for mode in ("lite", "deep")]
        lite, deep = (run["result"] for run in reports)
        if any(signature(result) != signature(old) for result in (off, lite, deep)) or lite["pv"] != deep["pv"]:
            raise ValueError(f"NNUE mismatch at {row['id']}")
        neural.append(dict(id=row["id"], category=row["category"], baseline=old, currentOff=off,
                           currentLite=lite, currentDeep=deep, modelFormatVersion=reports[0]["config"]["modelFormatVersion"]))
    result = dict(experimentId=manifest["experimentId"], engine=manifest["binarySha256"], baseline=manifest["baselineSha256"],
                  suite=manifest["suiteSha256"], matrix=sha(args.out/"matrix.jsonl.gz"), affinity=args.affinity,
                  nodeDefinition="inclusive visit count, single thread, fixed depth 6, gameplay preset, graph/exchange disabled",
                  comparison=["bestMove", "score", "nodes", "completedDepth", "proven"],
                  pvComparison="candidate lite vs deep (the previous executable does not expose PV)",
                  classical=dict(positions=len(classical), nodesPerMode=sum(r["baseline"]["nodes"] for r in classical),
                                 matrixRepeat=0, arm="both", records=classical),
                  nnue=dict(positions=len(neural), nodesPerMode=sum(r["baseline"]["nodes"] for r in neural),
                            weights=args.nnue.name, weightsSha256=sha(args.nnue), records=neural))
    write_json(args.out/"parity.json", result)
    print(f"All {len(classical)} classical and {len(neural)} NNUE roots matched the old engine.")


if __name__ == "__main__":
    main()
