"""Check frozen candidates against published static scores and the two tactical suites."""
import argparse
from collections import Counter
import json
from pathlib import Path
import statistics
import subprocess
import sys

from nnue_teacher import sha
from run import save


TESTS = Path("modules/xiangqi-engine/tests")
TACTICS = ("search_flying_general_pin.py", "search_tactical_losses.py")
PHASES = ("opening", "middlegame", "endgame")
V4 = Path("modules/xiangqi-engine/models/xiangqi-v4.nnue")


def metrics(rows, scores):
    def measure(indices):
        errors = [scores[i] - rows[i]["teacherCpRed"] for i in indices]
        return {
            "n": len(errors), "maeCp": statistics.mean(map(abs, errors)),
            "meanSignedErrorCpRed": statistics.mean(errors),
        }
    return {phase: measure(i for i, row in enumerate(rows) if row["phase"] == phase)
            for phase in PHASES} | {"overall": measure(range(len(rows)))}


def evaluate(engine, network, rows):
    command = [engine, "nnue-features", "--nnue", network, "--search-score"]
    batch = "".join(f"{r['board']} {r['turn']}\n" for r in rows)
    lines = subprocess.check_output(command, input=batch, text=True, timeout=30).splitlines()
    if len(lines) != len(rows):
        raise ValueError("Engine returned a different number of positions")
    _, classical, predicted = zip(*(map(int, line.split()) for line in lines), strict=True)
    return classical, predicted


def run(args):
    rows = [json.loads(s) for s in args.holdout.read_text(encoding="utf-8-sig").splitlines()]
    if Counter(r["phase"] for r in rows) != {phase: 60 for phase in PHASES} or len({r["id"] for r in rows}) != 180:
        raise ValueError("Expected 180 distinct published roots, 60 in each phase")
    models = {"v4": (V4, json.loads(Path("scripts/learning/nnue_short_protocol.json").read_bytes())["baseSha256"])}
    if args.training:
        arms = json.loads(args.training.read_bytes())["arms"]
        for name in ("head-only", "full"):
            models[name] = args.training.parent / (name+".nnue"), arms[name]["sha256"]
    provenance = {
        "holdoutSha256": sha(args.holdout), "engineSha256": sha(args.engine),
        "testSha256": {name: sha(TESTS/name) for name in TACTICS},
        "score": "Red-perspective guarded static evaluation against the archived 65536-node Fairy-Stockfish score",
    }
    result = {"provenance": provenance, "models": {}}
    if args.out.exists():
        saved = json.loads(args.out.read_bytes())
        if saved["provenance"] != provenance:
            raise ValueError("Existing report uses different inputs")
        result = saved
    for name, (network, expected) in models.items():
        if sha(network) != expected:
            raise ValueError(f"Frozen {name} SHA256 mismatch")
        previous = result["models"].get(name)
        if previous:
            if previous["sha256"] != expected:
                raise ValueError(f"Existing report describes another {name} candidate")
            continue
        classical, predicted = evaluate(args.engine, network, rows)
        if name == "v4" and list(predicted) != [r["v4"] for r in rows]:
            raise ValueError("Native baseline differs from the published per-position v4 scores")
        result["classicalStatic"] = metrics(rows, classical)
        checks = {}
        for test in TACTICS:
            check = subprocess.run([sys.executable, TESTS/test, args.engine, network], text=True,
                                   capture_output=True, timeout=600)
            checks[test] = {"passed": check.returncode == 0}
            if check.returncode:
                checks[test]["failure"] = (check.stdout + check.stderr).strip()
        if sha(network) != expected:
            raise ValueError(f"{name} changed during verification")
        baseline_errors = [abs(r["v4"] - r["teacherCpRed"]) for r in rows]
        differences = [abs(score - r["teacherCpRed"]) - old
                       for r, score, old in zip(rows, predicted, baseline_errors, strict=True)]
        result["models"][name] = {
            "sha256": expected, "static": metrics(rows, predicted), "tactical": checks,
            "smallerErrorThanV4": sum(d < 0 for d in differences),
            "largerErrorThanV4": sum(d > 0 for d in differences),
            "equalErrorToV4": differences.count(0), "meanAbsoluteErrorChangeCpVsV4": statistics.mean(differences),
        }
        args.out.parent.mkdir(parents=True, exist_ok=True)
        save(args.out, result)
        print(name, result["models"][name]["static"]["overall"], checks, flush=True)
    return all(check["passed"] for name in models for check in result["models"][name]["tactical"].values())


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--engine", type=Path, default=Path("modules/xiangqi-engine/build/nnue-eval-check/chess-cpp.exe"))
    cli.add_argument("--holdout", type=Path, default=Path("docs/nnue-v4-holdout.jsonl"))
    cli.add_argument("--training", type=Path, help="Frozen training.json next to head-only.nnue and full.nnue")
    cli.add_argument("--out", type=Path, default=Path("play/learning/nnue-v5/regressions.json"))
    if not run(cli.parse_args()):
        sys.exit("At least one frozen candidate failed a tactical regression. See the JSON report.")
