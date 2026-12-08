"""Score five-piece exchange decisions against the project's four-piece solver.

On the last reversible ply every root move has a known outcome. At a fresh
clock ordinary non-captures remain unlabelled. A proven winning capture
still certifies a winning parent.
"""

import argparse
import json
import subprocess
from pathlib import Path


# ICCS squares, lowercase for Black. All starting positions are Red to move.
POSITIONS = {
    "horse-vs-advisor": "KD0 NF3 kE8 aF7 rH2",
    "advisor-vs-horse": "KD0 AE1 kE8 nH7 cF2",
    "cannon-own-screen": "KD0 CH2 AF2 kE8 nB2",
    "guards-only": "KE0 BC0 kD9 aE8 nF0",
    "pawn-vs-elephant": "KF0 PD6 kE8 aD7 bG9",
    "elephant-vs-horse": "KD0 BE2 kE8 nH7 rC4",
    "pawn-on-palace-gate": "KD0 PF8 kE9 aD9 rE8",
}
PIECES = "0RNBAKCPrnbakcp"


def setup(pieces):
    cells = ["0"] * 90
    for piece, file, rank in pieces.split():
        at = (9 - int(rank)) * 9 + ord(file) - ord("A")
        assert cells[at] == "0"
        cells[at] = format(PIECES.index(piece), "x")
    return "/".join("".join(cells[i:i+9]) for i in range(0, 90, 9))


def advance(board, move):
    x, y, tx, ty = map(int, move)
    cells = list(board.replace("/", ""))
    start, dest = y * 9 + x, ty * 9 + tx
    capture = cells[dest] != "0"
    cells[dest], cells[start] = cells[start], "0"
    return "/".join("".join(cells[i:i+9]) for i in range(0, 90, 9)), capture


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def outcomes(engine, graph, board, quiet_plies):
    values = {}
    for move in output(engine, "legal", board, "red").split():
        child, capture = advance(board, move)
        if capture:
            line = f"{child} 1 10000 {child} 1 -\n"
            result = subprocess.check_output([graph], input=line, text=True).split()
            if result[0] != "ok":
                raise ValueError(f"unsolved exchange {move}: {result}")
            score = -int(result[2])
            value = (score > 0) - (score < 0)
        elif not output(engine, "legal", child, "black"):
            value = 1
        else:
            value = 0 if quiet_plies == 59 else None
        values[move] = value
    return values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", type=Path)
    parser.add_argument("graph", type=Path)
    parser.add_argument("--ms", type=int, default=5000)
    parser.add_argument("--quiet-plies", type=int, choices=(0, 59), default=59)
    args = parser.parse_args()
    for label, pieces in POSITIONS.items():
        board = setup(pieces)
        values = outcomes(args.engine, args.graph, board, args.quiet_plies)
        known = [value for value in values.values() if value is not None]
        best = max(known) if known and (1 in known or len(known) == len(values)) else None
        report = output(args.engine, "search", board, "red", "64", str(args.ms),
                        "1", "--quiet-plies", str(args.quiet_plies), "--profile").splitlines()
        fields = report[0].split()
        search = dict(zip(fields[::2], fields[1::2]))
        print(json.dumps(dict(case=label, board=board, quiet=args.quiet_plies, best=best,
                              played=values[search["bestmove"]], **search)), flush=True)


if __name__ == "__main__":
    main()
