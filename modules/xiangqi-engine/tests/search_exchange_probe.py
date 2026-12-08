"""Compare ordinary search at five pieces with the proven four-piece child."""
import os
import subprocess
import sys


engine, graph = sys.argv[1:]
mate = 998999
horse = "000000000/0000c0000/00000b000/000000000/000000000/000000000/000000000/000002000/0000000e0/000500000"
losing_guard = "000000000/0000c0000/000000000/000000000/000000000/000000000/000000000/00000e000/000040090/000500000"
drawn_pawn = "000b0e700/000000000/000c00000/000000000/000000000/000000000/000000000/000000000/000000000/000050000"


def after(board, move):
    squares = list(board.replace("/", ""))
    x, y, tx, ty = map(int, move)
    squares[ty * 9 + tx], squares[y * 9 + x] = squares[y * 9 + x], "0"
    return "/".join("".join(squares[i:i + 9]) for i in range(0, 90, 9))


def proof(board, turn):
    query = f"{board} {turn} 5000 {board} {turn} -\n"
    result = subprocess.check_output([graph], input=query, text=True).split()
    assert result[0] == "ok", result
    return int(result[2]), int(result[3])


def search(board, side, only=None, ms=5000, threads=1, extra=()):
    args = [engine, "search", board, side, "1", str(ms), str(threads), *extra]
    if only:
        legal = subprocess.check_output([engine, "legal", board, side], text=True).split()
        assert only in legal
        for move in legal:
            if move != only:
                args.extend(["--ban", move])
    if threads == 1:
        args.append("--profile")
    words = subprocess.check_output(args, text=True).split()
    return dict(zip(words[::2], words[1::2]))


for board, move, expected in [(horse, "5778", 1), (losing_guard, "4857", -1), (drawn_pawn, "6050", 0)]:
    child_score, distance = proof(after(board, move), 1)
    sign = (child_score < 0) - (child_score > 0)
    assert sign == expected
    # The incoming 59-ply clock vanishes on capture, even if its history is unknown.
    result = search(board, "red", move, extra=["--quiet-plies", "59"])
    assert int(result["score"]) == sign * (mate - 1 - distance), result
    assert int(result["exchange_hits"]) == 1 and result["bestmove"] == move, result

# One ply before the exchange, our sole allowed move offers the pawn to the horse.
# Its capture is searched inside quiescence and the proven distance includes both plies.
offered = horse.replace("000002000/0000000e0", "0000020e0/000000000")
result = search(offered, "black", "7778")
assert int(result["score"]) == -(mate - 2 - 34) and int(result["exchange_hits"]) == 1, result

parallel = search(horse, "red", threads=2)
assert parallel["bestmove"] == "5778" and int(parallel["score"]) == mate - 35, parallel
banned = search(horse, "red", extra=["--ban", "5778"])
assert banned["bestmove"] != "5778", banned

disabled = search(horse, "red", "5778", extra=["--no-exchange-probe"])
short = search(horse, "red", "5778", ms=100)
assert disabled["score"] == short["score"] and abs(int(short["score"])) < 10000
assert short["exchange_seeds"] == short["exchange_hits"] == disabled["exchange_hits"] == "0"

# Rook versus horse spans a larger graph than the seed budget. The unresolved
# probe must leave the ordinary search, including its returned score, usable.
large = horse.replace("00000b000", "000008000")
limited = search(large, "red", "5778", ms=1000)
reference = search(large, "red", "5778", ms=1000, extra=["--no-exchange-probe"])
assert limited["exchange_seeds"] == "1" and limited["exchange_hits"] == "0", limited
assert (limited["bestmove"], limited["score"]) == (reference["bestmove"], reference["score"])


def cli_root(board, side, *args, service=False):
    env = dict(os.environ)
    if service:
        env["CHESS_CPP_SKIP_ROOT_GRAPH"] = "1"
    else:
        env.pop("CHESS_CPP_SKIP_ROOT_GRAPH", None)
    proc = subprocess.run([engine, "search", board, side, "1", "5000", "1", *args],
                          text=True, capture_output=True, check=True, env=env)
    fields = proc.stdout.split()
    return dict(zip(fields[::2], fields[1::2])), proc.stderr.strip()


# Re-launch the CLI each turn, preserving the reversible suffix. All moves
# (including the defender's replies) must follow strictly decreasing distance.
child = after(horse, "5778")
board, side, line, full_line = child, "black", "", ""
origin, first = board, side
for distance in range(34, -1, -1):
    result, proof_line = cli_root(board, side, "--reversible", f"{origin},{first},{line or '-'}")
    assert proof_line == f"endgame-proof distance {distance}" and result["depth"] == "0", result
    assert int(result["score"]) == (mate - distance) * (-1 if side == "black" else 1)
    if distance == 0:
        assert result["bestmove"] == "none"
        break
    move = result["bestmove"]
    capture = board.split("/")[int(move[3])][int(move[2])] != "0"
    board = after(board, move)
    full_line += move
    side = "black" if side == "red" else "red"
    if capture:
        origin, first, line = board, side, ""
    else:
        line += move

# Start with two unknown quiet plies or legacy hashes. A replayed capture
# restores completeness. A replay made only of quiet moves cannot.
win_board, win_marker = cli_root(horse, "red", "--history", "a", "--quiet-plies", "2",
                                 "--play", "5778", "--play", full_line[:4])
assert win_marker.endswith("distance 33") and win_board["depth"] == "0"
for flags in [("--history", "a"), ("--quiet-plies", "2"), ("--no-root-graph",),
              ("--history", "a", "--play", full_line[:4]), ("--profile",)]:
    ordinary, marker = cli_root(child, "black", *flags)
    assert not marker and ordinary["depth"] == "1", flags

free, marker = cli_root(child, "black")
assert free["bestmove"] == full_line[:4] and marker.endswith("distance 34")
other, marker = cli_root(child, "black", "--ban", free["bestmove"])
assert other["bestmove"] != free["bestmove"] and marker.startswith("endgame-proof distance ")
ordinary, marker = cli_root(child, "black", service=True)
assert ordinary["depth"] == "1" and not marker
draw, marker = cli_root(after(drawn_pawn, "6050"), "black")
assert draw["score"] == "0" and marker == "endgame-proof distance none"
