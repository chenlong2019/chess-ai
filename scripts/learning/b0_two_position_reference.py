"""Recheck the two B0 ordering examples with the original independent NNUE engine."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from b0_benchmark import NETWORK, SUITE, read_json, sha, write_json
from b0_ordering_review import legal, reference
from nnue_decision_pairs import child_state, new_teacher, position_command, search_lines
from nnue_decisions import history_risk, move_uci, teacher_line


TACTICAL = "0af3d82b636b07c386e328183fcfe5604aec9fedb245ac29c53f8a76326f535c-p38"
CANNON = "01e6a27a129f2117d0293286a0481c39fe65280895b0b00f0be07e73af66ba7b-p44"
B0 = Path("play/benchmarks/search-diagnostics-b0-2026-12-11")
BUDGETS = (1_000_000, 4_000_000, 12_000_000)
DEPTHS = (10, 12)


def node_search(teacher, position, nodes, move=None):
    forced = move_uci(move) if move else None
    command = position_command(position) + f"\ngo nodes {nodes}"
    if forced:
        command += " searchmoves " + forced
    with new_teacher(teacher, 1, NETWORK) as process:
        lines = search_lines(process, command, NETWORK)
    result = teacher_line(lines, nodes, forced)
    visited = [int(parts[parts.index("nodes")+1]) for line in lines
               if (parts := line.split())[:2] == ["info", "depth"] and "nodes" in parts]
    result["lastReportedNodes"] = max(visited)
    if "pv" in result:
        result["historyRisk"] = history_risk(position, result["pv"])
    return result


def depth_search(teacher, position, depth, move):
    forced = move_uci(move)
    cmd = position_command(position) + f"\ngo depth {depth} searchmoves {forced}"
    with new_teacher(teacher, 1, NETWORK) as process:
        lines = search_lines(process, cmd, NETWORK)
    result = teacher_line(lines, float("inf"), forced)
    if result.get("depth") != depth or result.get("move") != move or "unusable" in result:
        raise ValueError(f"missing exact depth {depth} result for {move}")
    result["historyRisk"] = history_risk(position, result["pv"])
    return result


def cannon_depth_comparison(teacher, position):
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {(move,depth): pool.submit(depth_search, teacher, position, depth, move)
                for depth in (26, 28) for move in ("4645", "6242", "6947")}
        table = {}
        for (move,depth), job in jobs.items():
            result = job.result()
            table.setdefault(move, {})[str(depth)] = result
            print("cannon forced depth", depth, move, result["value"], flush=True)
        return table


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--teacher", type=Path, required=True)
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=B0/"two-position-review"/"reference.json")
    parser.add_argument("--depth-only", action="store_true", help="append fixed-depth checks to matching existing results")
    args = parser.parse_args()
    prior = read_json(B0/"ordering-review.json")
    if sha(args.teacher) != prior["teacherSha256"] or sha(args.engine) != prior["engineSha256"] or sha(SUITE) != prior["suiteSha256"]:
        parser.error("provide the frozen B0 binaries and position suite")
    positions = {p["id"]: p for p in read_json(SUITE)["positions"]}
    tactical = child_state(positions[TACTICAL], "7555")
    saved = next(r for r in prior["roots"] if r["rootId"] == TACTICAL)
    if any(tactical[k] != saved[k] for k in ("board", "turn", "reversible")):
        raise ValueError("replayed tactical child differs from original Deep sample")
    cannon = positions[CANNON]
    cannon["quietPlies"] = len(cannon["reversible"]["moves"])
    if args.depth_only:
        out = read_json(args.out)
        saved = out["cases"]["cannon"]["position"]
        if any(saved[k] != cannon[k] for k in saved) or any(
            out[k] != prior[k] for k in ("engineSha256", "teacherSha256", "suiteSha256", "network")
        ):
            parser.error("existing results do not match the frozen experiment")
        out["cases"]["cannon"]["forcedDepth"] = cannon_depth_comparison(args.teacher, cannon)
        write_json(args.out, out)
        return
    cases = {"tactical": tactical, "cannon": cannon}
    candidates = {"tactical": {"6066", "8162"}, "cannon": {"4645", "6242", "6260"}}
    results = {name: {"position": {k: p[k] for k in ("id", "board", "turn", "reversible", "quietPlies")},
                      "multiPv": {}, "unrestricted": {}, "forced": {}} for name,p in cases.items()}
    # Each individual query runs in a fresh process with one thread and a cold 4 MiB table.
    with ThreadPoolExecutor(max_workers=4) as pool:
        ranks, roots = {}, {}
        for name, pos in cases.items():
            moves = legal(args.engine, pos)
            for depth in DEPTHS:
                ranks[name,depth] = pool.submit(reference, args.teacher, pos, moves, depth)
            for nodes in BUDGETS:
                roots[name,nodes] = pool.submit(node_search, args.teacher, pos, nodes)
        for (name,depth), job in ranks.items():
            order = job.result()
            candidates[name].update(row["move"] for row in order
                                    if (row["unit"],row["value"]) == (order[0]["unit"],order[0]["value"]))
            results[name]["multiPv"][str(depth)] = order
            print(name, "all moves", depth, order[0], flush=True)
        for (name,nodes), job in roots.items():
            search = job.result()
            candidates[name].add(search["move"])
            results[name]["unrestricted"][str(nodes)] = search
            print(name, "free", nodes, search, flush=True)
        forced = {(name, move, nodes):pool.submit(node_search, args.teacher, cases[name], nodes, move)
                  for name in cases for move in sorted(candidates[name]) for nodes in BUDGETS}
        for (name,move,nodes), job in forced.items():
            result = job.result()
            results[name]["forced"].setdefault(move, {})[str(nodes)] = result
            print(name, "forced", move, nodes, result, flush=True)
    results["cannon"]["forcedDepth"] = cannon_depth_comparison(args.teacher, cannon)
    out = dict(teacherSha256=sha(args.teacher), network=NETWORK, engineSha256=sha(args.engine),
               suiteSha256=sha(SUITE), threads=1, hashMiB=4, scorePerspective="side to move",
               selection="Original case pairs, cannon 6260 (top three in both original forced rankings), "
                         "plus every tied first move in either deeper full ranking "
                         "and the bestmove at each unrestricted budget. Each search starts cold. "
                         "Node-limited scores use the last exact completed iteration below the limit "
                         "whose PV starts with the final bestmove. Preserve unusable/boundary flags.",
               cases=results)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    write_json(args.out, out)


if __name__ == "__main__":
    main()
