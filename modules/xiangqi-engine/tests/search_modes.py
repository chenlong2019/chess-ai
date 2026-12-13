"""Check the individual gameplay switches, the legacy preset and worker reuse."""
import os
import subprocess
import sys

ENGINE = sys.argv[1]
BOARD = "80a0cba08/0000b0000/0090d0900/e0e0e0e0e/000000000/0070007d0/700070007/002060600/000000000/013454321"
ORIGIN = "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321"
MOVES = "17477062192712420919102226253041666572757767"
FLAGS = ("--root-verification", "--forward-pruning", "--singular-extension", "--root-heuristics")


def result(stdout):
    parts = stdout.split()
    return dict(zip(parts[::2], parts[1::2]))


def search(args, preset="0"):
    output = subprocess.check_output([ENGINE, "search", *args], text=True, timeout=30,
                                     env={**os.environ, "CHESS_CPP_STABLE_ROOT": preset})
    return result(output)


def signature(row):
    return tuple(row[key] for key in ("bestmove", "score", "depth", "nodes"))


base = [BOARD, "black", "5", "15000", "1", "--profile"]
for enabled in ("0", "1"):
    switches = [term for flag in FLAGS for term in (flag, enabled)]
    opposite = "0" if enabled == "1" else "1"
    assert signature(search(base, enabled)) == signature(search(base + switches, opposite))

rechecked = search(base + [FLAGS[0], "1"])
pruned = search(base + [FLAGS[1], "1"])
assert int(rechecked["root_rechecks"]) > 0 and rechecked["rfp_prunes"] == "0"
assert int(rechecked["root_recheck_nodes"]) > 0
# Ordinary TT probes are counted only in the outer context. Each of those
# visits and every isolated recheck visit must appear in the reported total.
assert int(rechecked["nodes"]) >= int(rechecked["tt_probes"]) + int(rechecked["root_recheck_nodes"])
assert pruned["root_rechecks"] == "0" and int(pruned["rfp_prunes"]) > 0
assert pruned["root_recheck_nodes"] == "0"

# In this position the old and new leaders at depth two are 8070 and 7525.
# Restricting the initial set to these two must still recheck just one move
# at a time. Dropping the caller's bans expanded those rechecks to 745 nodes.
at_two = [BOARD, "black", "2", "15000", "1", "--profile", "--root-verification", "1"]
legal = subprocess.check_output([ENGINE, "legal", BOARD, "black"], text=True).split()
bans = [term for move in legal if move not in ("8070", "7525") for term in ("--ban", move)]
wide_check = search(at_two)
narrow_check = search(at_two + bans)
assert wide_check["root_rechecks"] == narrow_check["root_rechecks"] == "1"
assert wide_check["root_recheck_nodes"] == narrow_check["root_recheck_nodes"]

pawns = "0000c0000/000000000/a00000000/0000e0000/000000000/000000000/000070000/000030000/000000000/000050000"
endgame = [pawns, "red", "10", "15000", "1", "--profile"]
singular = search(endgame + [FLAGS[2], "1"])
assert int(singular["singular_tries"]) > 0 and singular["rfp_prunes"] == "0"
assert search(endgame + [FLAGS[1], "1"])["singular_tries"] == "0"

history = [BOARD, "black", "6", "15000", "1", "--reversible", f"{ORIGIN},red,{MOVES}"]
assert search(history)["bestmove"] == "7525"
assert search(history + [FLAGS[3], "1"])["bestmove"] != "7525"

# Search the same board in a persistent worker with pruning enabled and then
# disabled. A previous mode's TT bounds and ordering must not warm the next.
requests = [base + [FLAGS[1], enabled] for enabled in ("1", "0", "0")]
lines = "".join("\t".join([str(i), "search", *args]) + "\n" for i, args in enumerate(requests))
output = subprocess.check_output([ENGINE, "serve"], input=lines, text=True, timeout=30,
                                 env={**os.environ, "CHESS_CPP_STABLE_ROOT": "0"})
worker = [result(line) for line in output.splitlines() if line.startswith("bestmove ")]
cold = search(base)
assert len(worker) == 3 and signature(worker[1])[:3] == signature(cold)[:3], worker
# Other modes can occupy slots in the same fixed-size table. The switch still
# performs a cold-scale search, whereas a same-mode repeat is much cheaper.
assert int(worker[1]["nodes"]) > int(cold["nodes"]) * 0.75, worker
assert int(worker[2]["nodes"]) < int(worker[1]["nodes"]) / 2, worker

# Pair 1, Black's move at ply 68. The first proven win can have a different
# root move from the previous iteration. Publish it before ending the search.
mate_board = "000bcba00/000000000/0090a0009/00e0e0e0e/000200000/007000707/000070000/000000008/000086000/600005000"
parallel = search([mate_board, "black", "15", "5000", "2", "--forward-pruning", "1",
                   "--singular-extension", "1"])
# Both rook moves force mate in five plies. The previous 8747 takes seven.
# engine_tests.cpp checks the five-ply bound directly without selective search.
assert parallel["bestmove"] in {"8727", "8717"} and int(parallel["score"]) == 998999 - 5, parallel

# Fixed-depth searches ignore MS, including during isolated rechecks.
fixed = [BOARD, "black", "5", "0", "1", "--profile", "--fixed-depth", "--root-verification", "1"]
depth_only = search(fixed)
assert depth_only["depth"] == "5" and depth_only["proven"] == "0" and int(depth_only["root_rechecks"]) > 0
mate = search([mate_board, "black", "64", "0", "2", "--fixed-depth", "--forward-pruning", "1", "--singular-extension", "1"])
assert mate["proven"] == "1" and int(mate["depth"]) < 64
assert mate["bestmove"] in {"8727", "8717"} and int(mate["score"]) == 998999 - 5, mate
requests = [base + ["--fixed-depth"], base, base]
lines = "".join("\t".join([str(i), "search", *args]) + "\n" for i, args in enumerate(requests))
output = subprocess.check_output([ENGINE, "serve"], input=lines, text=True, timeout=30,
                                 env={**os.environ, "CHESS_CPP_STABLE_ROOT": "0"})
worker = [result(line) for line in output.splitlines() if line.startswith("bestmove ")]
assert len(worker) == 3 and int(worker[1]["nodes"]) > int(cold["nodes"]) * 0.75, worker
assert int(worker[2]["nodes"]) < int(worker[1]["nodes"]) / 2, worker
