"""Avoid a second cannon turn that only wins a low-value pawn."""
import os
import subprocess
import sys

ENGINE = sys.argv[1]
BOARD = "80a0cba08/0000b0000/0090d0900/e0e0e0e0e/000000000/0070007d0/700070007/002060600/000000000/013454321"
ORIGIN = "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321"
MOVES = "17477062192712420919102226253041666572757767"


def search(with_history):
    args = [ENGINE, "search", BOARD, "black", "6", "2000", "1"]
    if with_history:
        args.extend(("--reversible", f"{ORIGIN},red,{MOVES}"))
    output = subprocess.check_output(
        args,
        text=True,
        timeout=15,
        env={**os.environ, "CHESS_CPP_STABLE_ROOT": "1"},
    )
    return dict(zip(output.split()[::2], output.split()[1::2]))


legal = subprocess.check_output(
    [ENGINE, "legal", BOARD, "black"], text=True, timeout=5
).split()
assert "7525" in legal, legal
assert search(False)["bestmove"] == "7525"
result = search(True)
assert result["bestmove"] != "7525", result
