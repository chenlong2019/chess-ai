"""Check diagnostic accounting, including isolated rechecks and an unfinished iteration."""
import json
import os
import subprocess
import sys

exe = sys.argv[1]
board = "80a0cba08/0000b0000/0090d0900/e0e0e0e0e/000000000/0070007d0/700070007/002060600/000000000/013454321"
env = {**os.environ, "CHESS_CPP_STABLE_ROOT": "1"}


def search(threads, *flags):
    command = [exe, "search", board, "black", "5", "0", str(threads), "--fixed-depth",
               "--no-root-graph", "--no-exchange-probe", *flags]
    return subprocess.check_output(command, env=env, text=True, timeout=30)


def report(threads, mode, *flags):
    data = json.loads(search(threads, "--diagnostics", mode, *flags))
    nodes = data["result"]["nodes"]
    counters = data["counters"]
    assert data["schemaVersion"] == 1
    assert counters["mainNodes"] + counters["qNodes"] == nodes
    assert counters["pvNodes"] + counters["nonPvNodes"] == counters["mainNodes"]
    assert sum(w["nodes"] for w in data["workers"]) == nodes
    assert max(w["seldepth"] for w in data["workers"]) == data["result"]["seldepth"]
    assert sum(i["nodesDelta"] for i in data["iterations"]) == nodes
    for field in ("mainNodes", "qNodes", "lmrResearchNodes", "pvsResearchNodes"):
        assert sum(w["counters"][field] for w in data["workers"]) == counters[field]
    if mode == "lite":
        assert all(not w.get("roots") and not w.get("orderingSample") for w in data["workers"])
    return data


tokens = search(1).split()
ordinary = dict(zip(tokens[::2], tokens[1::2]))
lite = report(1, "lite")
deep = report(1, "deep")
assert not lite["config"]["adaptiveVerification"]
opted_in = report(1, "lite", "--adaptive-verification", "1")
assert opted_in["config"]["adaptiveVerification"]
assert all("extended" not in row["rootVerification"] for row in opted_in["iterations"])
for key in ("bestMove", "score", "nodes", "completedDepth", "pv"):
    assert lite["result"][key] == opted_in["result"][key]
invalid = subprocess.run([exe, "search", board, "black", "1", "100", "1", "--adaptive-verification", "2"],
                         env=env, capture_output=True, text=True, timeout=15)
assert invalid.returncode and "--adaptive-verification expects 0 or 1" in invalid.stderr
for name, legacy in (("bestMove", "bestmove"), ("score", "score"),
                     ("nodes", "nodes"), ("completedDepth", "depth")):
    assert str(lite["result"][name]) == ordinary[legacy]
    assert lite["result"][name] == deep["result"][name]
assert lite["result"]["pv"] == deep["result"]["pv"]
assert lite["position"]["classicalPhase"] == deep["position"]["classicalPhase"]
assert lite["position"]["classicalPhase"] == {"opening": 16, "middlegame": 0, "endgame": 0, "scale": 16}
assert lite["research"]["rootVerificationNodes"] > 0
assert 0 < lite["counters"]["ttLowerCutoffs"] <= lite["counters"]["ttCutoffs"]
# The pawn ending still uses TT bounds, but a cached lower bound may not
# shortcut a null-window search with four or fewer attacking pieces.
pawns = "0000c0000/000000000/a00000000/0000e0000/000000000/000000000/000070000/000030000/000000000/000050000"
endgame = [exe, "search", pawns, "red", "8", "0", "1", "--fixed-depth", "--no-root-graph",
           "--no-exchange-probe", "--diagnostics", "lite"]
ending = json.loads(subprocess.check_output(endgame, env=env, text=True, timeout=15))
assert ending["position"]["classicalPhase"] == {"opening": 0, "middlegame": 0, "endgame": 16, "scale": 16}
# CCPD f328586 retains seven pawns and all eight guards after a cannon trade.
transition = "00abc0a00/0000b0000/0000d0000/e0000000e/007000000/000000e07/700010780/000030006/000040000/003054000"
for moves, weight in (([], 1), (["--play", "4642"], 7)):
    args = [exe, "search", transition, "red", "1", "0", "1", "--fixed-depth", "--no-root-graph",
            "--no-exchange-probe", "--diagnostics", "lite", *moves]
    phase = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))["position"]["classicalPhase"]
    assert phase == {"opening": 0, "middlegame": 16 - weight, "endgame": weight, "scale": 16}
sparse = ending["counters"]
assert sparse["ttCutoffs"] > 0 and sparse["ttLowerCutoffs"] == 0
assert 0 < lite["counters"]["stagedFallbacks"] < lite["counters"]["stagedMoves"]
assert lite["counters"]["stagedMoves"] == deep["counters"]["stagedMoves"]
assert deep["workers"][0]["roots"] and deep["workers"][0]["orderingSample"]
partial = report(1, "lite", "--nodes", "1200")
assert partial["result"]["nodes"] == 1200 and not partial["iterations"][-1]["completed"]
for mode in ("lite", "deep"):
    parallel = report(2, mode)
    assert len(parallel["workers"]) == 2
off = report(1, "deep", "--pvs", "0", "--lmr", "0", "--tt", "0", "--nmp", "0")
assert all(off["counters"][k] == 0 for k in ("stagedMoves", "pvsResearchNodes", "lmrResearchNodes", "pvsZeroWindowSearch",
                                            "lmrApplied", "ttProbes", "ttStores", "ttLowerCutoffs", "nmpAttempts"))

# Inspect completed attempts only. The first root supplies both windows. Each
# worker then tightens its own bound until deep searches use the shared queue.
legal = set(subprocess.check_output([exe, "legal", board, "black"], text=True).split())
for flags in ([], ["--tt", "0"]):
    command = [exe, "search", board, "black", "8", "0", "2", "--fixed-depth",
               "--no-root-graph", "--no-exchange-probe", "--diagnostics", "deep", *flags]
    split = json.loads(subprocess.check_output(command, env=env, text=True, timeout=30))
    assert split["result"]["completedDepth"] == 8
    previous = None
    for iteration in split["iterations"]:
        depth = iteration["depth"]
        window = iteration["aspiration"]
        roots = sorted((r["rank"], w["id"], r) for w in split["workers"] for r in w["roots"]
                       if r["depth"] == depth and r["attempt"] == window["attempts"])
        assert {r["move"] for _, _, r in roots} == legal
        assert [rank for rank, _, _ in roots] == list(range(1, len(legal) + 1))
        if previous:
            assert roots[0][2]["move"] == previous
        previous = iteration["bestMove"]
        bounds = [window["finalAlpha"]] * 2
        for rank, worker, root in roots:
            assert root["completed"] and root["beta"] == window["finalBeta"]
            if depth <= 7:
                assert worker == (rank - 1) % 2 and root["alpha"] == bounds[worker]
                bounds[worker] = max(bounds[worker], root["score"])
                if rank == 1:
                    bounds[1] = bounds[0]


# A diagnostic report must take the same proof path as a normal timed search.
# Graph positions have a different unit from alpha-beta visits.
horse = "000000000/0000c0000/00000b000/000000000/000000000/000000000/000000000/000000020/000000000/000500000"
graph_command = [exe, "search", horse, "red", "6", "5000", "1"]
graph_env = {**env, "CHESS_CPP_SKIP_ROOT_GRAPH": "0"}
ordinary_graph = subprocess.check_output(graph_command, env=graph_env, text=True, timeout=30).split()
graph = json.loads(subprocess.check_output(graph_command + ["--diagnostics", "lite"], env=graph_env, text=True, timeout=30))
assert graph["result"]["rootGraphSolved"] and graph["result"]["bestMove"] == ordinary_graph[1]
assert graph["nodes"]["graphPositions"] == graph["result"]["nodes"] > 0
assert graph["nodes"]["mainSearch"] == graph["nodes"]["qsearch"] == 0 and not graph["workers"]

# These are actual CLI values, including a quote, a backslash and a newline.
label = 'test-"pvs"\\ablation\nrun'
tagged = report(1, "lite", "--experiment-id", label, "--run-id", "run-1", "--position-id", "position-1")
assert (tagged["experimentId"], tagged["runId"], tagged["position"]["id"]) == (label, "run-1", "position-1")
assert tagged["counters"]["orderingUs"] is None and tagged["ordering"]["killerCutoffRate"] is None
assert deep["counters"]["orderingUs"] is not None

# --nodes alone imposes a fixed visit budget even with a short wall-clock limit.
node_command = [exe, "search", "start", "red", "20", "1", "1", "--nodes", "4096", "--diagnostics", "lite"]
budget = json.loads(subprocess.check_output(node_command, env=env, text=True, timeout=30))
assert budget["position"]["classicalPhase"] == {"opening": 16, "middlegame": 0, "endgame": 0, "scale": 16}
assert budget["config"]["limitMode"] == "nodes" and budget["result"]["nodes"] == 4096
assert budget["config"]["milliseconds"] == 1 and not budget["iterations"][-1]["completed"]

# In this Wuyang Cup position the isolated root recheck reaches one ply deeper
# than the ordinary search at depth six. Preserve the eight reversible plies.
recheck_board = "000bc0a00/0000b0d00/0000a0000/e00720000/00002000e/001000e00/7890700d0/006500000/000040000/000004300"
recheck_history = (
    "000bc0a00/0000b0d00/0000a0000/e00720000/00000000e/001000e00/700270000/000090000/000040000/0865043d0,"
    "red,39381916364447262927797838377876"
)
recheck_command = [exe, "search", recheck_board, "red", "6", "0", "1", "--fixed-depth",
                   "--no-root-graph", "--no-exchange-probe", "--reversible", recheck_history, "--diagnostics", "lite"]
rechecked = json.loads(subprocess.check_output(recheck_command, env=env, text=True, timeout=30))
without_recheck = json.loads(subprocess.check_output(recheck_command + ["--root-verification", "0"],
                                                    env=env, text=True, timeout=30))
assert rechecked["research"]["rootVerificationNodes"] > 0
assert rechecked["result"]["seldepth"] == rechecked["workers"][0]["seldepth"]
assert rechecked["result"]["seldepth"] > without_recheck["result"]["seldepth"]


# Interrupt the second recheck exactly one visit before completion. The target
# depth is no exception to the rule that only complete pairs can pick a winner.
second = lite["iterations"][1]
pair = second["rootVerification"]
assert pair["status"] == "completed" and pair["budgetUs"] is None
assert pair["previousDepth"] == pair["challengerDepth"] == second["depth"]
assert second["score"] == max(pair["previousScore"], pair["challengerScore"])
assert second["bestMove"] == pair["previous" if pair["previousScore"] >= pair["challengerScore"] else "challenger"]
limit = second["nodes"] - 1
command = [exe, "search", board, "black", "2", "0", "1", "--nodes", str(limit),
           "--no-root-graph", "--no-exchange-probe", "--diagnostics", "lite"]
interrupted = json.loads(subprocess.check_output(command, env=env, text=True, timeout=15))
same_limit = json.loads(subprocess.check_output(command + ["--adaptive-verification", "1"],
                                              env=env, text=True, timeout=15))
for key in ("bestMove", "score", "nodes", "completedDepth", "pv"):
    assert interrupted["result"][key] == same_limit["result"][key]
last = interrupted["iterations"][-1]
check = last["rootVerification"]
assert check["status"] == "partial" and check["previousDepth"] == 2 and check["challengerDepth"] < 2
assert interrupted["result"]["nodes"] == limit and check["nodes"] == second["rootVerification"]["nodes"] - 1
assert last["publishedDepth"] == 1 and last["bestMove"] == check["previous"] and not check["timedOut"]

def check_held(previous, current):
    pair = current["rootVerification"]
    assert pair["previous"] == previous["bestMove"] != pair["challenger"]
    assert all(current[k] == previous[k] for k in ("bestMove", "score", "pv", "publishedDepth"))
    assert not current["bestMoveChanged"] and not current["pvChanged"]


check_held(interrupted["iterations"][-2], last)
# Even at the target depth, a time skip cannot publish the challenger. The
# entire request is at the minimum remaining time required for a recheck.
for threads in (1, 2):
    command = [exe, "search", board, "black", "2", "100", str(threads), "--diagnostics", "lite",
               "--no-root-graph", "--no-exchange-probe"]
    short = json.loads(subprocess.check_output(command, env=env, text=True, timeout=15))
    first, last = short["iterations"]
    pair = last["rootVerification"]
    assert last["completed"] and pair["status"] == "skippedTime" and pair["attempts"] == pair["nodes"] == 0
    assert "previousDepth" not in pair and "challengerScore" not in pair and "deferred" not in pair
    check_held(first, last)
    assert short["result"]["completedDepth"] == first["depth"] == 1


# A completed shallow iteration remains usable without paying for a recheck.
for threads in (1, 2):
    command = [exe, "search", board, "black", "32", "300", str(threads), "--diagnostics", "lite",
               "--no-root-graph", "--no-exchange-probe"]
    timed = json.loads(subprocess.check_output(command, env=env, text=True, timeout=15))
    used = 0
    for index, iteration in enumerate(timed["iterations"]):
        check = iteration["rootVerification"]
        if check["status"] in ("skippedTime", "skippedBudget", "partial", "aborted", "timeout") or check.get("deferred"):
            assert index > 0
            check_held(timed["iterations"][index-1], iteration)
        if iteration["completed"] and iteration["depth"] < 7:
            assert not check["attempts"] and iteration["publishedDepth"] == iteration["depth"]
        if check["attempts"]:
            assert 0 < check["budgetUs"] <= 45000 - used
            used += check["elapsedUs"]
            if not check["completed"]:
                assert iteration["publishedDepth"] < iteration["depth"]
                assert "deferred" not in check and "challengerScore" not in check
            elif check["deferred"]:
                if 2 * check["elapsedUs"] >= check["budgetUs"] and not check.get("checkingIncumbent"):
                    assert min(check["mainLead"], check["challengerScore"] - check["previousScore"]) < 13
                margin = 50 if check.get("confirmCheckingLine") else 25
                assert threads > 1 and check["mainLead"] < margin
                assert 0 < check["challengerScore"] - check["previousScore"] < margin
                assert iteration["publishedDepth"] < iteration["depth"]
            else:
                assert iteration["publishedDepth"] == iteration["depth"]


# A non-capture at ply 59 proves an immediate draw. It is a completed
# candidate even when the alternative is a capture requiring deeper search.
boundary = "80abcba80/000000000/00900090d/e0e0e000e/000000e00/007001000/7d0070707/062060200/000000000/103454300"
command = [exe, "search", boundary, "black", "5", "0", "1", "--fixed-depth", "--quiet-plies", "59",
           "--no-root-graph", "--no-exchange-probe", "--diagnostics", "lite"]
result = json.loads(subprocess.check_output(command, env=env, text=True, timeout=15))
checks = [i["rootVerification"] for i in result["iterations"] if i["rootVerification"]["attempts"]]
assert checks and all(c["completed"] for c in checks), checks
assert any(c["previousDepth"] == 1 and c["previousScore"] == 0 and c["challengerDepth"] > 1 for c in checks)
assert result["result"]["completedDepth"] == 5 and not result["result"]["proven"]


# CCPD cf527bb. The main search refutes 0402 with 6254. In the cold
# verification this reply was fifth and a one-ply reduction missed it.
refutation = "00ab00000/0000bc000/0000a0200/000000006/d9e00000e/000090600/007000007/000030000/000040000/003450000"
line = (
    "00ab0c000/0090b0000/0020a0000/00006000e/d0e000000/000000000/007000907/000030600/000040000/003450000,"
    "red,43038384038366452243213367633314436250516365"
)
for threads in (1, 2):
    command = [exe, "search", refutation, "black", "4", "0", str(threads), "--fixed-depth",
               "--no-root-graph", "--no-exchange-probe", "--reversible", line, "--diagnostics", "deep"]
    data = json.loads(subprocess.check_output(command, env=env, text=True, timeout=15))
    pair = data["iterations"][-1]["rootVerification"]
    assert pair["status"] == "completed" and pair["previous"] == "0402", pair
    assert pair["mainLead"] >= 25 and not pair["deferred"]
    assert pair["protectedReply"] == "6254" and pair["previousScore"] < pair["challengerScore"], pair
    assert data["result"]["bestMove"] == pair["challenger"] == "1426"
    cold = json.loads(subprocess.check_output(command + ["--tt", "0"], env=env, text=True, timeout=15))
    assert cold["result"]["bestMove"] == "1426" and cold["counters"]["ttProbes"] == 0
    assert cold["iterations"][-1]["rootVerification"].get("protectedReply")
    if threads == 1:
        # Even a protected refutation cannot replace the last complete pair
        # when the second forced root runs out of nodes.
        limit = data["result"]["nodes"] - 1
        stopped = json.loads(subprocess.check_output(command + ["--nodes", str(limit)], env=env, text=True, timeout=15))
        assert stopped["result"]["nodes"] == limit and stopped["result"]["bestMove"] == "0402"
        assert stopped["iterations"][-1]["rootVerification"]["status"] == "partial"


# CCPD 6bb9035 and c8c5f52. Preserve the reversible suffix, including the
# original side to move. Both are comparisons between teacher-scored options.
tactical_cases = [
    ("00ab0c000/0060b0600/080d00000/e000e0000/000100a0e/021000e00/700070007/000020d00/000050000/003008000",
     "00ab0c000/0000b0600/086da0000/e000e0e00/00000000e/021000000/700070207/0000d0000/000100000/003058000,"
     "red,49484767383463642221646566474264", {"6162", "6165", "2565"}, ["forcedEscapeExtensions", "cannonReplyProtections", "rookFollowupProtections"]),
    # CCPD 3a59529. Giving every threatened cannon a full-depth reply
    # changed 1913 to 4645 at depth six with two workers.
    ("080bcba80/000000000/0d90a0900/e0e0e000e/000000e00/007000000/7000707d7/602600200/000000000/013454310",
     "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321,"
     "red,26252042192763641707102209190010773770627967807089797276", {"1913"}, ["cannonReplyProtections"]),
    ("00a0cb000/0000b0000/0000a0000/e2000070e/000060d00/000800000/710000007/000000000/000045000/000400000",
     "00a0cb000/0000b0000/0000a0000/e2000070e/000060000/000800000/700000007/000000d00/010045000/000400000,"
     "black,676618166664", {"1656"}, ["rookGuardExtensions"]),
]
for board, history, preferred, counters in tactical_cases:
    for threads in (1, 2):
        for depth in (4, 5, 6):
            args = [exe, "search", board, "red", str(depth), "0", str(threads), "--fixed-depth",
                    "--no-root-graph", "--no-exchange-probe", "--reversible", history, "--diagnostics", "lite"]
            data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))
            result = data["result"]
            assert result["completedDepth"] == depth and result["bestMove"] in preferred, result
            for key in counters:
                assert data["counters"][key] == sum(w["counters"][key] for w in data["workers"]) > 0
            if depth == 5 and threads == 1 and "rookFollowupProtections" in counters:
                disabled = json.loads(subprocess.check_output(args + ["--lmr", "0"], env=env, text=True, timeout=15))
                assert disabled["counters"]["cannonReplyProtections"] == disabled["counters"]["rookFollowupProtections"] == 0


# CCPD fc52485. A racing sibling used to turn 3152 into an upper bound
# and send 3948 to verification instead. Check both the aspiration retry
# and the exact score on the completed window, across cold processes.
position = "0800cba00/907200000/000ba0080/e000e000e/000000e00/000000000/700070007/000001900/000000000/001450300"
args = [exe, "search", position, "red", "7", "0", "2", "--fixed-depth", "--no-root-graph", "--no-exchange-probe"]
signatures = set()
for mode in ("deep", "lite", "deep", "lite"):
    data = json.loads(subprocess.check_output(args + ["--diagnostics", mode], env=env, text=True, timeout=15))
    last = data["iterations"][-1]
    pair = last["rootVerification"]
    assert last["publishedDepth"] == 7 and last["bestMove"] == "3152"
    assert pair["status"] == "completed" and pair["challenger"] == "3152" and pair["previous"] == "5767"
    assert pair["challengerScore"] > pair["previousScore"]
    signatures.add(tuple((i["bestMove"], i["score"], i["nodes"], i["aspiration"]["attempts"]) for i in data["iterations"]))
    if mode == "deep":
        attempt = last["aspiration"]["attempts"]
        roots = [r for worker in data["workers"] for r in worker["roots"] if r["depth"] == 7]
        assert attempt > 1 and any(r["score"] >= r["beta"] for r in roots if r["attempt"] < attempt)
        horse, = [r for r in roots if r["move"] == "3152" and r["attempt"] == attempt]
        assert horse["completed"] and horse["alpha"] < horse["score"] < horse["beta"]
assert len(signatures) == 1

# CCPD 5071255. Keep the reversible moves that preceded the horse advance.
position = "890bcba08/000000000/00d0a090d/e000e0e0e/000002000/00e000700/700070007/060000602/000000000/103454301"
suffix = "89abcba08/000000000/00d00090d/e000e0e0e/000000000/00e200700/700070007/060000062/000000000/103454301,red,355420427767"
args = [exe, "search", position, "black", "7", "0", "2", "--fixed-depth", "--no-root-graph",
        "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))
assert data["result"]["completedDepth"] == 7 and data["result"]["bestMove"] == "1031"

# CCPD 900f44d. A mid-iteration merge can hide 4132 from the final
# comparison. Check the two independent margins used in timed play.
position = "0800cba00/0000bd000/0000a0009/e002e0e0e/000107000/000008000/700070007/006030000/000040000/001054300"
suffix = ("0800cba00/0000b0000/0000ad009/e000e0e0e/020100700/000008000/700070007/060030000/000040000/001054300,"
          "black,103014335251645430101727")
args = [exe, "search", position, "black", "7", "0", "2", "--fixed-depth", "--no-root-graph",
        "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=20))
pair = data["iterations"][-1]["rootVerification"]
assert pair["status"] == "completed" and pair["challenger"] == data["result"]["bestMove"] == "4132"
assert 7 <= pair["mainLead"] < 25 and 19 <= pair["challengerScore"] - pair["previousScore"] < 25

# CCPD a6b098f. Fairy-Stockfish finds a forced loss after 4313. The
# supported rook offer 4347 wins both comparisons on the ninth ply.
position = "000c0ba00/0000b0000/0000a0000/000010000/000000000/000000300/000000000/000008000/00000e000/000050060"
args = [exe, "search", position, "red", "9", "0", "2", "--fixed-depth", "--no-root-graph", "--no-exchange-probe"]
signatures = set()
for mode in ("lite", "deep"):
    data = json.loads(subprocess.check_output(args + ["--diagnostics", mode], env=env, text=True, timeout=30))
    assert data["position"]["classicalPhase"]["endgame"] == 14
    assert data["result"]["bestMove"] == "4347" and data["result"]["completedDepth"] == 9
    pair = data["iterations"][-1]["rootVerification"]
    assert pair["status"] == "completed" and pair["previous"] == "4313" and pair["challenger"] == "4347"
    assert pair["challengerScore"] > pair["previousScore"] and not pair["parallel"]
    signatures.add(tuple((i["bestMove"], i["score"], i["nodes"]) for i in data["iterations"]))
    if mode == "deep":
        for worker in data["workers"]:
            assert all((r["rank"] - 1) % 2 == worker["id"] for r in worker["roots"])
assert len(signatures) == 1

# Timed rechecks reuse the idle worker. A slow host may run out of time
# before the comparison finishes, but must never publish a partial result.
args = [exe, "search", position, "red", "32", "1200", "2", "--no-root-graph", "--no-exchange-probe", "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=20))
assert data["result"]["nodes"] == sum(w["nodes"] for w in data["workers"])
for index, iteration in enumerate(data["iterations"]):
    check = iteration["rootVerification"]
    if not check["attempts"] or iteration["depth"] > 9:
        continue
    assert check["parallel"] and 0 < check["budgetUs"] <= 149000
    if check["status"] != "completed":
        check_held(data["iterations"][index - 1], iteration)
    elif iteration["depth"] == 9 and check["previous"] == "4313" and check["challenger"] == "4347":
        assert check["rookExchange"] and not check["forcing"] and not check["deferred"]
        assert iteration["bestMove"] == "4347" and iteration["publishedDepth"] == 9

# 11cbff1. Keep the first complete checking line even if the quiet rook
# threat qualifies for the higher time allowance. A slow host can time out.
position = "000bc0000/000000000/000b60000/000000000/000001700/000000000/000000000/000090000/000000080/000050000"
suffix = position[:-9] + "000005000,red,5949"
args = [exe, "search", position, "black", "32", "1000", "2", "--no-root-graph", "--no-exchange-probe",
        "--reversible", suffix, "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=20))
for index, iteration in enumerate(data["iterations"]):
    pair = iteration["rootVerification"]
    if iteration["depth"] == 8 and pair["status"] == "completed" and pair["previous"] == "4728":
        assert pair["challenger"] == "7872" and pair["checkingIncumbent"] and pair["forcing"]
        assert pair["confirmCheckingLine"] and pair["deferred"]
        check_held(data["iterations"][index - 1], iteration)

# ddf857d. The complete rook comparison must not depend on how fast the
# two threads finish. An interrupted comparison still retains the old move.
position = "0000cba00/0000b0700/0000a0000/e0000000e/000800000/700000000/000000001/3000e0000/000940000/000054000"
args = [exe, "search", position, "red", "32", "1000", "2", "--no-root-graph", "--no-exchange-probe",
        "--reversible", "0000cba00/0000b0700/0000a0000/e0000000e/000800000/700000000/000000001/3000e0000/000940000/000054000,red,-", "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=20))
for index, iteration in enumerate(data["iterations"]):
    pair = iteration["rootVerification"]
    if iteration["depth"] != 8 or pair.get("challenger") != "8687":
        continue
    if pair["status"] != "completed":
        check_held(data["iterations"][index - 1], iteration)
    else:
        assert pair["pairedEndgame"] and pair["parallel"] and not pair["deferred"]
        assert pair["mainLead"] >= 13 and pair["challengerScore"] - pair["previousScore"] >= 19
        assert iteration["bestMove"] == "8687" and iteration["publishedDepth"] == 8

# 495efe5. Without a full middlegame tempo penalty the horse can continue
# its defence. The displaced capture still gets an independent comparison,
# but its upper bound cannot displace a stronger verified continuation.
position = "00a000000/00020c000/000070000/00000000e/e00000000/000000000/709000007/000030000/000050060/0034040d0"
suffix = "00a000000/00020c000/000070000/00000000e/e00000000/000090000/700000007/000030000/000500060/0034040d0,black,45263848"
args = [exe, "search", position, "black", "9", "0", "2", "--fixed-depth", "--no-root-graph", "--no-exchange-probe",
        "--reversible", suffix, "--diagnostics", "deep"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=20))
pair = data["iterations"][-1]["rootVerification"]
assert pair["previous"] == "2634" and pair["challenger"] == "7939" and pair["status"] == "completed"
assert pair["mainLead"] == 0 and pair["captureUpperGap"] == 1 and pair["challengerScore"] < pair["previousScore"]
assert data["result"]["bestMove"] == "2634" and data["result"]["score"] == pair["previousScore"]
capture = next(r for worker in data["workers"] for r in worker["roots"] if r["depth"] == 9 and r["move"] == "7939")
assert capture["completed"] and capture["score"] <= capture["alpha"]

# 3ecb6d7. A cannon that has crossed the river needs no home-side protection.
position = "000bc0a80/0080b0000/a000d0009/e16000e0e/00e000000/000d60000/707070007/200030000/000040000/003450001"
suffix = ("000bc0a80/0080b0000/a000d0009/e16060e0e/00e000000/000000d00/707070007/200000000/000040000/003450301,"
          "red,694765354345")
for threads in (1, 2):
    args = [exe, "search", position, "black", "7", "0", str(threads), "--fixed-depth", "--quiet-plies", "3",
            "--no-root-graph", "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "lite"]
    data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))
    assert data["result"]["completedDepth"] == 7 and data["counters"]["cannonReplyProtections"] == 0


# CCPD 7cb9e42. Entering the endgame too early displaced Fairy-Stockfish's
# mating cannon move with 1232 after a complete depth-nine recheck. Keep this
# exact-move assertion single-threaded. With two workers the depth-nine
# result also depends on scheduling, tracked in the paired benchmark.
position = "0000cb000/0000b0000/0d00ad000/e0e06000e/000000000/007000100/000070007/000000000/000540000/800004300"
suffix = "0000cb000/0000b0000/0d00ad000/e0e06000e/000000000/007000100/000070007/800000000/000040000/000504300,black,07093938"
args = [exe, "search", position, "black", "9", "0", "1", "--fixed-depth", "--no-root-graph",
        "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))
assert data["position"]["classicalPhase"] == {"opening": 0, "middlegame": 16, "endgame": 0, "scale": 16}
assert data["result"]["completedDepth"] == 9 and data["result"]["bestMove"] == "5258", data["result"]

# CCPD 3da9e94. A reduced crossed-pawn reply in the cold PV used to
# reverse the main search and keep 3041. Interrupt the second candidate
# one visit early to check that the new move still needs both results.
position = "00ab0b000/006000000/00d00cd00/e00000100/000000000/007070700/700000087/000030000/000000000/000454300"
suffix = ("00ab0b000/006000000/00d00cd00/e00000100/000000000/007000780/700070007/000030000/000000000/000454300,"
          "black,75764645")
args = [exe, "search", position, "black", "9", "0", "1", "--fixed-depth", "--no-root-graph",
        "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=45))
pair = data["iterations"][-1]["rootVerification"]
assert pair["status"] == "completed" and not pair["parallel"] and pair["previous"] == "3041"
assert pair["previousScore"] < pair["challengerScore"] and pair["challenger"] == data["result"]["bestMove"] == "7671"
assert data["counters"]["pawnReplyProtections"] == data["workers"][0]["counters"]["pawnReplyProtections"] > 0
limit = data["result"]["nodes"] - 1
stopped = json.loads(subprocess.check_output(args + ["--nodes", str(limit)], env=env, text=True, timeout=45))
assert stopped["result"]["nodes"] == limit and stopped["iterations"][-1]["rootVerification"]["status"] == "partial"
check_held(*stopped["iterations"][-2:])

# CCPD 3eca561. A depth-eight capture normally triggers a timed pair.
# Count the two independent eight-iteration trees on their actual workers.
position = "00abcba00/00d000000/802000900/e0e0e000e/007000000/000000100/700070d17/080060203/000040000/003450000"
args = [exe, "search", position, "black", "8", "3000", "2", "--no-root-graph",
        "--no-exchange-probe", "--diagnostics", "deep"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))
assert sum(w["rootCalls"] for w in data["workers"]) == data["nodes"]["rootCalls"]
assert sum(w["nodes"] for w in data["workers"]) == data["result"]["nodes"]
assert sum(i["nodesDelta"] for i in data["iterations"]) == data["result"]["nodes"]
for worker in data["workers"]:
    assert worker["nodes"] == worker["counters"]["mainNodes"] + worker["counters"]["qNodes"]
checks = [i["rootVerification"] for i in data["iterations"] if i["rootVerification"]["attempts"]]
# Scheduling occasionally changes the main leader, so only check the
# 450 ms tier when this is the first comparison of the move.
if checks and checks[0]["challenger"] == "0222" and checks[0]["challengerDepth"] == 8:
    pair = checks[0]
    assert pair["forcing"] and pair["parallel"] and 0 < pair["budgetUs"] <= 449000
    if pair["completed"]:
        for worker in data["workers"]:
            assert worker["rootCalls"] >= len(worker["roots"]) + 8

# CCPD ea19378 and 93790df. A remaining enemy rook makes it dangerous to
# discount king exposure. Allow scheduling differences between safe replies.
rook_cases = [
    ("000bcba00/000000000/0000a0000/10027008e/000000e00/00e000000/00000070d/000030000/000000000/000454300",
     "0000cba00/0000b0000/0000a0000/10007008e/000000e00/00e200000/00000070d/000030000/000000000/000454300,red,355441305433",
     "4", "7376"),
    ("6000cba00/000900000/000ba0000/021000000/00000000e/0800e0000/700000007/000000000/000000000/000454000",
     "6000cba00/002900000/000ba0000/000100000/00000000e/0080e0000/700000007/000000000/000000000/000454000,red,211325153323",
     "8", "3152"),
]
for position, suffix, depth, losing in rook_cases:
    args = [exe, "search", position, "black", depth, "0", "2", "--fixed-depth", "--no-root-graph",
            "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "lite"]
    result = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))["result"]
    assert result["completedDepth"] == int(depth) and result["bestMove"] != losing, result

# Reversing file order used to demote the quiet rook follow-up in this line.
board, history, preferred, _ = tactical_cases[0]
origin, side, moves = history.split(",")


def mirror_board(board):
    return "/".join(rank[::-1] for rank in board.split("/"))


def mirror_moves(codes):
    return "".join(str(8 - int(c)) if i % 2 == 0 else c for i, c in enumerate(codes))


args = [exe, "search", mirror_board(board), "red", "5", "0", "2", "--fixed-depth", "--no-root-graph",
        "--no-exchange-probe", "--reversible", f"{mirror_board(origin)},{side},{mirror_moves(moves)}", "--diagnostics", "lite"]
data = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))
assert mirror_moves(data["result"]["bestMove"]) in preferred and data["counters"]["rookFollowupProtections"] > 0


# The published score and PV must come from the same completed search.
# At this depth the shared TT has a shorter prefix than the isolated winner.
position = "890bcba80/000000000/0000a0900/e0e0e0e0e/000000000/00d000700/7000700d7/260060200/000000000/103454310"
args = [exe, "search", position, "red", "7", "0", "2", "--fixed-depth", "--no-root-graph",
        "--no-exchange-probe", "--diagnostics", "lite"]
compared = json.loads(subprocess.check_output(args, env=env, text=True, timeout=15))
last = compared["iterations"][-1]
assert last["rootVerification"]["status"] == "completed" and not last["rootVerification"]["deferred"]
legal = subprocess.check_output([exe, "legal", position, "red"], text=True, timeout=5).split()
bans = [word for move in legal if move != last["bestMove"] for word in ("--ban", move)]
forced = json.loads(subprocess.check_output(args + bans, env=env, text=True, timeout=15))["result"]
assert len(forced["pv"]) >= 3
for key in ("pv", "bestMove", "score"):
    assert compared["result"][key] == last[key] == forced[key]
