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
for name, legacy in (("bestMove", "bestmove"), ("score", "score"),
                     ("nodes", "nodes"), ("completedDepth", "depth")):
    assert str(lite["result"][name]) == ordinary[legacy]
    assert lite["result"][name] == deep["result"][name]
assert lite["result"]["pv"] == deep["result"]["pv"]
assert lite["research"]["rootVerificationNodes"] > 0
assert deep["workers"][0]["roots"] and deep["workers"][0]["orderingSample"]
partial = report(1, "lite", "--nodes", "1200")
assert partial["result"]["nodes"] == 1200 and not partial["iterations"][-1]["completed"]
for mode in ("lite", "deep"):
    parallel = report(2, mode)
    assert len(parallel["workers"]) == 2
off = report(1, "deep", "--pvs", "0", "--lmr", "0", "--tt", "0", "--nmp", "0")
assert all(off["counters"][k] == 0 for k in ("pvsResearchNodes", "lmrResearchNodes", "pvsZeroWindowSearch",
                                            "lmrApplied", "ttProbes", "ttStores", "nmpAttempts"))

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
