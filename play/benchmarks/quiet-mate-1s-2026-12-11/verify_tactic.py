"""Verify the cannon mate against both rule engines and replay its search fixture."""
import argparse
import json
import os
import runpy
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PRIOR = HERE.parent / "search-diagnostics-b0-2026-12-11" / "two-position-review"
sys.path.insert(0, str(ROOT / "scripts" / "learning"))

from b0_benchmark import affinity, read_json, search, sha, write_json
from nnue_decision_pairs import child_state

BASE_HASH = "23d4c9ba37bed6c7716de2bb8cfde1df6a0d6062458c3784e0df090cfde97b1f"
DEPTHS = (8, 9)
TIMED_REPEATS = 3


def witness(build, data, out):
    """Instrument only a confirmed mate at the hash of the previously missed cut."""
    compiler = runpy.run_path(str(PRIOR / "cannon.py"))["compile_probe"]
    source = build.parent / "snapshot/modules/xiangqi-engine/src/search.cpp"
    old = data["previousIsolatedRazorCut"]
    compare_hash = f"pos.hash=={old['boardHash']}ULL"
    replacements = [
        ("bool insideQuietTiming=false;", "Move probeRoot; bool insideQuietTiming=false;"),
        ("Result result{move,0,0,nodes};", "probeRoot=move; Result result{move,0,0,nodes};"),
        ("if(wins) return true;", """if(wins) {
            if(TARGET) {
                std::cerr<<"screen "<<move.code()<<" "<<ply<<" "<<probeRoot.code();
                for(int n=1;n<ply;++n) std::cerr<<","<<moveStack[n].code();
                std::cerr<<"\\n";
            }
            return true;
        }""".replace("TARGET", compare_hash)),
        ("if(hasCannonScreenMate(ply)) return fastestWin;", """if(hasCannonScreenMate(ply)) {
            if(TARGET) std::cerr<<"razor "<<alpha<<" "<<beta<<" "<<futilityBase<<" "<<razor<<" "<<fastestWin<<"\\n";
            return fastestWin;
        }""".replace("TARGET", compare_hash)),
    ]
    root = data["root"]
    h = root["reversible"]
    suffix = ",".join((h["origin"], h["first"], "".join(h["moves"])))
    command = ["search", root["board"], root["turn"], "8", "0", "1", "--fixed-depth",
               "--no-root-graph", "--no-exchange-probe", "--reversible", suffix]
    with tempfile.TemporaryDirectory(prefix="xq-razor-witness-") as temp:
        exe = compiler(Path(temp), build, source, replacements)
        run = subprocess.run([exe,*command], text=True, capture_output=True, check=True,
                             env={**os.environ, "CHESS_CPP_STABLE_ROOT":"1", "CHESS_CPP_SKIP_ROOT_GRAPH":"0"})
    result = dict(zip(*[iter(run.stdout.split())]*2))
    regular = data["fixedDepthBlackRoot"]["candidate"]["8"]
    assert result["bestmove"] == regular["bestMove"] and int(result["score"]) == regular["score"]
    assert int(result["nodes"]) == regular["nodes"] and int(result["depth"]) == regular["completedDepth"]
    hits = []
    lines = run.stderr.splitlines()
    for a,b in zip(lines[::2], lines[1::2], strict=True):
        tag, move, ply, path = a.split()
        assert tag == "screen"
        tag, alpha, beta, static, quiet, score = b.split()
        assert tag == "razor"
        hits.append(dict(move=move, path=path.split(","), ply=int(ply), alpha=int(alpha), beta=int(beta),
                         static=int(static), qScore=int(quiet), mateScore=int(score)))
    assert any(h["path"] == old["path"] and h["move"] == "2529" and h["mateScore"] > 990000 for h in hits)
    write_json(out, dict(schemaVersion=1, candidateSha256=data["engineSha256"]["candidate"],
                         candidateSearchSourceSha256=sha(source), positionHash=str(old["boardHash"]),
                         mode="Only confirmed mate guards at the target hash are logged. The published root result "
                              "and node count match the regular depth-eight candidate.", sameRoot=regular, events=hits))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--control", type=Path)
    parser.add_argument("--candidate", type=Path)
    parser.add_argument("--out", type=Path, default=HERE / "target.json")
    parser.add_argument("--cpu", type=int, default=12)
    parser.add_argument("--witness-build", type=Path,
                        help="with --candidate, append a single-hash probe from its CMake build and snapshot")
    args = parser.parse_args()
    engines = {"baseline": args.baseline.resolve()}
    if args.control:
        engines["control"] = args.control.resolve()
    if args.candidate:
        engines["candidate"] = args.candidate.resolve()
    assert sha(engines["baseline"]) == BASE_HASH
    affinity(1 << args.cpu)
    prior = read_json(PRIOR / "cause-918.json")
    root = prior["position"]
    verify_line = runpy.run_path(str(PRIOR / "mate-918.py"))["certificate"]
    certificates = {arm: verify_line(exe, root) for arm, exe in engines.items()}
    steps = certificates["baseline"]
    assert all(line == steps for line in certificates.values())
    assert [s["legalReplies"] for s in steps if s["givesCheck"] and "allDefences" in s] == [1, 1, 1, 0]
    pre_mate = root
    for step in steps[:-1]:
        pre_mate = child_state(pre_mate, step["code"])
    assert steps[-1]["capturedPiece"] == 0 and steps[-1]["code"] == "2529"
    assert steps[-1]["terminal"]["result"] == "0-1"
    data = {
        "engineSha256": {arm: sha(exe) for arm, exe in engines.items()},
        "environment": {"cpu": args.cpu, "threads": 1, "freshProcess": True, "gameplayPreset": True,
                        "fixedDepthRootGraphAndExchangeProbe": False, "timedRootGraphAndExchangeProbe": True,
                        "timeMs": 1000, "repeatCount": TIMED_REPEATS},
        "root": root, "preMate": pre_mate, "checks": steps,
        "previousIsolatedRazorCut": prior["individuallySuppressOneAcceptedRazorCut"][2]["baseline"],
        "fixedDepthBlackRoot": {}, "immediateMateInOne": {}, "timedBlackRoot": [],
    }
    for arm, exe in engines.items():
        results = {str(depth): search(exe, root, depth=depth) for depth in DEPTHS}
        data["fixedDepthBlackRoot"][arm] = results
        one = search(exe, pre_mate, depth=1)
        assert one["bestMove"] == "2529" and one["score"] > 990000
        data["immediateMateInOne"][arm] = one
    baseline = data["fixedDepthBlackRoot"]["baseline"]["8"]
    assert (baseline["bestMove"], baseline["score"], baseline["nodes"]) == ("2526", -81, 150609)
    if args.control:
        for depth in map(str, DEPTHS):
            for key in ("bestMove", "score", "nodes", "completedDepth", "proven"):
                assert data["fixedDepthBlackRoot"]["control"][depth][key] == data["fixedDepthBlackRoot"]["baseline"][depth][key]
    timed_arms = [k for k in engines if k != "baseline" or not args.control]
    for index in range(TIMED_REPEATS):
        order = list(timed_arms)
        if index % 2:
            order.reverse()
        for arm in order:
            record = search(engines[arm], root, depth=32, ms=1000, graph=True)
            data["timedBlackRoot"].append({"round": index + 1, "arm": arm, **record})
    write_json(args.out, data)
    if args.witness_build:
        assert args.candidate and sha(args.witness_build / "chess-cpp.exe") == data["engineSha256"]["candidate"]
        witness(args.witness_build.resolve(), data, args.out.with_name("razor-witness.json"))
    print(json.dumps({k:data[k] for k in ("engineSha256", "fixedDepthBlackRoot", "timedBlackRoot")}))


if __name__ == "__main__":
    main()
