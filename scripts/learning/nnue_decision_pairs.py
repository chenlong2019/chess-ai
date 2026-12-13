"""Build parent-conditioned Xiangqi preferences from real, disjoint tournament sources."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import threading

from nnue_decision_positions import exclusions, parse_game, pick_positions
from nnue_decisions import code_uci, history, history_risk, move_uci
from nnue_teacher import fen, send, sha, until
from nnue_teacher_v2 import canonical, play
from openings import read_json
from run import league_lock, save


QUOTAS = {"endgame": 160, "opening": 120, "middlegame": 120}


def position_command(row):
    h = row["reversible"]
    command = "position fen " + fen(h["origin"], h["first"])
    return command + (" moves " + " ".join(map(move_uci, h["moves"])) if h["moves"] else "")


@contextmanager
def new_teacher(exe, pv, network=None, *, timeout=70):
    with subprocess.Popen([str(exe)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding="utf8", errors="replace") as proc:
        timer = threading.Timer(timeout, proc.kill)
        timer.start()
        try:
            send(proc, "uci")
            options = list(until(proc,"uciok"))
            if not any(l.startswith("option name UCI_Variant ") and " var xiangqi " in l+" " for l in options):
                raise ValueError("A large-board teacher with xiangqi support is required")
            if network and not any(l.startswith("option name Use NNUE type check") for l in options):
                raise ValueError("Teacher does not advertise Use NNUE")
            use_nnue = "true" if network else "false"
            send(proc, f"setoption name UCI_Variant value xiangqi\nsetoption name Use NNUE value {use_nnue}\n"
                       "setoption name Threads value 1\nsetoption name Hash value 4\n"
                       f"setoption name MultiPV value {pv}\nucinewgame\nisready")
            list(until(proc,"readyok"))
            yield proc
            send(proc,"quit")
            if proc.wait(timeout=5):
                raise RuntimeError("Teacher exited unsuccessfully")
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()


def search_lines(proc, command, network):
    send(proc, command)
    lines = list(until(proc, "bestmove"))
    if network and f"info string NNUE evaluation using {network} enabled" not in lines:
        raise ValueError(f"Teacher did not confirm activation of {network}")
    return lines


def candidates(exe, row, network=None):
    ranks = defaultdict(dict)
    with new_teacher(exe, 2, network) as proc:
        for line in search_lines(proc, position_command(row)+"\ngo depth 5", network):
            parts = line.split()
            if parts[:2] == ["info", "depth"] and "pv" in parts and "multipv" in parts and "score" in parts:
                if "upperbound" in parts or "lowerbound" in parts:
                    continue
                depth, idx = int(parts[2]), int(parts[parts.index("multipv")+1])
                ranks[depth][idx] = code_uci(parts[parts.index("pv")+1])
    complete = [d for d,pvs in ranks.items() if 1 in pvs and 2 in pvs]
    if not complete:
        return []
    best = ranks[max(complete)]
    return list(dict.fromkeys([best[1], best[2], row["playedMove"]]))


def child_state(row, move):
    board, turn, capture = play(row["board"],row["turn"],*map(int,move))
    h = row["reversible"]
    rev = ({"origin":board, "first":turn, "moves":[]} if capture else
           {**h, "moves":[*h["moves"],move]})
    return {"id":row["id"]+"-"+move,"board":board,"turn":turn,"move":move,
            "quietPlies":len(rev["moves"]),"reversible":rev}


def label_child(exe, row, budget, network=None):
    latest, mate = None, False
    best = None
    with new_teacher(exe, 1, network) as proc:
        for line in search_lines(proc, position_command(row)+f"\ngo nodes {budget}", network):
            parts = line.split()
            if parts[:1] == ["bestmove"]:
                if parts[1] in ("(none)", "0000"):
                    return None, "terminal"
                best = code_uci(parts[1])
            if parts[:2] != ["info", "depth"] or any(k not in parts for k in ("score","pv","nodes")):
                continue
            unit, value = parts[parts.index("score")+1:parts.index("score")+3]
            nodes = int(parts[parts.index("nodes")+1])
            mate = unit == "mate"
            if nodes < budget and not any(b in parts for b in ("upperbound", "lowerbound")):
                pv = [code_uci(m) for m in parts[parts.index("pv")+1:]]
                latest = (unit, int(value), int(parts[2]), nodes, pv)
    if not latest or mate or latest[0] != "cp":
        return None, "mateOrMissingExact"
    _,cp,depth,nodes,pv = latest
    if network and (not pv or pv[0] != best):
        return None, "bestmoveChangedAfterExactIteration"
    if history_risk(row,pv):
        return None, "historyRisk"
    return {k:row[k] for k in ("move","board","turn")} | {
        "teacherCpRed":cp if row["turn"]=="red" else -cp,"depth":depth,"nodes":nodes}, None


def label_parent(args, row, blocked, work):
    path = work/(row["id"]+".json")
    if path.exists():
        return read_json(path)
    choices, skips = [], Counter()
    moves = candidates(args.teacher,row,args.teacher_nnue)
    if len(moves)>=2:
        for move in moves:
            child = child_state(row,move)
            if canonical(child["board"],child["turn"]) in blocked:
                skips["excludedChild"] += 1
                continue
            if child["quietPlies"] >= 50 or max(history(child).values()) > 1:
                skips["ruleChild"] += 1
                continue
            score, reason = label_child(args.teacher,child,args.nodes,args.teacher_nnue)
            if reason:
                skips[reason] += 1
            else:
                choices.append(score)
    result = {k:row[k] for k in ("id","group","sourceId","board","turn","phase","ply","quietPlies","playedMove")}
    result.update({"choices":choices,"skips":dict(skips)})
    save(path,result)
    return result


def run(args):
    work = args.output.with_suffix(".teacher")
    with league_lock(work):
        diagnostic=read_json(args.root/"nnue-v3/decision-excluded-positions.json")
        blocked=exclusions(args.root) | {tuple(k) for k in diagnostic["positions"]}
        manifest=read_json(args.sources/"manifest.json")
        if {g["group"] for g in manifest["files"]} & set(diagnostic["groups"]):
            raise ValueError("Training and diagnosis use the same tournament")
        with ThreadPoolExecutor(max_workers=min(4,args.workers)) as pools:
            games=list(pools.map(lambda s:parse_game(s,args.sources,args.engine,include_played=True),manifest["files"]))
        rows = [r for rs,_,_ in games for r in rs if r["quietPlies"]<44 and max(history(r).values())==1]
        selected = pick_positions(rows,blocked,minimum_gap=5,quotas=QUOTAS)
        keys = sorted(blocked)
        config={"version":1,"teacherSha256":sha(args.teacher),"nodes":args.nodes,"selector":"MultiPV 2 depth 5 plus played move",
                "freshTeacherPerChild":True,"rulesEngineSha256":sha(args.engine),"sourceSha256":sha(args.sources/"manifest.json"),
                "parentIds":[r["id"] for r in selected],"excludedSha256":hashlib.sha256(json.dumps(keys).encode()).hexdigest(),
                "validatedSourceGames":sum(bool(rs) for rs,_,_ in games),"excludedClasses":len(blocked),
                "familyDevelopment":["ccpd-national-tournament","ccpd-silver-litchi"],"quotasBeforeFiltering":QUOTAS}
        if args.teacher_nnue:
            config["teacherNetwork"] = args.teacher_nnue
            config["requireMatchingFinalBestmove"] = True
        config_path=work/"config.json"
        if config_path.exists() and read_json(config_path)!=config:
            raise ValueError("Parent data, teacher or exclusions changed. Choose a new output path.")
        save(config_path,config)
        print("Selected",len(selected),"parents from",config["validatedSourceGames"],"complete records",flush=True)
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            complete=[]
            for r in pool.map(lambda r:label_parent(args,r,blocked,work), selected):
                complete.append(r)
                if len(complete)%80==0:
                    print("Annotated",len(complete),"/",len(selected),flush=True)
        usable=[r for r in complete if len(r["choices"])>=2]
        # Separate by whole tournament and prevent cross-split transpositions at parent or child.
        dev=set(config["familyDevelopment"])
        def position_keys(r):
            return {canonical(p["board"],p["turn"]) for p in (r,*r["choices"])}
        dev_keys=set().union(*(position_keys(r) for r in usable if r["group"] in dev))
        kept=[]
        for r in usable:
            if r["group"] not in dev and position_keys(r)&dev_keys: continue
            clean={k:v for k,v in r.items() if k!="skips"}
            clean["split"]="dev" if r["group"] in dev else "train"
            kept.append(clean)
        if len(kept)<250:raise ValueError(f"Only {len(kept)} usable parents")
        tmp=args.output.with_suffix(".jsonl.tmp")
        with tmp.open("w",encoding="utf8",newline="\n") as stream:
            for r in kept:stream.write(json.dumps(r)+"\n")
        tmp.replace(args.output)
        gaps=[abs(a["teacherCpRed"]-b["teacherCpRed"]) for r in kept for i,a in enumerate(r["choices"]) for b in r["choices"][i+1:]]
        depths=[m["depth"] for r in kept for m in r["choices"]]
        report={**config,"parents":len(kept),"crossSplitRemoved":len(usable)-len(kept),"children":len(depths),
                "phases":dict(Counter(r["phase"] for r in kept)),"families":dict(Counter(r["group"] for r in kept)),
                "sourceGamesUsed":len({r["sourceId"] for r in kept}),"splits":dict(Counter(r["split"] for r in kept)),
                "pairwiseGaps":{"count":len(gaps),"within50cp":sum(g<=50 for g in gaps),"atLeast150cp":sum(g>=150 for g in gaps)},
                "medianChildDepth":statistics.median(depths),"skipped":dict(sum((Counter(r["skips"]) for r in complete),Counter())),
                "datasetSha256":sha(args.output)}
        save(args.output.with_suffix(".metadata.json"),report)
        print("Usable parents",len(kept),"children",len(depths),"SHA256",report["datasetSha256"])


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root",type=Path,default=Path("play/learning"))
    p.add_argument("--sources",type=Path,default=Path("play/learning/nnue-v3/pairs-public-records"))
    p.add_argument("--teacher",type=Path,required=True);p.add_argument("--engine",type=Path,required=True)
    p.add_argument("--teacher-nnue", metavar="NETWORK", help="Enable Fairy NNUE and require the named active network in every search.")
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--nodes",type=int,default=65536);p.add_argument("--workers",type=int,default=8)
    args=p.parse_args()
    if not 1<=args.workers<=12 or args.nodes<65536:p.error("Expected 1-12 workers and at least 65536 nodes")
    run(args)
