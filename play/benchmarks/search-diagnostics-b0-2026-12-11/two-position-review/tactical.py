"""Reproduce the parent sample and the fresh-root comparisons for the late rook move."""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
sys.path.insert(0, str(REPO / "scripts/learning"))
from b0_benchmark import FACTORIAL, SUITE, read_json, search, sha, write_json
from b0_ordering_review import legal
from nnue_teacher_v2 import play
from cannon import compile_probe, iterations

MOVES = ("6066", "8162")


def compact(result):
    return {k: result[k] for k in ("bestMove", "score", "completedDepth", "nodes", "proven")}


def parent_sample(engine, parent, child, prefix, arm):
    report = search(engine, parent, depth=7, arm=arm, mode="deep",
                    experiment="two-position-review", label="tactical-parent-" + arm)
    worker, = report["workers"]
    sample = worker["orderingSample"]
    assert (sample["board"], sample["sideToMove"]) == (child["board"], child["turn"])
    assert sample["depth"] == 3 and sample["ply"] == 1
    attempts = [a for a in worker["roots"] if a["depth"] == 4 and a["move"] == prefix]
    assert len(attempts) == 1
    moves = sample["moves"]
    focus = next(m for m in moves if m["move"] == MOVES[0])
    return dict(arm=arm, root=compact(report["result"]), samplePly=sample["ply"],
                sampleRemainingDepth=sample["depth"],
                parentAttempt={k:v for k,v in attempts[0].items() if k != "elapsedUs"},
                legalCount=len(moves), priorityFrequency=dict(Counter(m["priority"] for m in moves)),
                firstThree=moves[:3], target=focus,
                fullOrder=[m["move"] for m in moves])


def trace_edits(board):
    # The first ply-one Deep sample is already selected before searching its moves.
    # Limit edits to its exact board/side/depth. Each command starts a fresh process.
    first = "const auto first=scoreMoves(moves,entry.best,ply);"
    fill = "for(std::size_t i=0;i<moves.size();++i)\n                ordering.moves.push_back"
    search_first = "if(quiet || !index) score=-visit(next,-beta,-alpha,ply+1,quietPly+quiet,givesCheck);"
    reduce = "reduce=useLmr && reducible?lateQuietReduction(m,entry.best,ply,depth,index,beta-original>1):0;"
    probe = "score=-visit(next-reduce,-initialBeta,-alpha,ply+1,0,givesCheck);"
    restore = "score=-visit(next,-initialBeta,-alpha,ply+1,0,givesCheck);"
    reopen = "score=-visit(next,-beta,-alpha,ply+1,0,givesCheck);"
    guard = f'ordering.board=="{board}" && ordering.turn==1 && depth==3 && ply==1'
    return (
        (first, first.replace("const auto", "auto") + """
        static bool consumed=false;
        const char* action=std::getenv("B0_TACTICAL_CASE");
        """),
        (fill, f'''
            if(!consumed && action && std::string(action)=="first" && {guard}) {{
                for(std::size_t k=0;k<moves.size();++k) if(moves[k].code()=="6066") {{
                    scoresAtPly[ply][k]=2100000;
                    first=k;
                }}
            }}
            ''' + fill),
        (search_first, f'''
            const bool trace=selectedOrdering && !consumed && {guard} && m.code()=="6066";
            if(trace) consumed=true;
            auto stage=[&](const char* name,int childDepth,int a,int b,std::uint64_t start) {{
                std::cerr<<name<<' '<<index+1<<' '<<childDepth<<' '<<a<<' '<<b
                         <<' '<<score<<' '<<nodes-start<<'\\n';
            }};
            if(quiet || !index) {{
                score=-visit(next,-beta,-alpha,ply+1,quietPly+quiet,givesCheck);
                if(trace) stage("first",next,alpha,beta,moveStart);
            }}'''),
        (reduce, reduce + '''
                if(trace && action && std::string(action)=="skip-lmr") reduce=0;
                '''),
        (probe, probe + '\n                if(trace) stage("probe",next-reduce,alpha,initialBeta,moveStart);'),
        (restore, restore + '\n                    if(trace) stage("restore",next,alpha,initialBeta,before);'),
        (reopen, reopen + '\n                    if(trace) stage("reopen",next,alpha,beta,before);'),
    )


def run_trace(exe, parent, action):
    history = parent["reversible"]
    suffix = ",".join((history["origin"], history["first"], "".join(history["moves"]) or "-"))
    args = [exe, "search", parent["board"], parent["turn"], "7", "0", "1", "--fixed-depth",
            "--no-root-graph", "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "deep"]
    env = {**os.environ, "B0_TACTICAL_CASE":action, "CHESS_CPP_STABLE_ROOT":"1", "CHESS_CPP_SKIP_ROOT_GRAPH":"0"}
    run = subprocess.run(args, env=env, text=True, capture_output=True, check=True, timeout=60)
    stages = []
    for line in run.stderr.splitlines():
        stage, rank, depth, alpha, beta, score, nodes = line.split()
        assert stage in ("first", "probe", "restore", "reopen")
        stages.append(dict(stage=stage, rank=int(rank), childDepth=int(depth), alpha=int(alpha),
                           beta=int(beta), score=int(score), nodes=int(nodes)))
    report = json.loads(run.stdout)
    sample = report["workers"][0]["orderingSample"]
    target = next(m for m in sample["moves"] if m["move"]==MOVES[0])
    assert stages and sum(r["nodes"] for r in stages)==target["nodes"]
    assert stages[-1]["score"]==target["score"] and target["completed"]
    return report, dict(stages=stages, target=target, root=compact(report["result"]),
                        iterations=iterations(report))


def controlled(engine, parent, child):
    source = REPO / "modules/xiangqi-engine/src/search.cpp"
    frozen = search(engine, parent, depth=7, mode="deep")
    outcomes = {}
    with tempfile.TemporaryDirectory(prefix="xiangqi-tactical-review-") as folder:
        probe = compile_probe(Path(folder),engine.parent,source,trace_edits(child["board"]))
        for action in ("control", "skip-lmr", "first"):
            report, outcome = run_trace(probe, parent, action)
            worker, = report["workers"]
            assert worker["orderingSample"]["board"] == child["board"]
            raw = [r for r in worker["roots"] if r["depth"]==4 and r["move"]=="7555"]
            record, = raw
            outcome["parentMoveAtDepth4"] = {k:v for k,v in record.items() if k!="elapsedUs"}
            if action == "control":
                assert outcome["root"] == compact(frozen["result"])
                assert outcome["iterations"] == iterations(frozen)
                assert worker["orderingSample"] == frozen["workers"][0]["orderingSample"]
                assert [{k:v for k,v in r.items() if k!="elapsedUs"} for r in worker["roots"]] == [
                    {k:v for k,v in r.items() if k!="elapsedUs"} for r in frozen["workers"][0]["roots"]]
            else:
                assert outcome["iterations"][:3] == outcomes["control"]["iterations"][:3]
            if action=="skip-lmr":
                assert outcome["target"]["searchOrderingRank"]==14 and outcome["target"]["reduction"]==0
            elif action=="first":
                assert outcome["target"]["searchOrderingRank"]==1 and outcome["target"]["reduction"]==0
            outcomes[action] = outcome
    return dict(sourceSha256=sha(source), verifiedControl=True, verifiedPriorDepths=3,
                stageScorePerspective="black", outcomes=outcomes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True)
    args = parser.parse_args()
    engine = args.engine.resolve()
    manifest = read_json(HERE.parent / "manifest.json")
    if sha(engine) != manifest["binarySha256"] or sha(SUITE) != manifest["suiteSha256"]:
        parser.error("engine or suite differs from the frozen B0 inputs")
    case = next(r for r in read_json(HERE.parent / "ordering-review.json")["roots"]
                if r["category"] == "tactical")
    parent = next(r for r in read_json(SUITE)["positions"] if r["id"] == case["rootId"])
    prefix = case["rootMove"]
    board, turn, captured = play(parent["board"], parent["turn"], *map(int, prefix))
    assert prefix in legal(engine, parent)
    assert captured and (board, turn) == (case["board"], case["turn"])
    child = dict(id=parent["id"] + "/" + prefix, board=board, turn=turn,
                 reversible=dict(origin=board, first=turn, moves=[]))
    assert child["reversible"] == case["reversible"]
    replies = legal(engine, child)
    assert all(m in replies for m in MOVES)
    observations = []
    for arm in FACTORIAL:
        observations.append(parent_sample(engine, parent, child, prefix, arm))
    depths, budgets, forced = [], [], []
    for arm in FACTORIAL:
        for depth in (3, 5, 7, 8):
            result = search(engine, child, arm=arm, depth=depth)
            assert result["completedDepth"] == depth
            depths.append(dict(arm=arm, depth=depth, **compact(result)))
        for nodes in (60_000, 600_000, 2_000_000):
            result = search(engine, child, arm=arm, depth=32, nodes=nodes)
            assert result["nodes"] == nodes
            budgets.append(dict(arm=arm, budget=nodes, **compact(result)))
        for move in MOVES:
            # A single legal root candidate gets a fresh TT and its own iteration windows.
            for depth in (3, 7, 8):
                result = search(engine, child, arm=arm, depth=depth, bans=[m for m in replies if m != move])
                assert result["completedDepth"] == depth and result["bestMove"] == move
                forced.append(dict(arm=arm, depth=depth, forced=move, **compact(result)))
    result = dict(engineSha256=sha(engine), suiteSha256=sha(SUITE),
                  parent=parent, parentMove=prefix, captured=True, child=child,
                  config=dict(threads=1, evaluator="classical", tt="cold process", gameplayPreset=True,
                              exchangeProbe=False, rootGraph=False, childScorePerspective="black",
                              parentScorePerspective="red", switches=list(FACTORIAL)),
                  originalParentRuns=observations, freshRootDepth=depths, freshRootNodes=budgets,
                  freshRootForced=forced, controlledSingleMove=controlled(engine, parent, child))
    write_json(HERE / "tactical.json", result)


if __name__ == "__main__":
    main()
