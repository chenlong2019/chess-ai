"""Compare two reproducible Deep ordering samples with complete Fairy MultiPV rankings."""
import argparse
import json
from pathlib import Path
import subprocess

from b0_benchmark import NETWORK, SUITE, affinity, search, sha
from nnue_decision_pairs import new_teacher, position_command, search_lines
from nnue_decisions import code_uci, history_risk
from nnue_teacher_v2 import play


def legal(engine, position):
    return subprocess.check_output(
        [str(engine), "legal", position["board"], position["turn"]], text=True).split()


def reference(teacher, position, moves, depth):
    scores = {}
    with new_teacher(teacher, len(moves), NETWORK) as proc:
        command = position_command(position) + f"\ngo depth {depth}"
        for line in search_lines(proc, command, NETWORK):
            tokens = line.split()
            if tokens[:3] != ["info", "depth", str(depth)] or "multipv" not in tokens:
                continue
            if "lowerbound" in tokens or "upperbound" in tokens or "pv" not in tokens:
                continue
            index = int(tokens[tokens.index("multipv") + 1])
            loc = tokens.index("score")
            unit, score = tokens[loc+1:loc+3]
            pv = [code_uci(m) for m in tokens[tokens.index("pv")+1:]]
            scores[index] = dict(move=pv[0], value=int(score), unit=unit, pv=pv,
                                 historyRisk=history_risk(position, pv))
    if set(scores) != set(range(1, len(moves)+1)) or {s["move"] for s in scores.values()} != set(moves):
        raise ValueError(f"incomplete MultiPV candidate set for {position['id']}")
    return [scores[i] for i in sorted(scores)]


def review(engine, teacher, parent, depth):
    root = {**parent, "quietPlies":len(parent["reversible"]["moves"])}
    candidates = legal(engine, root)
    sample = search(engine, root, mode="deep", depth=7,
                    label="ordering-"+root["id"], experiment="ordering-review")["workers"][0]["orderingSample"]
    if not sample or sample["ply"] != 1:
        raise ValueError("expected one reply-position sample")
    matches = [code for code in candidates if play(root["board"], root["turn"], *map(int,code))[:2]
               == (sample["board"], sample["sideToMove"])]
    if len(matches) != 1:
        raise ValueError("sample has no unique legal root prefix")
    move, = matches
    board, turn, capture = play(root["board"], root["turn"], *map(int,move))
    h = root["reversible"]
    suffix = dict(origin=board, first=turn, moves=[]) if capture else {**h, "moves":[*h["moves"],move]}
    child = dict(id=root["id"]+"/"+move, board=board, turn=turn, reversible=suffix, quietPlies=len(suffix["moves"]))
    moves = legal(engine, child)
    if set(moves) != {s["move"] for s in sample["moves"]}:
        raise ValueError("sampled move list differs from legal reply list")
    oracle = reference(teacher, child, moves, depth)
    oracle_by_move = {s["move"]:(rank,s) for rank,s in enumerate(oracle,1)}
    ordered = []
    for item in sample["moves"]:
        rank, ref = oracle_by_move[item["move"]]
        ordered.append({**item, "referenceRank":rank, "referenceUnit":ref["unit"],
                        "referenceScore":ref["value"], "referenceHistoryRisk":ref["historyRisk"]})
    tied = [s["move"] for s in oracle if (s["unit"],s["value"])==(oracle[0]["unit"],oracle[0]["value"])]
    return dict(rootId=root["id"], category=root["category"], rootMove=move, board=board, turn=turn,
                reversible=suffix, sampleDepth=sample["depth"], moves=ordered, reference=oracle,
                referenceBestMoves=tied,
                earliestReferenceBestRank=min(s["searchOrderingRank"] for s in ordered if s["move"] in tied))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine",required=True,type=Path)
    parser.add_argument("--teacher",required=True,type=Path)
    parser.add_argument("--out",required=True,type=Path)
    parser.add_argument("--depth",type=int,default=8)
    parser.add_argument("--affinity",type=lambda s:int(s,0),default=0)
    args=parser.parse_args()
    affinity(args.affinity)
    positions=json.loads(SUITE.read_text(encoding="utf8"))["positions"]
    cases=[next(r for r in positions if r["category"]==category) for category in ("tactical","cannon")]
    results=[review(args.engine,args.teacher,row,args.depth) for row in cases]
    report=dict(engineSha256=sha(args.engine),teacherSha256=sha(args.teacher),network=NETWORK,
                suiteSha256=sha(SUITE),referenceDepth=args.depth,roots=results,
                method="First tactical/cannon roots in frozen suite; first available ply-1 Deep sample. "
                       "Fresh one-thread Fairy engine, 4 MiB TT, every legal move in one MultiPV search. "
                       "Ranks within tied reference scores depend on tie-breaking; sample search scores "
                       "can be window bounds. Root-to-sample reversible history is reconstructed exactly.")
    args.out.write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    for r in results:
        print(r["rootId"], r["rootMove"], len(r["moves"]), "reference best at",r["earliestReferenceBestRank"],
              "reduced moves",sum((s["reduction"] or 0)>0 for s in r["moves"]))


if __name__ == "__main__":
    main()
