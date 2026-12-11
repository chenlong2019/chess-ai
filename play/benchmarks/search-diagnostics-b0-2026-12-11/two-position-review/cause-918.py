"""Make one change during the 918-node rook candidate; compare with the frozen B0 tree."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

from cannon import HERE, REPO, compile_probe, iterations, read_json, search, sha, write_json


CALL = "int score=-visit(depth-1,-rawBeta,cost?infinity:-alpha,1,0,givesCheck);"
STATE = "bool insideQuietTiming=false;"
TABLE = "const auto tableKey=pos.hash^shared.modeKey;"
UPPER = "if((entry.bound==upper || entry.bound==exact) && v<=alpha)"
ARMS = ("control", "no-pvs", "no-lmr", "no-nmp", "no-forward", "fresh-tt", "no-tt",
        "no-tt-cutoffs", "full-window", "no-reverse-futility", "no-razor", "no-futility", "no-lmp")
PROBE = r"""
const bool target=!caseUsed && !options.ttIsolation && depth==8 && move.code()=="1015"
    && alpha==-81 && beta==95;
const bool savedPvs=usePvs, savedLmr=useLmr, savedTt=useTt, savedNmp=useNmp, savedForward=forwardPruning;
int childAlpha=-rawBeta, childBeta=cost?infinity:-alpha;
if(target) {
    caseUsed=true;
    caseArm=std::getenv("B0_ROOK_ARM");
    const char* skip=std::getenv("B0_SKIP_RAZOR");
    skipRazor=skip?std::atoi(skip):0;
    usePvs &= caseArm!="no-pvs";
    useLmr &= caseArm!="no-lmr";
    useTt &= caseArm!="no-tt";
    useNmp &= caseArm!="no-nmp";
    forwardPruning &= caseArm!="no-forward";
    if(caseArm=="full-window") { childAlpha=-infinity; childBeta=infinity; }
}
const auto before=nodes;
int score=-visit(depth-1,childAlpha,childBeta,1,0,givesCheck);
if(target) {
    std::cerr<<"case "<<before<<' '<<nodes-before<<' '<<score<<' '<<rootPenalty<<' '<<cost<<' '
             <<childAlpha<<' '<<childBeta<<'\n';
    usePvs=savedPvs; useLmr=savedLmr; useTt=savedTt; useNmp=savedNmp; forwardPruning=savedForward;
    caseArm.clear();
}
"""
RAZOR = r"""
if(razor<=alpha && [&] {
    if(caseArm!="control" && caseArm!="skip-razor-cut") return true;
    const int ordinal=++caseCuts;
    if(caseArm=="control" || ordinal==skipRazor) {
        std::cerr<<"cut "<<ordinal<<' '<<pos.hash<<' '<<ply<<' '<<depth<<' '<<alpha<<' '<<beta<<' '
                 <<futilityBase<<' '<<razor<<' '<<nodes-before<<" 1015";
        for(int q=1;q<ply;++q) std::cerr<<','<<moveStack[q].code();
        std::cerr<<'\n';
    }
    if(ordinal==skipRazor) { continuedAfterCut=true; return false; }
    return true;
}())"""
CHANGES = ((STATE, STATE+'\n    bool caseUsed=false; std::string caseArm; int caseCuts=0, skipRazor=0;'),
           (CALL, PROBE),
           (TABLE, "const auto tableKey=pos.hash^shared.modeKey^(caseArm==\"fresh-tt\"?0x97b5033acece2887ULL:0);"),
           (UPPER, UPPER.replace(" && v<=alpha", ' && v<=alpha && caseArm!="no-tt-cutoffs"')),
           ("int futilityBase=-infinity;", "bool continuedAfterCut=false; int futilityBase=-infinity;"),
           ("if(razor<=alpha)", RAZOR),
           ("            if constexpr(detailed) if(selectedOrdering) {",
            r"""            if(continuedAfterCut && score>=beta)
                std::cerr<<"witness "<<m.code()<<' '<<int(cap)<<' '<<int(givesCheck)<<' '<<score<<' '<<nodes-moveStart<<'\n';
            if constexpr(detailed) if(selectedOrdering) {"""),
           ("if(beta<mateThreshold && futilityBase", 'if(caseArm!="no-reverse-futility" && beta<mateThreshold && futilityBase'),
           ("if(depth==1 && alpha>-mateThreshold && futilityBase", 'if(caseArm!="no-razor" && depth==1 && alpha>-mateThreshold && futilityBase'),
           ("if(depth==1 && futilityBase>-infinity && nonPv && index>=3 &&", 'if(caseArm!="no-futility" && depth==1 && futilityBase>-infinity && nonPv && index>=3 &&'),
           ("if(lateThreshold && nonPv && index>=lateThreshold", 'if(caseArm!="no-lmp" && lateThreshold && nonPv && index>=lateThreshold'))


def probe(exe, position, arm, skip_razor=0):
    h = position["reversible"]
    suffix = ",".join((h["origin"], h["first"], "".join(h["moves"]) or "-"))
    command = [exe, "search", position["board"], position["turn"], "8", "0", "1", "--fixed-depth",
               "--no-root-graph", "--no-exchange-probe", "--reversible", suffix, "--diagnostics", "deep"]
    env = {**os.environ, "CHESS_CPP_STABLE_ROOT":"1", "CHESS_CPP_SKIP_ROOT_GRAPH":"0", "B0_ROOK_ARM":arm,
           "B0_SKIP_RAZOR":str(skip_razor)}
    result = subprocess.run(command, capture_output=True, text=True, check=True, timeout=60, env=env)
    lines = result.stderr.splitlines()
    name, *values = lines.pop().split()
    assert name == "case" and len(values) == 7
    keys = ("workerNodesBefore", "subtreeNodes", "rawScoreBlack", "rootPenalty", "historyPenalty",
            "childAlphaRed", "childBetaRed")
    cuts, witnesses = [], []
    for line in lines:
        if line.startswith("witness "):
            tag, move, cap, check, score, count = line.split()
            witnesses.append(dict(move=move, capturedId=int(cap), givesCheck=bool(int(check)),
                                  score=int(score), nodes=int(count)))
            continue
        tag, *numbers, path = line.split()
        assert tag == "cut" and len(numbers) == 9
        cuts.append(dict(zip(("order","boardHash","ply","depth","alpha","beta","static","qScore","qNodes"),
                             map(int,numbers)), path=path.split(",")))
    return json.loads(result.stdout), dict(zip(keys, map(int, values))), cuts, witnesses


def roots(report):
    return [{k:v for k,v in row.items() if k != "elapsedUs"} for row in report["workers"][0]["roots"]]


def result(report):
    return {k:report["result"][k] for k in ("bestMove", "score", "completedDepth", "nodes", "pv")}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--build", type=Path, default=REPO/"modules/xiangqi-engine/build/release")
    ap.add_argument("--out", type=Path, default=HERE/"cause-918.json")
    args = ap.parse_args()
    saved = read_json(HERE/"branch-clue.json")
    exe = args.build/"chess-cpp.exe"
    assert sha(exe) == saved["engineSha256"]
    pos = saved["blackReply"]["position"]
    base = search(exe, pos, depth=8, mode="deep")
    original = roots(base)
    index = next(i for i,r in enumerate(original) if r["move"]=="1015" and r["depth"]==8)
    assert original[index]["nodes"] == 918 and original[index]["rank"] == 35
    source = REPO/"modules/xiangqi-engine/src/search.cpp"
    data = {}
    with tempfile.TemporaryDirectory(prefix="xiangqi-918-mechanism-") as tmp:
        instrumented = compile_probe(Path(tmp), args.build, source, CHANGES)
        for arm in ARMS:
            report, trace, cuts, witnesses = probe(instrumented, pos, arm)
            assert not witnesses
            observed = roots(report)
            assert observed[:index]==original[:index] and iterations(report)[:7]==iterations(base)[:7]
            row = observed[index]
            for k in ("depth", "attempt", "rank", "move", "alpha", "beta"):
                assert row[k]==original[index][k]
            assert trace["subtreeNodes"]==row["nodes"] and trace["workerNodesBefore"]==sum(r["nodes"] for r in original[:index])
            if arm=="control":
                assert result(report)==result(base) and observed==original and iterations(report)==iterations(base)
                original_cuts=cuts
            verification = report["iterations"][-1]["rootVerification"]
            data[arm] = dict(target=row, actualVisit=trace, published=result(report),
                             rootVerification={k:verification[k] for k in ("attempts","completed","nodes")})
        isolated_cuts=[]
        for expected in original_cuts:
            report, trace, cuts, witnesses = probe(instrumented,pos,"skip-razor-cut",expected["order"])
            assert cuts==[expected] and roots(report)[:index]==original[:index] and iterations(report)[:7]==iterations(base)[:7]
            isolated_cuts.append(dict(baseline=expected, continuationBetaCutoff=witnesses,
                                      target=roots(report)[index], published=result(report)))
    write_json(args.out,dict(binarySha256=sha(exe), searchSourceSha256=sha(source), position=pos,
        comparison="Single-thread fixed-depth 8. All earlier iterations and root calls through rank 34 match. "
        "Only the first depth-8 call for rank 35 is modified. An isolated root verification, if triggered, uses "
        "the normal engine. Later branches can inherit different history and TT writes. The fresh-tt arm uses "
        "a new board key namespace for the entire target subtree, retaining TT reuse inside that call.",
        verifiedEarlierRootCalls=index, arms=data, individuallySuppressOneAcceptedRazorCut=isolated_cuts))
    for arm, rec in data.items():
        print(arm, rec["target"]["score"], rec["target"]["nodes"], rec["published"]["bestMove"], rec["published"]["score"])


if __name__ == "__main__":
    main()
