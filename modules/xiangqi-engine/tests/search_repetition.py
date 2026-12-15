"""Cross-root repetition tests from self-play games 5 and 36, plus peaceful cycles."""
import json
import subprocess
import sys
import os

exe = sys.argv[1]


def position_after(board, turn, moves):
    rows = [list(rank) for rank in board.split("/")]
    for code in moves:
        x, y, u, v = map(int, code)
        rows[v][u], rows[y][x] = rows[y][x], "0"
        turn = "red" if turn == "black" else "black"
    return "/".join(map("".join, rows)), turn


def bookcheck(origin, first, moves, candidate):
    board, turn = position_after(origin, first, moves)
    return subprocess.check_output([exe, "bookcheck", board, turn, candidate, origin, first,
                                    "".join(moves) or "-"], text=True).strip()


def cycle_search(origin, first, moves, *, only=None, enabled=True, depth=5, quality=False):
    board, turn = position_after(origin, first, moves)
    flags = ["--fixed-depth", "--diagnostics", "lite", "--root-heuristics", str(int(enabled)),
             "--reversible", f"{origin},{first},{''.join(moves) or '-'}"]
    if quality:
        flags += ["--threat-ordering", "1", "--cycle-search", "1", "--tactical-verification", "1"]
    if only:
        legal = subprocess.check_output([exe, "legal", board, turn], text=True).split()
        assert only in legal
        flags += [arg for code in legal if code != only for arg in ("--ban", code)]
    report = json.loads(subprocess.check_output([exe, "search", board, turn, str(depth), "0", "1", *flags],
                        text=True, env={**os.environ, "CHESS_CPP_STABLE_ROOT": "1"}))
    counts = report["counters"]
    return report["result"], tuple(counts[k] for k in ("returnChecks", "closedCheckLoops", "rootCheckPenalties"))


def search(board, turn, moves, only=None, stats=None, provisional=False, depth=3):
    flags = [arg for code in moves for arg in ("--play", code)]
    if stats is not None:
        flags.append("--profile")
    if only is not None:
        current, side = position_after(board, turn, moves)
        choices = subprocess.check_output([exe, "legal", current, side], text=True).split()
        assert only in choices
        flags += [arg for code in choices if code != only for arg in ("--ban", code)]
    env = {**os.environ, "CHESS_CPP_STABLE_ROOT": "1"} if provisional else None
    words = subprocess.check_output([exe, "search", board, turn, str(depth), "10000", "1", *flags],
                                    text=True, stderr=subprocess.PIPE, env=env).split()
    if stats is not None:
        stats.update(zip(words[::2], words[1::2]))
    return words[1], int(words[3])


opening_stats = {}
search("start", "red", [], stats=opening_stats)
assert int(opening_stats["legal_move_cache_hits"]) > 0
assert int(opening_stats["legal_move_history_checks"]) == 0

# After a single horse move no previous board has occurred twice. Loading
# that move twice used to send quiet replies through repetition adjudication.
one_move_stats = {}
search("start", "red", ["1927"], stats=one_move_stats, depth=1)
assert int(one_move_stats["legal_move_queries"]) > 0
assert int(one_move_stats["legal_move_history_checks"]) == 0


for board, side, cycle in [
    ("000010a00/0000b0100/00000c090/000000000/00a00000e/706000000/0000e00d7/000030000/000040000/083504000",
     "red", ["6162", "5251", "6261", "5152"]),
    ("00abc0000/0000b0000/0000a0900/e20000000/000000000/700000001/000000000/000d34000/000050000/003000080",
     "black", ["7978", "4849", "7879", "4948"]),
]:
    # One completed checking cycle is enough to prefer a non-repeating move,
    # before the formal third-occurrence ban applies.
    one_cycle = search(board, side, cycle, provisional=True)
    assert one_cycle[0] != cycle[0], one_cycle
    assert bookcheck(board, side, [], cycle[0]) == "ok"
    assert bookcheck(board, side, cycle[:-1], cycle[-1]) == "skip"  # would repeat
    assert bookcheck(board, side, cycle, one_cycle[0]) == "skip"  # prior root
    # The defender restores the third position one ply inside the search.
    line = cycle * 2
    stats = {}
    move, score = search(board, side, line[:-1], only=line[-1], stats=stats)
    assert move == line[-1] and score != 0
    # Captures start a fresh reversible history, while the repeat itself needs adjudication.
    hits = int(stats["legal_move_cache_hits"])
    history_checks = int(stats["legal_move_history_checks"])
    assert hits > 0 and history_checks > 0
    assert hits + history_checks <= int(stats["legal_move_queries"])
    # The same state at the root requires the checking side to vary.
    move, _ = search(board, side, line)
    assert move not in ("none", cycle[0])
    move, score = search(board, side, line, only=cycle[0])
    assert move == "none" and score < -998900
    banned, _ = cycle_search(board, side, line, only=cycle[0], quality=True)
    assert banned["bestMove"] == "none" and banned["score"] < -998900
    assert bookcheck(board, side, line, cycle[0]) == "skip"  # forbidden long check

# A rook gave three checks, paused for a cannon move and can now restart the
# same cycle. The diagram alone is not sufficient evidence to avoid the move.
origin = "000000000/000c00000/000000000/000000000/e00000001/007000000/700000000/000800000/d00050000/000000000"
line = "3738 4849 3839 4948 3938 4849 0828 8444".split()
current, side = position_after(origin, "black", line)
assert bookcheck(current, side, [], "3839") == "ok"
assert bookcheck(origin, "black", line, "3839") == "skip"
assert bookcheck(origin, "black", line, "3832") == "ok"
assert cycle_search(current, side, [])[1] == (0, 0, 0)
assert cycle_search(origin, "black", line, enabled=False)[1] == (0, 0, 0)
forced, counts = cycle_search(origin, "black", line, only="3839")
assert forced["bestMove"] == "3839" and counts == (0, 0, 0)
forced, counts = cycle_search(origin, "black", line, only="3839", quality=True)
assert forced["bestMove"] == "3839" and counts == (0, 0, 0)
alternative, counts = cycle_search(origin, "black", line, depth=8)
assert alternative["bestMove"] not in ("none", "3839") and all(counts), (alternative, counts)
_, (returns, closed, restarted) = cycle_search(origin, "black", line[:4])
assert returns and closed and not restarted

# The black advisor now occupies the old escape square. The same rook move
# still checks, but the old forced sequence cannot be replayed.
blocked = "001b0b000/0000c0700/00000000a/000000000/000000000/000000300/000000000/000860000/000050000/000000000"
line = "2025 3734 4849 8264 2521 4142 2122 4241 2221 4142 4748 5041".split()
assert bookcheck(blocked, "red", line, "2122") == "ok"
assert cycle_search(blocked, "red", line)[1] == (0, 0, 0)
assert cycle_search(blocked, "red", line, quality=True)[1] == (0, 0, 0)

# Every other root move loses immediately to checkmate or stalemate.
# The checking move must remain available even with other legal moves.
danger = "00a000000/0000c0000/0000a0000/000000000/000000000/000091008/000000000/000000000/000005000/000000000"
line = "5551 4140 5150 4041 5051 4140 5859 4537".split()
rescue, counts = cycle_search(danger, "red", line)
assert rescue["bestMove"] == "5150" and counts[2] and rescue["score"] > -998900
rescue, counts = cycle_search(danger, "red", line, quality=True)
assert rescue["bestMove"] == "5150" and counts[2] and rescue["score"] > -998900

# Peaceful repeated layouts from an unbalanced position. After one cycle a
# second occurrence remains playable. At three, the root and its parent agree.
board = "00000c000/000000008/000000000/000000000/000000000/000000000/700000000/000000000/100000000/000050000"
cycle = ["0807", "8182", "0708", "8281"]
assert search(board, "red", cycle[:-1], only=cycle[-1])[1] < 0
assert search(board, "red", cycle)[0] != "none"
assert search(board, "red", (cycle * 2)[:-1], only=cycle[-1]) == (cycle[-1], 0)
assert search(board, "red", cycle * 2) == ("none", 0)
draw, _ = cycle_search(board, "red", cycle * 2, quality=True)
assert draw["bestMove"] == "none" and draw["score"] == 0
try:
    search(board, "red", cycle * 2 + cycle[:1])
except subprocess.CalledProcessError as error:
    assert "after a repetition draw" in error.stderr
else:
    raise AssertionError("replay continued a neutral threefold")

assert bookcheck(board, "red", cycle * 2, "0807") == "skip"  # terminal threefold
assert bookcheck(board, "red", [], "0809") == "ok"
assert bookcheck(board, "red", [], "0800") == "skip"  # rook blocked by own pawn
bare = "00000c000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000050000"
assert bookcheck(bare, "red", [], "4948") == "skip"  # legal move after a material draw

# A 61-ply geometrically legal line with distinct positions and no captures.
# The same quiet moves become sensitive to the draw clock after ply 58.
horse = "000000000/0000c0000/00000b000/000000000/000000000/000000000/000000000/000000020/000000000/000500000"
sequence = ("415177585150583750513749524139385152495741325745324145645251648551528573524273544252544641324658"
            "525138395152394932414948413258463241484741504665504165445242475741524425424125044151042351502315"
            "5040152340302315303115363141362841402849524149284150")
line = [sequence[i:i+4] for i in range(0, len(sequence), 4)]
for ply, expected in [(58, "ok"), (59, "skip"), (60, "skip")]:
    assert bookcheck(horse, "black", line[:ply], line[ply]) == expected

for move, origin, first, moves in [("9988", board, "red", "-"), ("0807", board, "green", "-"),
                                   ("0807", horse, "black", "-"), ("0807", board, "red", "088")]:
    error = subprocess.run([exe, "bookcheck", board, "red", move, origin, first, moves],
                           text=True, capture_output=True)
    assert error.returncode == 1 and not error.stdout and error.stderr
