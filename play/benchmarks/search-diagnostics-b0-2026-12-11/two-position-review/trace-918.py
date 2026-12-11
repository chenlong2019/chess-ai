"""Trace the one B0 rook-capture subtree in a temporary build and check it against Release."""
import argparse
from collections import defaultdict
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from cannon import REPO, HERE, compile_probe, iterations

sys.path.insert(0, str(REPO / "scripts/learning"))
from b0_benchmark import read_json, search, sha, write_json
from b0_ordering_review import legal
from nnue_teacher import fen


MATE_LINE = ("2715","3339","4948","3938","4849","1719","2907","2529")


def probe_edits(source):
    code = source.read_text(encoding="utf8")
    start = "    int visit(int depth,int alpha,int beta,int ply,int quietPly,bool checked) {"
    end = "\npublic:\n    SearchCounters counters;"
    original = code[code.index(start):code.index(end, code.index(start))]
    body = original[original.index("{")+1:]
    # Assign an explicit edge to each child call, including artificial null and razor probes.
    calls = {
        "visit(0,alpha,beta,ply,quietPly,checked)": 'traceVisit("razor",{},0,0,0,alpha,beta,ply,quietPly,checked)',
        "visit(childDepth,-beta,-beta+1,ply+1,quietPly+1,false)": 'traceVisit("null",{},0,0,childDepth,-beta,-beta+1,ply+1,quietPly+1,false)',
        "visit(singularDepth,-singularBeta,-singularBeta+1,": 'traceVisit("singular",alternative,0,0,singularDepth,-singularBeta,-singularBeta+1,',
        "visit(next,-beta,-alpha,ply+1,quietPly+quiet,givesCheck)": 'traceVisit("first",m,i+1,0,next,-beta,-alpha,ply+1,quietPly+quiet,givesCheck)',
        "visit(next-reduce,-initialBeta,-alpha,ply+1,0,givesCheck)": 'traceVisit("probe",m,i+1,reduce,next-reduce,-initialBeta,-alpha,ply+1,0,givesCheck)',
        "visit(next,-initialBeta,-alpha,ply+1,0,givesCheck)": 'traceVisit("restore",m,i+1,0,next,-initialBeta,-alpha,ply+1,0,givesCheck)',
        "visit(next,-beta,-alpha,ply+1,0,givesCheck)": 'traceVisit("reopen",m,i+1,0,next,-beta,-alpha,ply+1,0,givesCheck)',
    }
    for anchor, replacement in calls.items():
        assert body.count(anchor) == 1, anchor
        body = body.replace(anchor, replacement)
    assert "visit(" not in body
    razor = "if(depth==1 && alpha>-mateThreshold && futilityBase<=alpha-420) {"
    assert body.count(razor)==1
    body = body.replace(razor, razor + r'''
                if(captureTree) std::cerr<<"razor "<<parentVisit<<' '<<futilityBase<<' '<<alpha<<' '<<beta<<'\n';
''')
    # Capture the branch that actually returned. The large majority of leaves are qsearch or TT.
    for anchor, reason in (
        ("return v;", "tt"), ("return futilityBase;", "reverse-futility"),
        ("return razor;", "razor-cut"), ("return beta;", "null-cut"),
        ("return hasPlayableMove(checked)?0:-mate+ply;", "rule"),
        ("return hasPlayableMove(checked)?quietEval():-mate+ply;", "horizon"),
    ):
        assert body.count(anchor) == 1
        body = body.replace(anchor, '{why="'+reason+'"; '+anchor+'}')
    body = body.replace("if(capturesOnly && hasPlayableMove(checked)) return best;",
                        'if(capturesOnly && hasPlayableMove(checked)) {why="no-captures"; return best;}')
    body = body.replace("                return best;", '                why=best>=beta?"stand-pat-cut":"q-ply-limit"; return best;')
    body = body.replace("if(index==0) return -mate+ply;", 'if(index==0) {why="no-playable-child"; return -mate+ply;}')
    body = body.replace("            return -mate+ply;", '            why="no-legal-moves"; return -mate+ply;')
    body = body.replace("        return best;\n    }", '        chosen=bestMove; why="move-list"; return best;\n    }')
    wrappers = r'''
    bool captureTree=false;
    int serial=0, parentVisit=0, extensions=0;
    const char* extend=std::getenv("XQ_CASE_EXTEND");
    std::string path;
    int visit(int depth,int alpha,int beta,int ply,int quietPly,bool checked) {
        return traceVisit("root",{},0,0,depth,alpha,beta,ply,quietPly,checked);
    }
    int traceVisit(const char* edge,Move move,int rank,int reduction,
                   int depth,int alpha,int beta,int ply,int quietPly,bool checked) {
        const char* why="terminal"; Move chosen;
        if(!captureTree) return visitBody(depth,alpha,beta,ply,quietPly,checked,why,chosen);
        const int parent=parentVisit, id=++serial;
        const auto begin=nodes;
        const auto previousPath=path.size();
        if(parent) path+=move.code();
        if(extend && !extensions && path==extend) { ++depth; ++extensions; }
        parentVisit=id;
        const int score=visitBody(depth,alpha,beta,ply,quietPly,checked,why,chosen);
        parentVisit=parent;
        path.resize(previousPath);
        std::cerr<<"node "<<id<<' '<<parent<<' '<<edge<<' '<<move.code()<<' '<<rank<<' '
            <<reduction<<' '<<depth<<' '<<alpha<<' '<<beta<<' '<<ply<<' '<<score<<' '
            <<nodes-begin<<' '<<why<<' '<<chosen.code()<<'\n';
        return score;
    }
    int visitBody(int depth,int alpha,int beta,int ply,int quietPly,bool checked,
                  const char*& why,Move& chosen) {
'''
    root = "const auto r=searchRoot(move,depth,alpha,beta,options);"
    selection = r'''
            captureTree=!options.ttIsolation && move.code()=="1015" &&
                depth==std::atoi(std::getenv("XQ_CASE_TRACE_DEPTH"));
            if(captureTree) {
                serial=0; parentVisit=0;
                std::cerr<<"root "<<depth<<' '<<attempt<<' '<<rank<<' '<<alpha<<' '<<beta<<'\n';
            }
            const auto r=searchRoot(move,depth,alpha,beta,options);
            if(captureTree) std::cerr<<"extensions "<<extensions<<'\n';
            captureTree=false;
'''
    return [(original, wrappers + body), (root, selection)]


def run(exe, position, depth, bans, extension="off"):
    suffix = position["reversible"]
    args = [exe, "search", position["board"], position["turn"], str(depth), "0", "1",
            "--fixed-depth", "--no-root-graph", "--no-exchange-probe", "--diagnostics", "deep",
            "--reversible", ",".join((suffix["origin"],suffix["first"],"".join(suffix["moves"]) or "-"))]
    for move in bans:
        args += ["--ban", move]
    env = {**os.environ, "XQ_CASE_TRACE_DEPTH":str(depth), "XQ_CASE_EXTEND":extension,
           "CHESS_CPP_STABLE_ROOT":"1", "CHESS_CPP_SKIP_ROOT_GRAPH":"0"}
    proc = subprocess.run(args, env=env, text=True, capture_output=True, check=True, timeout=120)
    report = json.loads(proc.stdout)
    trees = []
    for line in proc.stderr.splitlines():
        tag, *v = line.split()
        if tag == "root":
            trees.append(dict(header=list(map(int,v)), nodes={}, razor={}))
        elif tag == "extensions":
            trees[-1]["extensions"] = int(v[0])
        elif tag == "razor":
            trees[-1]["razor"][int(v[0])] = list(map(int,v[1:]))
        elif tag == "node":
            row = dict(zip("id parent stage move rank reduction depth alpha beta ply score nodes reason best".split(), v, strict=True))
            for key in "id parent rank reduction depth alpha beta ply score nodes".split():
                row[key] = int(row[key])
            trees[-1]["nodes"][row["id"]] = row
        else:
            raise ValueError(line)
    for tree in trees:
        nodes = tree["nodes"]
        assert len(nodes) == nodes[1]["nodes"] and sorted(nodes)==list(range(1,len(nodes)+1))
        children = defaultdict(list)
        for row in sorted(nodes.values(), key=lambda r:r["id"]):
            children[row["parent"]].append(row)
        assert all(row["nodes"] == 1 + sum(c["nodes"] for c in children[row["id"]]) for row in nodes.values())
        tree["children"] = children
    return report, trees


def root_rows(report):
    worker, = report["workers"]
    return [{k:v for k,v in r.items() if k!="elapsedUs"} for r in worker["roots"]]


def returned_chain(tree, row):
    children = tree["children"]
    line = []
    while True:
        line.append(row)
        matches = [c for c in children[row["id"]] if c["move"]==row["best"]]
        if row["reason"] != "move-list" or not matches:
            break
        row = matches[-1]
    return line


def summary(tree):
    children = tree["children"]
    horse = [r for r in children[1] if r["move"]=="2715"]
    continuation = {}
    parents = [tree["nodes"][1]]
    for move in MATE_LINE:
        parents = [r for parent in parents for r in children[parent["id"]] if r["move"]==move]
        continuation[move] = []
        for r in parents:
            row = dict(visit=r)
            if move=="2907":
                row["qsearchOrMateVisits"] = [c for c in children[r["id"]]
                                               if c["stage"]=="razor" or c["move"]=="2529"]
            if r["id"] in tree["razor"]:
                row["razorStaticAlphaBeta"]=tree["razor"][r["id"]]
            continuation[move].append(row)
    return dict(rootAttempt=tree["header"], localExtensions=tree["extensions"],
                returnedMoveChain=returned_chain(tree,tree["nodes"][1]), firstReplyVisits=children[1],
                horseRecapture=[dict(returnedMoveChain=returned_chain(tree,r)) for r in horse],
                matingLine=continuation)


def verify_mate(position):
    history = position["reversible"]
    moves = [*history["moves"],"1015",*MATE_LINE]
    def square(x, y):
        return "ABCDEFGHI"[int(x)]+str(9-int(y))
    tokens = [square(m[0],m[1])+"-"+square(m[2],m[3]) for m in moves]
    command = ["node","--no-warnings",REPO/"skills/xiangqi-engine/scripts/xiangqi.mjs",
               "show","--fen",fen(history["origin"],history["first"]),"--moves"," ".join(tokens)]
    replay = json.loads(subprocess.check_output(command, encoding="utf8"))
    end = replay["position"]
    assert end["turn"]=="red" and end["check"] and end["terminal"]=={"result":"0-1", "reason":"将死"}
    plies = replay["played"][-(1+len(MATE_LINE)):]
    assert plies[-1]["code"]=="2529" and plies[-1]["captured"] is None
    return dict(plies=plies, check=end["check"], terminal=end["terminal"], fen=end["fen"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=Path, default=REPO/"modules/xiangqi-engine/build/release")
    parser.add_argument("--out", type=Path, default=HERE/"trace-918.json")
    args = parser.parse_args()
    engine = args.build/"chess-cpp.exe"
    source = REPO/"modules/xiangqi-engine/src/search.cpp"
    clue = read_json(HERE/"branch-clue.json")
    assert sha(engine) == clue["engineSha256"]
    position = clue["blackReply"]["position"]
    others = [m for m in legal(engine,position) if m!="1015"]
    records = {}
    with tempfile.TemporaryDirectory(prefix="xiangqi-918-") as work:
        probe = compile_probe(Path(work), args.build, source, probe_edits(source))
        for name,depth,bans,extend in (("normal8",8,[],"off"),("normal9",9,[],"off"),
                                       ("rookOnly8",8,others,"off"),("extendOnly2715",8,[],"2715")):
            frozen = search(engine, position, depth=depth, bans=bans, mode="deep")
            report, trees = run(probe,position,depth,bans,extend)
            if extend=="off":
                assert iterations(report) == iterations(frozen) and root_rows(report)==root_rows(frozen)
            else:
                control, treatment = root_rows(frozen), root_rows(report)
                match = next(i for i,v in enumerate(control) if v["depth"]==8 and v["move"]=="1015")
                assert control[:match] == treatment[:match] and iterations(report)[:-1]==iterations(frozen)[:-1]
                assert trees[-1]["extensions"]==1
            saved = [summary(tree) for tree in trees]
            records[name] = dict(final=iterations(report)[-1], attempts=saved)
            for trial in saved:
                print(name,trial["rootAttempt"], [(r["move"],r["score"],r["nodes"],r["reason"]) for r in trial["returnedMoveChain"]])
                for reply in trial["horseRecapture"]:
                    print("horse line",[(r["move"],r["rank"],r["score"],r["nodes"],r["reason"]) for r in reply["returnedMoveChain"]])
    write_json(args.out, dict(position=position, engineSha256=sha(engine), sourceSha256=sha(source),
               method="Separate single-thread cold processes. Nodes count each visit. Scores and bounds use the side on move at each node. The traced chain follows local best moves, including bounds. Every unmodified root attempt and iteration matched the frozen binary.",
               mateVerification=verify_mate(position), results=records))


if __name__=="__main__":
    main()
