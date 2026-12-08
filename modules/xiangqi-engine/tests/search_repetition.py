"""Cross-root repetition tests from self-play games 5 and 36, plus peaceful cycles."""
import subprocess
import sys

exe = sys.argv[1]


def search(board, turn, moves, only=None, stats=None):
    flags = [arg for code in moves for arg in ("--play", code)]
    if stats is not None:
        flags.append("--profile")
    if only is not None:
        rows = [list(rank) for rank in board.split("/")]
        side = turn
        for code in moves:
            x, y, u, v = map(int, code)
            rows[v][u], rows[y][x] = rows[y][x], "0"
            side = "red" if side == "black" else "black"
        current = "/".join(map("".join, rows))
        choices = subprocess.check_output([exe, "legal", current, side], text=True).split()
        assert only in choices
        flags += [arg for code in choices if code != only for arg in ("--ban", code)]
    words = subprocess.check_output([exe, "search", board, turn, "3", "10000", "1", *flags],
                                    text=True, stderr=subprocess.PIPE).split()
    if stats is not None:
        stats.update(zip(words[::2], words[1::2]))
    return words[1], int(words[3])


opening_stats = {}
search("start", "red", [], stats=opening_stats)
assert int(opening_stats["legal_move_cache_hits"]) > 0
assert int(opening_stats["legal_move_history_checks"]) == 0


for board, side, cycle in [
    ("000010a00/0000b0100/00000c090/000000000/00a00000e/706000000/0000e00d7/000030000/000040000/083504000",
     "red", ["6162", "5251", "6261", "5152"]),
    ("00abc0000/0000b0000/0000a0900/e20000000/000000000/700000001/000000000/000d34000/000050000/003000080",
     "black", ["7978", "4849", "7879", "4948"]),
]:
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

# Peaceful repeated layouts from an unbalanced position. After one cycle a
# second occurrence remains playable. At three, the root and its parent agree.
board = "00000c000/000000008/000000000/000000000/000000000/000000000/700000000/000000000/100000000/000050000"
cycle = ["0807", "8182", "0708", "8281"]
assert search(board, "red", cycle[:-1], only=cycle[-1])[1] < 0
assert search(board, "red", cycle)[0] != "none"
assert search(board, "red", (cycle * 2)[:-1], only=cycle[-1]) == (cycle[-1], 0)
assert search(board, "red", cycle * 2) == ("none", 0)
try:
    search(board, "red", cycle * 2 + cycle[:1])
except subprocess.CalledProcessError as error:
    assert "after a repetition draw" in error.stderr
else:
    raise AssertionError("replay continued a neutral threefold")
