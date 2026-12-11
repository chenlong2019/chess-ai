"""Run the 72 frozen, paired 1-second games; resume existing arena checkpoints."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess

import psutil


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
ARENA = ROOT / "scripts/learning/arena.mjs"
PROTOCOL = json.loads((HERE / "protocol.json").read_bytes())


def write_once(path, data):
    if path.exists():
        assert json.loads(path.read_bytes()) == data, f"Unexpected existing {path}"
    else:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def run_lane(starts, builds):
    for start in starts:
        first = start["firstRed"]
        second = "candidate" if first == "baseline" else "baseline"
        p = HERE / f"pair-{start['pair']:02}"
        p.mkdir(exist_ok=True)
        opening = dict(id=start["id"], group=start["sourceId"], board=start["rootBoard"],
                       phase=start["phase"], turn=start["rootTurn"], moves=start["prefixMoves"])
        seats = {k: {"name": v, "weights": None, "engine": builds[v]["path"]} for k,v in zip(("a", "b"),(first, second))}
        plan = dict(version=3, search=PROTOCOL["search"], players=seats, maxPlies=PROTOCOL["maxPlies"],
                    engine=builds["baseline"]["path"], output=str(p/"games"), pairs=[{"id":start["id"], "opening":opening}],
                    resume=True, concurrency=1)
        path = p / "plan.json"
        write_once(path, plan)
        log = p / "worker.log"
        with log.open("a", encoding="utf8") as out:
            proc = subprocess.Popen(["node", ARENA, "--plan", path], cwd=ROOT,
                                    env={**os.environ, **PROTOCOL["env"]}, stdout=out,
                                    stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
            process = psutil.Process(proc.pid)
            process.cpu_affinity([start["core"]])
            assert process.cpu_affinity() == [start["core"]]
            code = proc.wait()
            if code:
                raise RuntimeError(f"{p.name} failed with code {code}, see {log}")
        print(p.name, "completed", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    assert sha256(ARENA.read_bytes()).hexdigest() == PROTOCOL["arenaSha256"]
    builds = {k: {"path":str(v.resolve()), "sha256":sha256(v.read_bytes()).hexdigest()} for k,v in vars(args).items()}
    assert builds["baseline"]["sha256"] != builds["candidate"]["sha256"]
    write_once(HERE / "builds.json", builds)
    lanes = {}
    for r in PROTOCOL["starts"]:
        lanes.setdefault(r["core"], []).append(r)
    print(f"Starting {len(lanes)} affinity-pinned lanes", flush=True)
    with ThreadPoolExecutor(len(lanes)) as pool:
        tasks = [pool.submit(run_lane, batch, builds) for batch in lanes.values()]
        for result in tasks:
            result.result()
