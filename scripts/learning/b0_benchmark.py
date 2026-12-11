"""Run cold-process Xiangqi search diagnostics on a frozen set of positions."""
import argparse
from collections import defaultdict
import ctypes
import gzip
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sysconfig
import uuid


SUITE = Path(__file__).with_name("b0-positions.json")
SWITCHES = {
    "both": [], "no-lmr": ["--lmr", "0"], "no-pvs": ["--pvs", "0"],
    "neither": ["--lmr", "0", "--pvs", "0"], "no-nmp": ["--nmp", "0"],
    "no-tt": ["--tt", "0"], "no-aspiration": ["--no-aspiration"],
}
FACTORIAL = ("both", "no-lmr", "no-pvs", "neither")
NETWORK = "xiangqi-83f16c17fe26.nnue"
TEACHER_NODES = 65536


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def affinity(mask):
    if not mask:
        return
    if os.name == "nt":
        dll = ctypes.WinDLL("kernel32", use_last_error=True)
        dll.GetCurrentProcess.restype = ctypes.c_void_p
        handle = ctypes.c_void_p(dll.GetCurrentProcess())
        if not dll.SetProcessAffinityMask(handle, ctypes.c_size_t(mask)):
            raise ctypes.WinError(ctypes.get_last_error())
    else:
        os.sched_setaffinity(0, {bit for bit in range(mask.bit_length()) if mask & (1 << bit)})


def read_json(path):
    return json.loads(path.read_text(encoding="utf8"), parse_constant=reject_nonfinite)


def reject_nonfinite(value):
    raise ValueError(f"non-finite value in JSON: {value}")


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + "\n", encoding="utf8")


def hardware():
    name = platform.processor()
    if os.name == "nt":
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
            name = winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    return dict(machine=platform.machine() or sysconfig.get_platform(), processor=name,
                logicalProcessors=os.cpu_count(), os=platform.platform())


def rotate(seq, i):
    n = i % len(seq)
    return [*seq[n:], *seq[:n]]


def spaced(positions, count):
    groups = defaultdict(list)
    for row in positions:
        groups[row["category"]].append(row)
    return [group[i * (len(group)-1) // max(count-1, 1)]
            for group in groups.values() for i in range(min(count, len(group)))]


def search(engine, row, *, depth=6, nodes=0, ms=0, threads=1, arm="both", mode="off",
           label="", experiment="", graph=False, bans=(), nnue=None):
    # All modes get a fresh TT and the same legal/repetition context.
    args = [str(engine), "search", row["board"], row["turn"], str(depth), str(ms), str(threads)]
    if nnue:
        args.extend(["--nnue", str(nnue)])
    if not graph:
        args.extend(["--no-root-graph", "--no-exchange-probe"])
    if not ms:
        args.append("--fixed-depth")
    if nodes:
        args.extend(["--nodes", str(nodes)])
    h = row.get("reversible")
    if h:
        args.extend(["--reversible", ",".join((h["origin"], h["first"], "".join(h["moves"]) or "-"))])
    args.extend(SWITCHES[arm])
    for move in bans:
        args.extend(["--ban", move])
    if mode != "off":
        args.extend(["--diagnostics", mode, "--experiment-id", experiment,
                     "--run-id", label, "--position-id", row["id"]])
    env = {**os.environ, "CHESS_CPP_STABLE_ROOT":"1", "CHESS_CPP_SKIP_ROOT_GRAPH":"0"}
    proc = subprocess.run(args, capture_output=True, text=True, check=True, timeout=180, env=env)
    if mode == "off":
        parts = proc.stdout.split()
        info = dict(zip(parts[::2], parts[1::2], strict=True))
        return {"bestMove":info["bestmove"], "score":int(info["score"]), "nodes":int(info["nodes"]),
                "completedDepth":int(info["depth"]), "elapsedMs":int(info["ms"]),
                "proven":bool(int(info["proven"])) if "proven" in info else None}
    report = json.loads(proc.stdout, parse_constant=reject_nonfinite)
    if report["schemaVersion"] != 1 or report["result"]["nodes"] < 0:
        raise ValueError("unexpected diagnostic report")
    return report


def signature(result):
    return tuple(result[k] for k in ("bestMove", "score", "nodes", "completedDepth", "proven"))


class Experiment:
    def __init__(self, args, positions, experiment):
        self.args = args
        self.positions = positions
        self.experiment = experiment

    def run(self, stream, part, row, repeat=0, arm="both", mode="off", version="candidate", **opts):
        label = (f"{part}-{row['id']}-{arm}-{mode}-{version}-{repeat}"
                 f"-d{opts.get('depth',6)}-t{opts.get('threads',1)}-ms{opts.get('ms',0)}")
        exe = self.args.baseline if version == "baseline" else self.args.engine
        output = search(exe, row, arm=arm, mode=mode, label=label, experiment=self.experiment, **opts)
        result = output if mode == "off" else output["result"]
        record = dict(part=part, id=row["id"], repeat=repeat, arm=arm, mode=mode,
                      version=version, options=opts, result=result)
        if mode != "off":
            record["diagnostics"] = output
        stream.write(json.dumps(record, ensure_ascii=False, allow_nan=False, separators=(",",":"))+"\n")
        return result

    def overhead(self, stream):
        # Longer searches reduce clock quantization. Each round uses the same 14 roots.
        # Keep a full result in each mode for parity and the measured engine-internal time.
        modes = [("baseline","off"), ("candidate","off"), ("candidate","lite"), ("candidate","deep")]
        rows = spaced(self.positions, 2)
        for version, mode in modes:
            exe = self.args.baseline if version=="baseline" else self.args.engine
            search(exe,rows[0],depth=7,mode=mode,label="warmup-"+mode,experiment=self.experiment)
        for i in range(7):
            for j, row in enumerate(rows):
                signatures = set()
                for version, mode in rotate(modes, i+j):
                    res = self.run(stream, "overhead", row, i, mode=mode, version=version, depth=7)
                    signatures.add(signature(res))
                if len(signatures) != 1:
                    raise ValueError(f"fixed-depth search differs on {row['id']}: {signatures}")
            print(f"overhead {i+1}/7", flush=True)

    def matrix(self, stream):
        # Deep is sampled once per selected root. Regular timings always use off.
        for i in range(5):
            for j, row in enumerate(self.positions):
                for arm in rotate(list(SWITCHES), i+j):
                    original = self.run(stream,"matrix",row,i,arm=arm,depth=6)
                    if i == 0:
                        lite = self.run(stream,"matrix",row,i,arm=arm,mode="lite",depth=6)
                        if signature(original) != signature(lite):
                            raise ValueError(f"instrumentation changed {row['id']}/{arm}")
                        if arm == "both":
                            deep = self.run(stream,"matrix",row,i,mode="deep",depth=6)
                            if signature(deep)!=signature(original) or deep["pv"]!=lite["pv"]:
                                raise ValueError(f"deep trace changed {row['id']}")
            print(f"matrix {i+1}/5", flush=True)

    def budgets(self, stream):
        for j, row in enumerate(self.positions):
            for arm in rotate(FACTORIAL, j):
                result = self.run(stream,"budget",row,arm=arm,depth=32,nodes=60000,mode="lite")
                if result["nodes"] > 60000:
                    raise ValueError(f"node budget exceeded: {row['id']}/{arm}")
                off = self.run(stream,"budget",row,arm=arm,depth=32,nodes=60000)
                if signature(off) != signature(result):
                    raise ValueError("fixed-node parity")
        for row in spaced(self.positions, 1):
            for n in (1, 2):
                mask = self.args.affinity
                affinity(mask if n > 1 else mask & -mask)
                for mode in ("off","lite","deep"):
                    self.run(stream,"workers",row,mode=mode,depth=7,threads=n)
        affinity(self.args.affinity & -self.args.affinity)
        # In the main matrices the root graph is explicitly disabled to isolate search.
        game = next(r for r in self.positions if r["id"] == "double-rook-mate")
        for mode in ("off","lite","deep"):
            self.run(stream,"graph",game,mode=mode,depth=32,ms=200,graph=True)

    def timed(self, stream):
        reps = 10
        # 200 ms interaction across all seven categories. The four other budgets use
        # one opening, one middlegame and one endgame with ordinary production search.
        rows = spaced(self.positions, 1)
        for i in range(reps):
            for j,row in enumerate(rows):
                for arm in rotate(FACTORIAL, i+j):
                    for threads in rotate((1, 2), i+j):
                        mask = self.args.affinity
                        affinity(mask if threads==2 else mask & -mask)
                        self.run(stream,"timed",row,i,arm=arm,depth=32,ms=200,threads=threads)
                affinity(self.args.affinity & -self.args.affinity)
                if row["category"] in ("opening","middlegame","rook-horse"):
                    for ms in rotate([50,100,500,1000], i+j):
                        self.run(stream,"timed",row,i,depth=32,ms=ms)
            print(f"timed {i+1}/{reps}", flush=True)


def records(folder, names):
    for name in names:
        with gzip.open(folder/(name+".jsonl.gz"), "rt", encoding="utf8") as stream:
            for line in stream:
                yield json.loads(line, parse_constant=reject_nonfinite)


def adjudicate(args, positions):
    from nnue_decision_pairs import new_teacher, search_lines, position_command
    from nnue_decisions import move_uci, teacher_line, history_risk, code_uci
    rows = {r["id"]:r for r in positions}
    moves = defaultdict(set)
    for rec in records(args.out, ("matrix","budgets","timed")):
        if rec["mode"] == "off" and rec["part"] in ("matrix","budget","timed"):
            moves[rec["id"]].add(rec["result"]["bestMove"])
    ranks = {}
    for cat in ("tactical", "cannon"):
        pos = next(r for r in positions if r["category"] == cat)
        legal = subprocess.check_output([str(args.engine),"legal",pos["board"],pos["turn"]],text=True).split()
        entries = {}
        for m in legal:
            result = search(args.engine, pos, depth=7, bans=[other for other in legal if other != m])
            if result["bestMove"] == m:  # A history prohibition can remove a geometrically legal move.
                entries[m] = result["score"]
                moves[pos["id"]].add(m)
        ranks[pos["id"]] = entries
    judge, ranking = {}, {}
    for i, (key, choices) in enumerate(moves.items(), 1):
        row = rows[key]
        history = row.get("reversible", {"origin":row["board"],"first":row["turn"],"moves":[]})
        scored = {}
        for move in sorted(choices - {"none"}):
            forced = move_uci(move)
            with new_teacher(args.teacher,1,NETWORK) as proc:
                lines = search_lines(proc, position_command({"reversible":history})+
                                     f"\ngo nodes {TEACHER_NODES} searchmoves {forced}", NETWORK)
            result = teacher_line(lines,TEACHER_NODES,forced)
            if "unusable" not in result:
                reason = history_risk(dict(row,reversible=history,quietPlies=len(history["moves"])),result["pv"])
                if reason:
                    result["unusable"] = reason
            scored[move] = result
        judge[key] = scored
        if key in ranks:
            # Give every legal root move the same window and depth; MultiPV=all
            # prevents the usual root alpha bound from masquerading as an exact rank.
            n = len(ranks[key])
            with new_teacher(args.teacher,n,NETWORK) as proc:
                lines = search_lines(proc, position_command({"reversible":history})+
                                     "\ngo depth 7", NETWORK)
            completed = {}
            for line in lines:
                words = line.split()
                if words[:3]!=["info","depth","7"] or "multipv" not in words or "pv" not in words:
                    continue
                if "lowerbound" in words or "upperbound" in words:
                    continue
                index = int(words[words.index("multipv")+1])
                completed[index] = code_uci(words[words.index("pv")+1])
            if (set(completed) != set(range(1,n+1)) or
                    set(completed.values()) != set(ranks[key])):
                raise ValueError(f"incomplete exact full-window candidate set {key}")
            ranking[key] = [completed[i] for i in range(1,n+1)]
        if i%8 == 0:
            print(f"reference {i}/{len(moves)}", flush=True)
    return {"teacherSha256":sha(args.teacher), "network":NETWORK, "nodesPerForcedMove":TEACHER_NODES,
            "hashMiB":4, "threads":1, "forcedScores":judge, "candidateSearchDepth7":ranks,
            "multiPvDepth7TeacherOrder":ranking}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("overhead","matrix","budgets","timed","judge","report","all"))
    parser.add_argument("--engine",type=Path)
    parser.add_argument("--baseline",type=Path)
    parser.add_argument("--teacher",type=Path)
    parser.add_argument("--suite",type=Path,default=SUITE)
    parser.add_argument("--out",required=True,type=Path)
    parser.add_argument("--affinity",type=lambda s:int(s,0),default=0)
    args = parser.parse_args()
    positions = read_json(args.suite)["positions"]
    if len({r["id"] for r in positions}) != len(positions):
        parser.error("duplicate position id")
    manifest = args.out/"manifest.json"
    if args.stage == "report":
        if not manifest.is_file() or read_json(manifest)["suiteSha256"] != sha(args.suite):
            parser.error("provide the recorded result directory and its matching position suite")
        from b0_report import render
        render(args.out, positions)
        return
    if not args.engine or not args.baseline:
        parser.error("--engine and --baseline are required for live searches")
    args.out.mkdir(exist_ok=True,parents=True)
    ids = dict(binarySha256=sha(args.engine), baselineSha256=sha(args.baseline), suiteSha256=sha(args.suite))
    if manifest.exists():
        meta = read_json(manifest)
        if any(meta[k] != v for k,v in ids.items()) or meta["affinity"]!=args.affinity:
            parser.error("manifest inputs changed; choose another output directory")
    else:
        commit = subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()
        meta = dict(ids, experimentId="b0-"+uuid.uuid4().hex, commit=commit, affinity=args.affinity, **hardware())
        write_json(manifest,meta)
    affinity(args.affinity & -args.affinity)
    experiment = Experiment(args,positions,meta["experimentId"])
    stages = ["overhead","matrix","budgets","timed","judge","report"] if args.stage=="all" else [args.stage]
    for stage in stages:
        if stage == "report":
            from b0_report import render
            render(args.out,positions)
            continue
        if stage == "judge":
            if not args.teacher:
                parser.error("--teacher is required to adjudicate decisions")
            write_json(args.out/"reference.json",adjudicate(args,positions))
            continue
        temp = args.out/(stage+".partial.gz")
        with gzip.open(temp,"wt",encoding="utf8",compresslevel=3) as stream:
            getattr(experiment,stage)(stream)
        temp.replace(args.out/(stage+".jsonl.gz"))


if __name__ == "__main__":
    main()
