"""Audit accepted razor cuts for legal quiet mate in one, without changing search returns."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

from cannon import HERE, REPO, compile_probe, read_json, sha, write_json
from b0_benchmark import records, search
from b0_ordering_review import legal
from nnue_decision_pairs import child_state

SOURCE = REPO / "modules/xiangqi-engine/src/search.cpp"
ANCHOR = "if(razor<=alpha) {"
SCAN = r'''if(razor<=alpha) {
    bool foundMate=false;
    for(Move candidate:pos.legal()) {
        if(pos.cells[candidate.to]) continue;
        auto child=pos;
        child.make(candidate);
        if(!child.check(child.turn) || child.hasLegalMove(true)) continue;
        // A board with no geometric reply needs no search to settle checkmate.
        // Same order as visit(): an illegal third occurrence disqualifies the mover.
        // Checkmate wins over a draw or a 60-ply clock when there is no legal reply.
        auto pathHistory=repetition;
        pathHistory.push(pos,candidate);
        const auto status=pathHistory.classify(child);
        if(status==(pos.turn?Repetition::blackResponsible:Repetition::redResponsible)) continue;
        if(!foundMate) {
            std::cerr<<"hit "<<pos.hash<<' '<<pos.turn<<' '<<quietPliesAt[ply]<<' '<<depth<<' '
                     <<alpha<<' '<<beta<<' '<<futilityBase<<' '<<razor<<' '<<nodes-before<<' '<<scanRoot.code();
            for(int q=1;q<ply;++q) std::cerr<<','<<moveStack[q].code();
        }
        std::cerr<<' '<<candidate.code();
        foundMate=true;
    }
    if(foundMate) std::cerr<<std::endl;
'''
CHANGES = (
    (ANCHOR, SCAN),
    ("bool insideQuietTiming=false;", "Move scanRoot; bool insideQuietTiming=false;"),
    ("Result result{move,0,0,nodes};", "scanRoot=move; Result result{move,0,0,nodes};"),
)

def run(exe, row, depth):
    args=[str(exe),"search",row["board"],row["turn"],str(depth),"0","1","--fixed-depth",
          "--no-root-graph","--no-exchange-probe","--diagnostics","lite"]
    h=row.get("reversible")
    if h:
        args.extend(["--reversible",",".join((h["origin"],h["first"],"".join(h["moves"]) or "-"))])
    proc=subprocess.run(args,capture_output=True,text=True,check=True,timeout=120,
                        env={**os.environ,"CHESS_CPP_STABLE_ROOT":"1","CHESS_CPP_SKIP_ROOT_GRAPH":"0"})
    report=json.loads(proc.stdout)
    hits=[]
    for line in proc.stderr.splitlines():
        tag, hash_value, turn, quiet, depth_left, alpha, beta, static, qscore, qnodes, path, *mates=line.split()
        assert tag=="hit" and mates
        hits.append(dict(boardHash=hash_value,turn="black" if turn=="1" else "red",quietPlies=int(quiet),
                         depth=int(depth_left),alpha=int(alpha),beta=int(beta),static=int(static),
                         qScore=int(qscore),qNodes=int(qnodes),path=path.split(","),mates=mates))
    return report,hits


def sig(report):
    return {key:report["result"][key] for key in ("bestMove","score","nodes","completedDepth","proven","pv")}


def verify_path(engine, root, hit):
    position=root
    if not root.get("reversible"):
        position={**root,"reversible":dict(origin=root["board"],first=root["turn"],moves=[])}
    for move in hit["path"]:
        if move not in legal(engine,position):
            return False
        position=child_state(position,move)
    verified_hash=subprocess.check_output([str(engine),"hash",position["board"],position["turn"]],text=True).strip()
    if int(verified_hash,16)!=int(hit["boardHash"]) or position["turn"]!=hit["turn"]:
        return False
    for move in hit["mates"]:
        assert move in legal(engine,position)
        child=child_state(position,move)
        assert not legal(engine,child)
    assert position["quietPlies"]==hit["quietPlies"]
    return True


def measure(scanner, engine, row, depth, control):
    report,hits=run(scanner,row,depth)
    assert sig(report)==sig(control)
    for hit in hits:
        hit["replayedFromRealRoot"]=verify_path(engine,row,hit)
    counts=report["counters"]
    assert counts["razorCuts"]==control["counters"]["razorCuts"]
    return dict(id=row["id"],depth=depth,razorCuts=counts["razorCuts"],razorAttempts=counts["razorAttempts"],
                nodes=report["result"]["nodes"],hits=hits)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build",type=Path,default=REPO/"modules/xiangqi-engine/build/release")
    parser.add_argument("--out",type=Path,default=HERE/"razor-mate-scan.json")
    args=parser.parse_args()
    suite=REPO/"scripts/learning/b0-positions.json"
    positions=read_json(suite)["positions"]
    manifest=read_json(HERE.parent/"manifest.json")
    engine=args.build/"chess-cpp.exe"
    assert sha(engine)==manifest["binarySha256"] and sha(suite)==manifest["suiteSha256"]
    controls={r["id"]:r["diagnostics"] for r in records(HERE.parent,("matrix",))
              if r["mode"]=="deep" and r["arm"]=="both" and r["repeat"]==0}
    assert len(controls)==len(positions)==48
    positive=read_json(HERE/"branch-clue.json")["blackReply"]["position"]
    positive_control=search(engine,positive,depth=8,mode="lite")
    with tempfile.TemporaryDirectory(prefix="xiangqi-razor-mate-scan-") as directory:
        scanner=compile_probe(Path(directory),args.build,SOURCE,CHANGES)
        rows=[measure(scanner,engine,r,6,controls[r["id"]]) for r in positions]
        sample=measure(scanner,engine,positive,8,positive_control)
    assert any(h["path"]==["1015","2715","3339","4948","3938","4849","1719","2907"]
               and "2529" in h["mates"] and h["replayedFromRealRoot"] for h in sample["hits"])
    hits=[hit for row in rows for hit in row["hits"]]
    totals=dict(roots=len(rows),nodes=sum(r["nodes"] for r in rows),razorCuts=sum(r["razorCuts"] for r in rows),
                hitEvents=len(hits),hitRoots=sum(bool(r["hits"]) for r in rows),
                uniqueBoardHashes=len({h["boardHash"] for h in hits}),
                uniqueBoardMovePairs=len({(h["boardHash"],m) for h in hits for m in h["mates"]}),
                replayedHitEvents=sum(h["replayedFromRealRoot"] for h in hits))
    write_json(args.out,dict(engineSha256=sha(engine),suiteSha256=sha(suite),totals=totals,roots=rows,
        positiveControl=sample,method="On accepted razor cuts, including isolated root verifications, test each "
        "legal non-capture on a copy of the position. Require check, no geometric legal reply, and no self-"
        "responsible repetition after the move. The engine gives mate priority with no reply at the 60-ply "
        "clock. Excludes stalemate and any mating claim that would rely on repetition bans eliminating otherwise "
        "legal replies. An event can repeat at the same board. A hit inside a synthetic null-move line can "
        "fail real-root replay. Frozen root move, score, nodes, depth, proven status, PV and razorCuts checked."))
    print(totals, "positive-control", sample["razorCuts"],len(sample["hits"]))


if __name__=="__main__":
    main()
