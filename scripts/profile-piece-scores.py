"""Attribute grouped classical evaluation time in an XIANGQI_PROFILE_PIECES build."""
import argparse
import json
import os
from pathlib import Path
import subprocess


KINDS = ("rook", "horse", "king", "cannon", "pawn")
PHASES = ("opening", "middlegame", "endgame")


def search(engine, row, depth):
    command = [str(engine.resolve()), "search", row["board"], row["turn"], str(depth), "0", "1",
               "--fixed-depth", "--no-root-graph", "--no-exchange-probe"]
    result = subprocess.run(command, text=True, capture_output=True, check=True,
                            env={**os.environ, "CHESS_CPP_STABLE_ROOT": "1"})
    tokens = result.stdout.split()
    fields = dict(zip(tokens[::2], tokens[1::2]))
    signature = tuple(fields[k] for k in ("bestmove", "score", "depth", "nodes", "proven"))
    return signature, result.stderr.splitlines()


def run_phase(args, rows):
    if not rows:
        raise ValueError("no positions for this phase")
    # Uniformly spaced roots in file order. Use all roots when the sample is larger.
    n = min(args.per_phase, len(rows))
    selected = [rows[i * (len(rows) - 1) // max(1, n - 1)] for i in range(n)]
    groups = [0] * len(KINDS)
    samples = evaluations = 0
    elapsed = [0.0] * len(KINDS)
    for row in selected:
        reference = search(args.reference, row, args.depth)[0] if args.reference else None
        for _ in range(args.repetitions):
            signature, lines = search(args.engine, row, args.depth)
            if reference is not None and signature != reference:
                raise ValueError(f"search result differs for {row['board']}: {signature} vs {reference}")
            for line in lines:
                if not line.startswith("piece_profile "):
                    continue
                evaluations_here, num, empty_ns, *pairs = map(int, line.split()[1:])
                if len(pairs) != 2 * len(KINDS) or num == 0:
                    raise ValueError(f"invalid profile: {line}")
                samples += num
                evaluations += evaluations_here
                for k, (count, ns) in enumerate(zip(pairs[::2], pairs[1::2])):
                    groups[k] += count
                    elapsed[k] += ns - count * (empty_ns / num)
    if not samples or sum(elapsed) <= 0:
        raise ValueError("no timing samples; use a profile build and nonterminal search positions")
    return {"positions": n, "evaluations": evaluations, "sampled_evaluations": samples,
            "pieces": {name: {"sampled_groups": groups[k],
                              "ns_per_sampled_evaluation": round(elapsed[k] / samples, 2),
                              "percent_of_group_time": round(100 * elapsed[k] / sum(elapsed), 2)}
                       for k, name in enumerate(KINDS)}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", type=Path, help="chess-cpp built with -DXIANGQI_PROFILE_PIECES=ON")
    parser.add_argument("corpus", type=Path, help="JSONL positions with phase, board and turn fields")
    parser.add_argument("--reference", type=Path, help="equivalent uninstrumented chess-cpp to verify search results")
    parser.add_argument("--depth", type=int, default=7)
    parser.add_argument("--per-phase", type=int, default=12)
    parser.add_argument("--repetitions", type=int, default=3)
    args = parser.parse_args()
    if not 1 <= args.depth <= 64 or args.per_phase < 1 or args.repetitions < 1:
        parser.error("depth must be 1..64 and sample sizes must be positive")
    rows = [json.loads(line) for line in args.corpus.read_text(encoding="utf-8").splitlines() if line.strip()]
    results = {phase: run_phase(args, [r for r in rows if r["phase"] == phase]) for phase in PHASES}
    print(json.dumps({"depth": args.depth, "repetitions": args.repetitions, "phases": results}, indent=2))


if __name__ == "__main__":
    main()
