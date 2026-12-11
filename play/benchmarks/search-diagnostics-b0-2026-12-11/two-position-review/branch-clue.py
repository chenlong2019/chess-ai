"""Replay the two cannon continuations and diagnose the black rook capture at depth eight."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
sys.path.insert(0, str(REPO / "scripts" / "learning"))
from b0_benchmark import FACTORIAL, NETWORK, read_json, search, sha, write_json
from b0_ordering_review import legal
from b0_two_position_reference import depth_search
from nnue_decision_pairs import child_state, new_teacher, position_command, search_lines
from nnue_decisions import history_risk, teacher_line


def replay(engine, start, moves):
    position = start
    events = []
    for move in moves:
        assert move in legal(engine, position)
        fx, fy, tx, ty = map(int, move)
        ranks = position["board"].split("/")
        events.append(dict(move=move, mover=int(ranks[fy][fx], 16), capture=int(ranks[ty][tx], 16)))
        position = child_state(position, move)
    return position, events


def free_teacher(teacher, position, depth):
    with new_teacher(teacher, 1, NETWORK) as stream:
        lines = search_lines(stream, position_command(position) + f"\ngo depth {depth}", NETWORK)
    result = teacher_line(lines, float("inf"))
    assert result["depth"] == depth and not result.get("unusable")
    assert not history_risk(position, result["pv"])
    return result


def select(data, keys):
    return {k: data[k] for k in keys.split()}


def result(data):
    return select(data["result"], "bestMove score completedDepth nodes pv")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=REPO / "modules/xiangqi-engine/build/release/chess-cpp.exe")
    parser.add_argument("--teacher", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=HERE / "branch-clue.json")
    args = parser.parse_args()
    reference = read_json(HERE / "reference.json")
    assert sha(args.engine) == reference["engineSha256"] and sha(args.teacher) == reference["teacherSha256"]
    start = reference["cases"]["cannon"]["position"]
    branches = {}
    for a, b in (("6242", "8525"), ("6947", "1014")):
        pos, events = replay(args.engine, start, (a, b))
        assert pos["turn"] == "red"
        local = search(args.engine, pos, depth=11, mode="lite")
        branches[a] = dict(position=pos, moves=events,
                           classicalStatic=int(subprocess.check_output([args.engine, "eval", pos["board"], "red"])),
                           localIterations=[select(r, "depth bestMove score pv") for r in local["iterations"]])
        with ThreadPoolExecutor(max_workers=3) as pool:
            jobs = {d: pool.submit(free_teacher, args.teacher, pos, d) for d in (9, 11, 15, 19, 23)}
            branches[a]["teacherFree"] = {str(d): j.result() for d, j in jobs.items()}
    black, events = replay(args.engine, branches["6242"]["position"], ("6947",))
    assert black["turn"] == "black"
    local = search(args.engine, black, depth=9, mode="deep")
    assert all(local["config"][k] for k in ("rootHeuristics", "rootVerification", "pvsEnabled", "lmrEnabled"))
    moves = legal(args.engine, black)
    targets = ("1015", "2526")
    roots = [select(r, "depth attempt rank move alpha beta score nodes completed")
             for r in local["workers"][0]["roots"] if r["move"] in targets and r["depth"] in (8, 9)]
    assert all(r["completed"] for r in roots)
    iterations = []
    for r in local["iterations"]:
        row = select(r, "depth publishedDepth completed bestMove score pv")
        row["aspiration"] = select(r["aspiration"], "attempts failHigh failLow")
        row["verification"] = select(r["rootVerification"], "attempts completed skipped nodes")
        iterations.append(row)
    def paired(key):
        m, d = key
        forced = search(args.engine, black, depth=d, mode="lite", bans=[a for a in moves if a != m])
        teacher = depth_search(args.teacher, black, d, m)
        assert not teacher["historyRisk"] and forced["result"]["bestMove"] == m
        return dict(move=m, depth=d, local=result(forced), teacher=teacher)
    with ThreadPoolExecutor(max_workers=3) as pool:
        pairs = list(pool.map(paired, [(m, d) for d in (6, 8, 10, 12) for m in targets]))
    _, captures = replay(args.engine, black, ("1015", "4725", "1525"))
    assert [r["capture"] for r in captures] == [2, 13, 3]
    arms = {}
    for arm in FACTORIAL:
        debug = search(args.engine, black, depth=8, mode="deep", arm=arm)
        last = debug["iterations"][-1]
        candidate_rows = [select(r, "depth attempt rank move alpha beta score nodes completed")
                          for r in debug["workers"][0]["roots"] if r["depth"] == 8 and r["move"] in targets]
        arms[arm] = dict(result=result(debug), attempts=candidate_rows,
                         verification=select(last["rootVerification"], "attempts completed skipped nodes"))
    fixed_nodes = {
        arm: result(search(args.engine, black, depth=32, nodes=650_000, mode="lite", arm=arm))
        for arm in ("both", "no-pvs")
    }
    assert all(r["nodes"] == 650_000 for r in fixed_nodes.values())
    out = dict(engineSha256=reference["engineSha256"], teacherSha256=reference["teacherSha256"],
               parent=start["id"], evaluator="classical / Fairy-Stockfish NNUE", teacherNetwork=NETWORK,
               perspective="red for the two branch positions, black for the reply comparison",
               branches=branches, blackReply=dict(position=black, prefix=events, config=local["config"],
               naturalIterations=iterations, selectedRootAttempts=roots, equalDepthForced=pairs,
               captures=captures, depth8Arms=arms, fixed650k=fixed_nodes))
    write_json(args.out, out)


if __name__ == "__main__":
    main()
