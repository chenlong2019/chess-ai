"""Reproduce the cannon-root review with the B0 MinGW Release build, using a temporary probe."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
sys.path.insert(0, str(REPO / "scripts" / "learning"))
from b0_benchmark import FACTORIAL, SUITE, read_json, search, sha, write_json
from b0_ordering_review import legal
from nnue_decisions import history

CASE = "01e6a27a129f2117d0293286a0481c39fe65280895b0b00f0be07e73af66ba7b-p44"
TARGETS = ("4645", "6242", "6260", "2524", "6947")
ANCHOR = "const auto first=scoreMoves(moves,completed.best,0);"
PROBE = """
auto first=scoreMoves(moves,completed.best,0);
if(d==7 && moves.size()>1) {
    auto& scores=scoresAtPly[0];
    const char* promoted=std::getenv("B0_CASE_PROMOTE_MOVE");
    for(std::size_t k=0;k<moves.size();++k) {
        const auto m=moves[k];
        std::cerr << "rootprobe " << m.code() << ' ' << k+1 << ' ' << scores[k]
                  << ' ' << historyScore(m) << ' ' << continuationScore(m,0)
                  << ' ' << (m==completed.best) << ' ' << int(pos.cells[m.to]) << '\\n';
        if(promoted && m.code()==promoted) {
            scores[k]=2100000;
            first=k;
        }
    }
}
"""


def compact(result):
    return {key: result[key] for key in ("bestMove", "score", "nodes", "completedDepth")}


def root_entries(report):
    rows = report["workers"][0]["roots"]
    return [{k: v for k, v in row.items() if k != "elapsedUs"} for row in rows if row["move"] in TARGETS]


def compile_probe(temp, build, source, replacements=((ANCHOR, PROBE),)):
    # Keep all other translation units and the CLI object identical to the frozen build.
    cache = (build / "CMakeCache.txt").read_text(encoding="utf8").splitlines()
    compiler = Path(next(line.split("=", 1)[1] for line in cache if line.startswith("CMAKE_CXX_COMPILER:")))
    env = {**os.environ, "PATH": str(compiler.parent) + os.pathsep + os.environ["PATH"]}
    code = source.read_text(encoding="utf8")
    for anchor, replacement in replacements:
        if code.count(anchor) != 1:
            raise ValueError(f"search changed, inspect the probe site before replay: {anchor}")
        code = code.replace(anchor, replacement)
    modified = temp / "probe.cpp"
    modified.write_text("#include <iostream>\n#include <cstdlib>\n" + code, encoding="utf8")
    obj = temp / "probe.o"
    exe = temp / "probe.exe"
    subprocess.run([compiler, "-std=c++17", "-O3", "-DNDEBUG", "-I", source.parent,
                    "-c", modified, "-o", obj], check=True, env=env)
    subprocess.run([compiler, "-static", build / "CMakeFiles/chess-cpp.dir/cli/search.cpp.obj", obj,
                    build / "libxiangqi.a", "-o", exe], check=True, env=env)
    return exe


def run_probe(exe, position, promote):
    h = position["reversible"]
    suffix = ",".join((h["origin"], h["first"], "".join(h["moves"])))
    args = [exe, "search", position["board"], position["turn"], "7", "0", "1", "--fixed-depth",
            "--no-root-graph", "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "deep"]
    env = {**os.environ, "CHESS_CPP_STABLE_ROOT":"1", "CHESS_CPP_SKIP_ROOT_GRAPH":"0"}
    env.pop("B0_CASE_PROMOTE_MOVE", None)
    if promote:
        env["B0_CASE_PROMOTE_MOVE"] = promote
    proc = subprocess.run(args, env=env, capture_output=True, text=True, check=True, timeout=60)
    scores = []
    for line in proc.stderr.splitlines():
        tag, move, *fields = line.split()
        if tag != "rootprobe" or len(fields) != 6:
            raise ValueError(line)
        scores.append(dict(move=move, **dict(zip(("preSortRank", "priority", "history", "continuation",
                                                   "lastPublished", "capturedPiece"), map(int,fields)))))
    return json.loads(proc.stdout), scores


def iterations(report):
    return [{k: i[k] for k in ("depth", "completed", "bestMove", "score", "nodes", "nodesDelta", "pv")}
            for i in report["iterations"]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=Path, default=REPO / "modules/xiangqi-engine/build/release")
    parser.add_argument("--out", type=Path, default=HERE / "cannon.json")
    args = parser.parse_args()
    exe = args.build / "chess-cpp.exe"
    source = REPO / "modules/xiangqi-engine/src/search.cpp"
    manifest = read_json(HERE.parent / "manifest.json")
    assert sha(exe) == manifest["binarySha256"] and sha(SUITE) == manifest["suiteSha256"]
    position = next(row for row in read_json(SUITE)["positions"] if row["id"] == CASE)
    history({**position, "quietPlies":len(position["reversible"]["moves"])})
    moves = legal(exe, position)
    assert len(moves) == 39 and set(TARGETS) <= set(moves)
    base = search(exe, position, depth=7, mode="deep")
    frozen_args = {"threads":1, "evaluator":"classical", "freshProcess":True,
                   "stableRootPreset":True, "rootGraph":False, "exchangeProbe":False}
    evidence = dict(case=position, engineSha256=sha(exe), settings=frozen_args, legalMoves=moves,
                    depth7=dict(result=compact(base["result"]), iterations=iterations(base),
                                candidateAttempts=root_entries(base)), arms=[], forced={})
    for arm in FACTORIAL:
        for depth, limit in ((7,0), (8,0), (9,0), (32,60000), (32,600000)):
            result=search(exe, position, depth=depth, nodes=limit, arm=arm)
            evidence["arms"].append(dict(arm=arm, maxDepth=depth, nodeLimit=limit, **compact(result)))
    for move in TARGETS:
        results = []
        for depth in (7, 9, 11):
            run=search(exe, position, depth=depth, mode="lite", bans=[m for m in moves if m != move])
            result=run["result"]
            assert result["completedDepth"] == depth and result["bestMove"] == move
            results.append(dict(**compact(result), pv=result["pv"]))
        evidence["forced"][move]=results
    with tempfile.TemporaryDirectory(prefix="xiangqi-cannon-review-") as directory:
        probed = compile_probe(Path(directory), args.build, source)
        control, scores = run_probe(probed, position, None)
        assert compact(control["result"]) == compact(base["result"])
        assert root_entries(control) == root_entries(base)
        assert iterations(control) == iterations(base)
        assert len(scores) == len(moves)
        observed=[r["move"] for r in base["workers"][0]["roots"] if r["depth"]==7]
        predicted=[r["move"] for r in sorted(scores, key=lambda r:-r["priority"])]
        assert observed == predicted
        evidence["depth7RootPriority"]=scores
        for move in ("4645", "6947"):
            first, same_scores = run_probe(probed, position, move)
            assert iterations(first)[:-1] == iterations(control)[:-1] and scores == same_scores
            root_rows = [row for row in root_entries(first) if row["depth"] == 7]
            assert len(root_rows)==len(TARGETS) and next(r for r in root_rows if r["move"]==move)["rank"]==1
            evidence[f"promote{move}AtDepth7"]=dict(sourceSha256=sha(source), verifiedControl=True,
                    verifiedPriorDepths=6, result=compact(first["result"]), iteration=iterations(first)[-1],
                    candidateAttempts=root_rows)
    write_json(args.out, evidence)


if __name__=="__main__":
    main()
