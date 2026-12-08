"""Compare two evaluators' actual moves against independent parent-position Xiangqi UCI searches."""
import argparse
import json
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import copy
from pathlib import Path
import re
import statistics
import subprocess
import threading

from nnue_teacher import fen, send, sha, until
from nnue_teacher_v2 import play, uci_coords
from openings import read_json
from run import league_lock, save


MODELS = ("classical", "nnue")
HEAVY_CP = 150
MOVE = re.compile(r"[0-8][0-9][0-8][0-9]\Z")


def move_uci(code):
    if not MOVE.fullmatch(code):
        raise ValueError("Invalid project move: " + code)
    x, y, u, v = map(int, code)
    return f"{chr(97+x)}{10-y}{chr(97+u)}{10-v}"


def code_uci(token):
    return "".join(map(str, uci_coords(token)))


def history(row):
    """Replay the reversible suffix and verify both the supplied clock and board."""
    start = row["reversible"]
    board, turn = start["origin"], start["first"]
    counts = Counter({(board, turn): 1})
    for move in start["moves"]:
        if not MOVE.fullmatch(move):
            raise ValueError("Invalid reversible move")
        board, turn, capture = play(board, turn, *map(int, move))
        if capture:
            raise ValueError("Reversible suffix contains a capture")
        counts[board, turn] += 1
    if (board, turn, len(start["moves"])) != (row["board"], row["turn"], row["quietPlies"]):
        raise ValueError(f"Reversible history does not match {row['id']}")
    return counts


def search(args, row, name, depth, ms):
    h = row["reversible"]
    suffix = ",".join((h["origin"], h["first"], "".join(h["moves"]) or "-"))
    opts = ["--nnue", str(args.model)] if name == "nnue" else []
    output = subprocess.check_output([str(args.engine), "search", row["board"], row["turn"],
                                      str(depth), str(ms), "1", "--quiet-plies", str(row["quietPlies"]),
                                      "--reversible", suffix, *opts], text=True, timeout=ms/1000+25)
    tokens = output.split()
    fields = dict(zip(tokens[::2], tokens[1::2], strict=True))
    if not MOVE.fullmatch(fields["bestmove"]):
        raise ValueError(f"Unplayable benchmark root {row['id']}: {output}")
    return {"move": fields["bestmove"], **{k: int(fields[k]) for k in ("score", "depth", "nodes", "ms", "threads")}}


def engine_pair(args, row, index):
    history(row)
    order = MODELS if index % 2 == 0 else MODELS[::-1]
    cached = read_json(args.reuse/"search"/f"{index:04}.json") if args.reuse else None
    if cached and cached["id"] != row["id"]:
        raise ValueError("Different reference position at " + row["id"])
    choices = {n: cached["choices"][n] if cached and n == "classical" else search(args, row, n, 32, args.ms)
               for n in order}
    return {"order": list(order), "choices": choices, "classicalReused": bool(cached)}


def teacher_line(lines, nodes, forced=None):
    """Keep completed exact iterations, and require the reported best move to match their PV."""
    latest = None
    best = None
    for line in lines:
        fields = line.split()
        if fields[:1] == ["bestmove"]:
            best = fields[1]
            break
        if fields[:2] != ["info", "depth"] or "pv" not in fields or "score" not in fields or "nodes" not in fields:
            continue
        count = int(fields[fields.index("nodes")+1])
        if count >= nodes or "upperbound" in fields or "lowerbound" in fields:
            continue
        score_at = fields.index("score")+1
        unit = fields[score_at]
        pv = fields[fields.index("pv")+1:]
        if unit in ("cp", "mate") and pv and (forced is None or pv[0] == forced):
            latest = {"unit": unit, "value": int(fields[score_at+1]), "depth": int(fields[2]),
                      "nodes": count, "pv": [code_uci(token) for token in pv]}
    if not best or best in ("0000", "(none)"):
        return {"unusable": "noBestmove"}
    best_code = code_uci(best)
    if latest is None:
        return {"move": best_code, "unusable": "noExactCompletedIteration"}
    if (forced and best != forced) or latest["pv"][0] != best_code:
        return {**latest, "move": best_code, "unusable": "bestmoveChangedAfterExactIteration"}
    return {**latest, "move": best_code}


def history_risk(row, pv):
    counts = history(row)
    if max(counts.values()) > 1:
        return "repeatedPositionInRootHistory"
    board, turn, quiet = row["board"], row["turn"], row["quietPlies"]
    for code in pv:
        board, turn, captured = play(board, turn, *map(int, code))
        if captured:
            counts.clear()
            quiet = 0
        else:
            quiet += 1
        counts[board, turn] += 1
        if counts[board, turn] >= 3:
            return "threefoldOnTeacherPV"
        if quiet >= 60:
            return "60QuietPliesOnTeacherPV"
    return None


def referee(args, row, choices, prior=None, extras=()):
    # Each independent query starts a new game and fresh TT. All scores come from
    # the same parent and its side to move, even with a forced root candidate.
    h = row["reversible"]
    command = "position fen " + fen(h["origin"], h["first"])
    if h["moves"]:
        command += " moves " + " ".join(map(move_uci, h["moves"]))
    with subprocess.Popen([str(args.teacher)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding="utf-8", errors="replace") as proc:
        guard = threading.Timer(max(45, 4*args.nodes/5000), proc.kill)
        guard.start()
        try:
            send(proc, "uci")
            fields = list(until(proc, "uciok"))
            if not any(s.startswith("option name UCI_Variant ") and " var xiangqi " in s+" " for s in fields):
                raise ValueError("Teacher must support Xiangqi")
            send(proc, "setoption name UCI_Variant value xiangqi\nsetoption name Threads value 1\n"
                       "setoption name Hash value 16\nsetoption name Use NNUE value false")
            def query(code=None):
                send(proc, "ucinewgame\nisready")
                list(until(proc, "readyok"))
                forced = move_uci(code) if code else None
                extra = " searchmoves " + forced if forced else ""
                send(proc, command + f"\ngo nodes {args.nodes}" + extra)
                info = teacher_line(until(proc, "bestmove"), args.nodes, forced)
                if "unusable" not in info:
                    reason = history_risk(row, info["pv"])
                    if reason:
                        info["unusable"] = reason
                return info
            free = prior["free"] if prior else query()
            moves = {c["move"] for c in choices.values()} | set(extras)
            if "move" in free:
                moves.add(free["move"])
            forced = {code: prior["forced"][code] if prior and code in prior["forced"] else query(code)
                      for code in sorted(moves)}
            send(proc, "quit")
            proc.wait(timeout=8)
            if proc.returncode:
                raise RuntimeError("Teacher exited unsuccessfully")
        finally:
            guard.cancel()
            if proc.poll() is None:
                proc.kill()
    return {"free": free, "forced": forced}


def assess(choices, review):
    free, forced = review["free"], review["forced"]
    moves = {n: choices[n]["move"] for n in MODELS}
    out = {"disagreement": moves["classical"] != moves["nnue"]}
    pair = [forced[moves[n]] for n in MODELS]
    if "unusable" not in free and all("unusable" not in v for v in pair):
        out["teacherFirst"] = {n: m == free["move"] for n, m in moves.items()}
    if any("unusable" in v for v in pair):
        out["pairState"] = "unusable"
    elif any(v["unit"] == "mate" for v in pair):
        out["pairState"] = "mate"
        # Both won/lost mates remain in the same outcome class, irrespective of distance.
        outcomes = [0 if r["unit"] == "cp" else (1 if r["value"] > 0 else -1) for r in pair]
        out["mateOutcomePreference"] = ("tie" if outcomes[1] == outcomes[0] else
                                        "nnue" if outcomes[1] > outcomes[0] else "classical")
    else:
        out["pairState"] = "cp"
        out["nnueMinusClassicalCp"] = pair[1]["value"] - pair[0]["value"]
    if "unusable" not in free and all("unusable" not in v and v["unit"] == "cp" for v in forced.values()):
        # Separate forced searches give siblings equal node budgets. The unrestricted
        # search can miss one of the engines' stronger candidates, so include it too.
        best = max(v["value"] for v in forced.values())
        if free["unit"] == "cp":
            out["lossToBestReviewedCp"] = {n: best-forced[m]["value"] for n, m in moves.items()}
    return out


def diagnostics(args, row, choices):
    moves = list(dict.fromkeys(choices[n]["move"] for n in MODELS))
    children = [play(row["board"], row["turn"], *map(int, m)) for m in moves]
    lines = subprocess.check_output([str(args.engine), "nnue-features", "--nnue", str(args.model)], text=True,
                                   input="".join(f"{b} {t}\n" for b,t,_ in children), timeout=12).splitlines()
    parent_sign = 1 if row["turn"] == "red" else -1
    static = {}
    for m, line in zip(moves, lines, strict=True):
        _, old, new = map(int,line.split())
        static[m] = {"classical": parent_sign*old, "nnue": parent_sign*new}
    shallow = {n: search(args,row,n,4,min(args.ms,2000)) for n in MODELS}
    return {"childStaticParentView": static, "depthFourSearch": shallow}


def check_severe(args, row, choices, review, prior, extras=()):
    verdict = assess(choices, review)
    if (not verdict["disagreement"] or
            (verdict["pairState"] != "mate" and abs(verdict.get("nnueMinusClassicalCp",0)) < HEAVY_CP
             and max(verdict.get("lossToBestReviewedCp",{}).values(),default=0) < HEAVY_CP)):
        return None
    deeper = copy(args)
    deeper.nodes *= 2
    repeated = referee(deeper,row,choices,prior,extras)
    return {"teacherNodes":deeper.nodes,"teacher":repeated,"decision":assess(choices,repeated)}


def teacher_preference(gap):
    return "nnue" if gap > 0 else "classical" if gap < 0 else "tie"


def stats(items):
    decisions = [x["decision"] for x in items]
    disputed = [x for x in decisions if x["disagreement"]]
    comparable = [x for x in disputed if x["pairState"] == "cp"]
    first = [x for x in disputed if "teacherFirst" in x]
    losses = [x["lossToBestReviewedCp"] for x in decisions if "lossToBestReviewedCp" in x]
    gaps = [x["nnueMinusClassicalCp"] for x in comparable]
    return {"positions":len(items), "agreements":len(items)-len(disputed), "disagreements":len(disputed),
            "teacherFirstOnDisagreements":{"denominator":len(first),
                **{n:sum(d["teacherFirst"][n] for d in first) for n in MODELS}},
            "disagreementCpCount":len(gaps), "pairCpPreference":dict(Counter(teacher_preference(g) for g in gaps)),
            "meanNnueMinusClassicalCp":statistics.mean(gaps) if gaps else None,
            "medianNnueMinusClassicalCp":statistics.median(gaps) if gaps else None,
            "mateDisagreements":dict(Counter(x["mateOutcomePreference"] for x in disputed if x["pairState"]=="mate")),
            "unusableDisagreements":sum(x["pairState"]=="unusable" for x in disputed),
            "heavyCp":{"denominator":len(losses), **{n:sum(r[n]>=HEAVY_CP for r in losses) for n in MODELS}},
            "heavyCpRate":{n:sum(r[n]>=HEAVY_CP for r in losses)/len(losses) if losses else None for n in MODELS},
            "meanLossToBestReviewedCp":{n:statistics.mean(v[n] for v in losses) if losses else None for n in MODELS}}


def sample_pgn(path, item, move, pv):
    row = item["position"]
    parts = [f'[Event "{row["id"]} {move}"]', '[Game "Chinese Chess"]', '[Format "ICCS"]',
             '[Result "*"]', '[SetUp "1"]', f'[FEN "{fen(row["board"],row["turn"])}"]', ""]
    tokens = []
    for i, code in enumerate(pv):
        half = i + (row["turn"]=="black")
        if half % 2 == 0:
            tokens.append(f"{half//2+1}.")
        elif i == 0:
            tokens.append("1...")
        x,y,u,v=map(int,code)
        tokens.append(f"{chr(65+x)}{9-y}-{chr(65+u)}{9-v}")
    path.write_text("\n".join(parts) + "\n" + " ".join([*tokens,"*"])+"\n", encoding="utf-8")


def disagreement_evidence(items):
    """Compare observable rankings; neither a static sign nor a shallow flip proves causality."""
    static_alignment = {n: Counter() for n in MODELS}
    deep_flip = Counter()
    classified = 0
    rechecks = []
    for item in items:
        decision = item["decision"]
        if not decision["disagreement"]:
            continue
        choices = item["search"]["choices"]
        diag = item["diagnostics"]
        for name in MODELS:
            deep_flip[name] += diag["depthFourSearch"][name]["move"] != choices[name]["move"]
        gap = decision.get("nnueMinusClassicalCp",0)
        if gap:
            better = teacher_preference(gap)
            cls, nnue = (diag["childStaticParentView"][choices[n]["move"]] for n in MODELS)
            for n in MODELS:
                s = teacher_preference(nnue[n]-cls[n])
                static_alignment[n]["tie" if s=="tie" else "aligned" if s==better else "opposed"] += 1
            classified += 1
        if item["severeRecheck"]:
            d = item["severeRecheck"]["decision"]
            rechecks.append({"id":item["id"], "initialState":decision["pairState"], "recheckState":d["pairState"],
                             "initialGapCp":decision.get("nnueMinusClassicalCp"),"recheckGapCp":d.get("nnueMinusClassicalCp"),
                             "recheckMatePreference":d.get("mateOutcomePreference")})
    return {"nonzeroCpPairCount":classified,"staticPairRankingVsTeacher":static_alignment,
            "changedChoiceFromDepthFourToTimedOnDisagreements":deep_flip,"higherNodeRechecks":rechecks}


def matched_loss(choices, reference_move, audit):
    """Score all three agents against exactly the same eligible forced candidate set."""
    if "unusable" in audit["free"] or audit["free"]["unit"] != "cp":
        return None
    forced = audit["forced"]
    if not all(v.get("unit")=="cp" and "unusable" not in v for v in forced.values()):
        return None
    best = max(q["value"] for q in forced.values())
    moves = {"classical":choices["classical"]["move"],"previousNnue":reference_move,"currentNnue":choices["nnue"]["move"]}
    return {n:best-forced[m]["value"] for n,m in moves.items()}


def common_stats(items):
    common = [(i["id"],i["commonPoolComparison"]["lossCp"]) for i in items if i["commonPoolComparison"]["lossCp"] is not None]
    improved = [key for key,loss in common if loss["previousNnue"]>=HEAVY_CP>loss["currentNnue"]]
    worse = [key for key,loss in common if loss["currentNnue"]>=HEAVY_CP>loss["previousNnue"]]
    names = ("classical","previousNnue","currentNnue")
    return {"cpDenominator":len(common),"excluded":len(items)-len(common),
            "heavy":{n:sum(loss[n]>=HEAVY_CP for _,loss in common) for n in names},
            "meanLossCp":{n:statistics.mean(loss[n] for _,loss in common) if common else None for n in names},
            "resolvedPreviousHeavy":improved,"newHeavy":worse,"netHeavyChange":len(worse)-len(improved)}


def judge_and_report(args, rows, engines, config):
    def judge(_, row, index):
        choices = engines[index]["choices"]
        prior = read_json(args.reuse/"judged"/f"{index:04}.json") if args.reuse else {}
        extras = []
        if args.reuse:
            old = read_json(args.reuse/"search"/f"{index:04}.json")
            extras.append(old["choices"]["nnue"]["move"])
        audit = referee(args, row, choices, prior.get("teacher"), extras)
        decision = assess(choices, audit)
        evidence = diagnostics(args,row,choices) if decision["disagreement"] else None
        deeper = check_severe(args,row,choices,audit,(prior.get("severeRecheck") or {}).get("teacher"),extras)
        result = {"teacher":audit,"decision":decision,"diagnostics":evidence,"severeRecheck":deeper}
        if extras:
            result["commonPoolComparison"] = {"previousNnueMove":extras[0],"lossCp":matched_loss(choices,extras[0],audit)}
        return result
    audits = batch(args, rows, "judged", judge)
    items = [{"position":r,"search":e,**a} for r,e,a in zip(rows,engines,audits,strict=True)]
    raw = args.out/"positions.jsonl"
    with raw.open("w", encoding="utf-8") as stream:
        for item in items:
            stream.write(json.dumps(item, ensure_ascii=False, allow_nan=False)+"\n")
    report = {**config,"positionsSha256":sha(raw),"scorePerspective":"parent side to move",
              "lossDefinition":"max equally forced score among free teacher choice and both engine choices minus chosen forced score. Ordinary cp only. Mate, repeated root history, third repetition or 60 quiet plies on a scored PV excluded from this loss.",
              "overall":stats(items),"evidence":disagreement_evidence(items),"groupings":{}}
    for field in ("phase","group","sourceId"):
        groups = sorted({r[field] for r in rows})
        report["groupings"][field] = {g:stats([x for x in items if x["position"][field]==g]) for g in groups}
    if args.reuse:
        report["commonPoolComparison"] = common_stats(items)
        report["commonPoolByPhase"] = {phase:common_stats([r for r in items if r["position"]["phase"]==phase])
                                       for phase in report["groupings"]["phase"]}
    candidates = sorted((x for x in items if x["decision"]["disagreement"] and x["decision"]["pairState"]=="cp"),
                        key=lambda x:x["decision"]["nnueMinusClassicalCp"])
    examples = list({x["id"]:x for x in [*candidates[:2],*candidates[-2:]]}.values())
    folder=args.out/"examples"
    folder.mkdir(exist_ok=True)
    report["examples"]=[]
    for i, item in enumerate(examples,1):
        files = {}
        for n in MODELS:
            move=item["search"]["choices"][n]["move"]
            name=f"example-{i}-{n}.pgn"
            sample_pgn(folder/name,item,move,item["teacher"]["forced"][move]["pv"])
            files[n]="examples/"+name
        report["examples"].append({"id":item["id"],"nnueMinusClassicalCp":item["decision"]["nnueMinusClassicalCp"],"pgn":files})
    save(args.out/"report.json",report)
    print(json.dumps(report["overall"],ensure_ascii=False),flush=True)


def batch(args, rows, stage, work):
    folder = args.out/stage
    folder.mkdir(exist_ok=True)
    def one(item):
        index, row = item
        path = folder/f"{index:04}.json"
        if not path.exists():
            save(path, {"id": row["id"], **work(args, row, index)})
        cached = read_json(path)
        if cached["id"] != row["id"]:
            raise ValueError("Mismatched cached row " + str(path))
        return cached
    result = [None]*len(rows)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        pending = {pool.submit(one, item): item[0] for item in enumerate(rows)}
        for done, job in enumerate(as_completed(pending), 1):
            result[pending[job]] = job.result()
            if done % 10 == 0 or done == len(rows):
                print(f"{stage}: {done}/{len(rows)}", flush=True)
    return result


def arguments():
    p = argparse.ArgumentParser(description=__doc__)
    for key in ("positions", "engine", "model", "teacher", "out"):
        p.add_argument("--"+key, type=Path, required=True)
    p.add_argument("--ms", type=int, default=5000)
    p.add_argument("--nodes", type=int, default=65536)
    p.add_argument("--workers", type=int, default=8)
    p.add_argument("--reuse", type=Path, help="Previous completed benchmark: reuse the frozen classical search and identical teacher queries.")
    p.add_argument("--stage", choices=("search","all"), default="all")
    args=p.parse_args()
    if min(args.ms, args.workers) < 1 or args.nodes < 65536:
        p.error("Positive time/workers and at least 65536 teacher nodes are required.")
    return args


def run(args):
    rows = read_json(args.positions)["positions"]
    if not rows or len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Expected uniquely identified nonempty positions")
    args.out.mkdir(parents=True, exist_ok=True)
    config = {"version": 1, "inputs": {key: sha(getattr(args,key)) for key in ("positions","engine","model","teacher")},
              "engineMs": args.ms, "teacherNodes": args.nodes, "threads": 1, "heavyCp": HEAVY_CP}
    if args.reuse:
        older=read_json(args.reuse/"manifest.json")
        if (any(older.get(k)!=config[k] for k in ("version","engineMs","teacherNodes","threads","heavyCp"))
                or any(older["inputs"][k]!=config["inputs"][k] for k in ("positions","engine","teacher"))):
            raise ValueError("Reference search/teacher inputs or budgets differ")
        config["reuseReportSha256"]=sha(args.reuse/"report.json")
    manifest = args.out/"manifest.json"
    if manifest.exists() and read_json(manifest) != config:
        raise ValueError("Inputs or budget changed. Use a fresh output directory.")
    if not manifest.exists():
        save(manifest, config)
    engines = batch(args, rows, "search", engine_pair)
    if args.stage == "search":
        return
    judge_and_report(args, rows, engines, config)


if __name__ == "__main__":
    options = arguments()
    with league_lock(options.out):
        run(options)
