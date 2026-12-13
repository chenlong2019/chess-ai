"""Avoid a second cannon turn that only wins a low-value pawn."""
import json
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


# Compare the same forced root with and without heuristics, so changes in
# evaluation do not change the expected penalty. No prior move costs tempo.
def forced(board, move, enabled):
    legal = subprocess.check_output([ENGINE, "legal", board, "red"], text=True, timeout=5).split()
    assert move in legal
    args = [ENGINE, "search", board, "red", "4", "0", "1", "--fixed-depth", "--profile",
            "--root-heuristics", str(enabled), "--no-exchange-probe", "--no-root-graph"]
    for other in legal:
        if other != move:
            args.extend(("--ban", other))
    parts = subprocess.check_output(args, text=True, timeout=10).split()
    values = dict(zip(parts[::2], parts[1::2]))
    assert values["bestmove"] == move
    return int(values["score"]), int(values["tempo_penalties"])


exposed = "0800cba00/0000b0000/0d00a000d/e09000000/00000000e/720670000/008000007/060030200/000040000/013450010"
checking = "800bc0000/000000000/000000000/000000000/000000000/000000000/000070000/060000000/000000000/000050000"
for board, move, penalty in ((exposed, "1712", 55), (exposed, "1716", 45),
                             (exposed, "1737", 0), (checking, "1710", 0)):
    raw, off = forced(board, move, 0)
    score, count = forced(board, move, 1)
    assert raw - score == penalty and not off and bool(count) == bool(penalty), (move, raw, score, count)


# Replay two actual plies. A legal second cannon move must be searched even
# when other pieces can move. Isolate it only afterwards to measure the cost.
for top, weight, expected in (("0000c0908/000080000", 0, 60),
                              ("0000c0908/000000000", 11, 19),
                              ("0000c0000/000000000", 16, 0)):
    origin = top + "/000000000/000000e00/000000000/000000000/000000000/060000000/000000000/100500000"
    args = [ENGINE, "search", origin, "red", "4", "0", "1", "--fixed-depth", "--no-root-graph",
            "--no-exchange-probe", "--play", "1716", "--play", "4050", "--diagnostics", "deep"]
    report = json.loads(subprocess.check_output(args + ["--root-heuristics", "1"], text=True, timeout=10))
    assert report["position"]["classicalPhase"]["endgame"] == weight
    candidates = {r["move"] for r in report["workers"][0]["roots"] if r["completed"] and r["depth"] == 4}
    assert "1615" in candidates and "0919" in candidates
    bans = [word for m in sorted(candidates) if m != "1615" for word in ("--ban", m)]
    scores = []
    for enabled in ("0", "1"):
        result = json.loads(subprocess.check_output(args + bans + ["--root-heuristics", enabled],
                                                    text=True, timeout=10))["result"]
        assert result["bestMove"] == "1615"
        scores.append(result["score"])
    assert scores[0] - scores[1] == expected, (weight, scores)
    excluded = json.loads(subprocess.check_output(args + ["--root-heuristics", "1", "--ban", "1615"],
                                                  text=True, timeout=10))
    assert not any(r["move"] == "1615" for r in excluded["workers"][0]["roots"])


# Replay a full turn in one persistent worker. Both sides played the first
# two plies of the line in the archived 9a4e877 game. Filtering out the
# predicted continuation used to leave only moves that lost in one.
defend = "000c0ba00/062000000/0007a0000/00000000d/0000e0000/e00009000/000070000/000030000/000040000/000054300"
for threads in (1, 2):
    args = ["search", defend, "black", "7", "0", str(threads), "--fixed-depth", "--no-root-graph",
            "--no-exchange-probe", "--diagnostics", "lite"]
    requests = [args, args + ["--play", "8343", "--play", "1113"]]
    commands = "".join("\t".join([str(i), *a]) + "\n" for i, a in enumerate(requests))
    output = subprocess.check_output([ENGINE, "serve"], input=commands, text=True, timeout=15,
                                     env={**os.environ, "CHESS_CPP_STABLE_ROOT": "1"})
    before, after = [json.loads(line)["result"] for line in output.splitlines()]
    assert before["pv"][:3] == ["8343", "1113", "4323"]
    assert after["bestMove"] == before["pv"][2] and after["completedDepth"] == 7
    assert not after["proven"] and after["score"] > -998000
