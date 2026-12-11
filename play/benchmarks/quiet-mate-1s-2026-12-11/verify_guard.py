"""Compare the candidate guard with independent legal move enumeration on a frozen corpus."""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PRIOR = HERE.parent / "search-diagnostics-b0-2026-12-11" / "two-position-review"
sys.path.insert(0, str(ROOT / "scripts/learning"))
from b0_benchmark import SUITE, affinity, read_json, sha, write_json
from nnue_decision_pairs import child_state


HARNESS = r'''
#include "xiangqi.hpp"
#include "search_history.hpp"
#include "attack_geometry.hpp"
#include <iostream>
#include <stdexcept>
using namespace xiangqi;
struct Probe {
    Position pos;
    detail::SearchHistory repetition;
    std::array<std::vector<Move>, 1> movesAtPly;
GUARD
};
bool same(const Position& a, const Position& b) {
    return a.cells == b.cells && a.turn == b.turn && a.pieces == b.pieces &&
           a.own == b.own && a.files == b.files && a.ranks == b.ranks &&
           a.king == b.king && a.hash == b.hash && a.base == b.base &&
           a.attackingPieces == b.attackingPieces;
}
int main() {
    std::string origin, first, moves, board, turn;
    while (std::cin >> origin >> first >> moves >> board >> turn) {
        Probe p{Position::parse(origin, first=="black")};
        std::vector<Move> line;
        for (size_t i=0; moves != "-" && i<moves.size(); i+=4) {
            const int from = (moves.at(i+1)-'0')*9 + moves[i]-'0';
            const int to = (moves.at(i+3)-'0')*9 + moves[i+2]-'0';
            line.push_back({from,to});
        }
        const auto options = replay(p.pos, line);
        const auto expected = Position::parse(board, turn=="black");
        if (!same(p.pos,expected)) throw std::logic_error("history replay did not reach fixture");
        p.repetition.init(options.reversibleHistory);
        const auto signature = p.repetition.signature();
        const bool doubles = p.repetition.hasDoubles();
        int mate = -1;
        if (!p.pos.check(p.pos.turn)) {
            for (int run = 0; run < 2; run++) {
                const bool result = p.hasCannonScreenMate(0);
                if (mate >= 0 && result != mate) throw std::logic_error("inconsistent result");
                mate = result;
                if (!same(p.pos,expected) || signature != p.repetition.signature() ||
                    doubles != p.repetition.hasDoubles()) throw std::logic_error("undo mismatch");
            }
        }
        std::cout << mate;
        for(const Move move:options.banned) std::cout << " " << move.code();
        std::cout << "\n";
    }
}
'''


def compile_probe(build, temp):
    source = build / "snapshot/modules/xiangqi-engine/src"
    patch = (HERE / "candidate.patch").read_text(encoding="utf8")
    start = patch.index("+    bool hasCannonScreenMate(")
    end = patch.index("\n+    }\n", start) + len("\n+    }")
    guard = "\n".join(line[1:] for line in patch[start:end].splitlines())
    assert guard in (source / "search.cpp").read_text(encoding="utf8")
    cache = (build / "release/CMakeCache.txt").read_text(encoding="utf8")
    compiler = Path(re.search(r"(?m)^CMAKE_CXX_COMPILER:[^=]+=(.+)$", cache)[1])
    probe = temp / ("probe.exe" if os.name == "nt" else "probe")
    cpp = temp / "probe.cpp"
    cpp.write_text(HARNESS.replace("GUARD", guard), encoding="utf8")
    env = {**os.environ, "PATH": str(compiler.parent) + os.pathsep + os.environ["PATH"]}
    subprocess.run([compiler, "-std=c++17", "-O2", "-I", source, cpp, build / "release/libxiangqi.a",
                    "-static", "-o", probe], env=env, check=True)
    return probe


def origin(row):
    return row.get("reversible") or dict(origin=row["board"], first=row["turn"], moves=[])


def transform(row, mirror, swap):
    def board(value):
        ranks = value.split("/")
        if mirror:
            ranks = [r[::-1] for r in ranks]
        if swap:
            ranks = [r.translate(str.maketrans("123456789abcde", "89abcde1234567")) for r in ranks[::-1]]
        return "/".join(ranks)

    def color(value):
        return {"black":"red","red":"black"}[value] if swap else value

    def move(value):
        fx, fy, tx, ty = map(int, value)
        return f"{8-fx if mirror else fx}{9-fy if swap else fy}{8-tx if mirror else tx}{9-ty if swap else ty}"

    history = origin(row)
    return dict(id=f"target-mirror{int(mirror)}-swap{int(swap)}", board=board(row["board"]), turn=color(row["turn"]),
                reversible=dict(origin=board(history["origin"]), first=color(history["first"]),
                                moves=list(map(move, history["moves"]))), expected=move("2529"))


def corpus(target):
    rows = []
    for mirror in (False, True):
        for swap in (False, True):
            rows.append(("symmetry", transform(target["preMate"], mirror, swap)))
    pre = target["preMate"]["board"]
    for name, rank, file in (("remove-D1-rook",8,3), ("remove-B0-cannon",9,1), ("remove-C4-cannon",5,2)):
        board = list(map(list, pre.split("/")))
        board[rank][file] = "0"
        rows.append(("near-miss", dict(id=name, board="/".join(map("".join, board)), turn="black")))
    cycle = "600c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000"
    rows.append(("history", dict(id="long-rook-check-open-cannon-line", board=cycle, turn="red",
                                 reversible=dict(origin=cycle, first="red", moves=["4333","3040","3343","4030"]*2))))
    roots = {r["id"]:r for r in read_json(SUITE)["positions"]}
    rows.extend(("B0-root", r) for r in roots.values())
    roots[target["root"]["id"]] = target["root"]
    scan = read_json(PRIOR / "razor-mate-scan.json")
    seen = set()
    for group in [*scan["roots"], scan["positiveControl"]]:
        base = roots[group["id"]]
        for hit in group["hits"]:
            row = {**base, "reversible":origin(base)}
            for move in hit["path"]:
                row = child_state(row, move)
                history = origin(row)
                key = (row["board"], row["turn"], history["origin"], tuple(history["moves"]))
                if key in seen:
                    continue
                seen.add(key)
                rows.append(("B0-path",row))
    return rows


def clock(engine, pre):
    result = {}
    for count in (59, 60):
        output = subprocess.check_output([engine, "search", pre["board"], pre["turn"], "1", "0", "1",
                                        "--fixed-depth", "--no-root-graph", "--no-exchange-probe",
                                        "--quiet-plies", str(count)], encoding="utf8").split()
        parsed = dict(zip(output[::2], output[1::2], strict=True))
        result[count] = {key:parsed[key] for key in ("bestmove","score","depth")}
    assert result[59]["bestmove"] == "2529" and int(result[59]["score"]) > 990000
    assert int(result[60]["score"]) == 0 and result[60]["depth"] == "0"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=Path, default=ROOT/"modules/xiangqi-engine/build/quiet-mate-ab-20261211")
    parser.add_argument("--cpu", type=int, default=14)
    args = parser.parse_args()
    affinity(1 << args.cpu)
    build = args.build.resolve()
    engine = build / ("candidate.exe" if os.name == "nt" else "candidate")
    target = read_json(HERE / "target.json")
    assert sha(engine) == target["engineSha256"]["candidate"]
    cases = corpus(target)
    rows = [row for _, row in cases]
    oracle = json.loads(subprocess.check_output(["node","--no-warnings", HERE/"screen_oracle.mjs"],
                        input=json.dumps(rows), encoding="utf8", cwd=ROOT))
    lines = []
    for row in rows:
        h = origin(row)
        lines.append(" ".join([h["origin"], h["first"], "".join(h["moves"]) or "-", row["board"], row["turn"]]))
    with tempfile.TemporaryDirectory() as folder:
        exe = compile_probe(build, Path(folder))
        actual = subprocess.check_output([exe], input="\n".join(lines)+"\n", encoding="utf8").splitlines()
    groups = {}
    details = []
    for (group, row), expected, result in zip(cases, oracle, actual, strict=True):
        stats = groups.setdefault(group, Counter())
        yes, *banned = result.split()
        assert set(banned) == set(expected["prohibited"]), (row["id"],banned,expected["prohibited"])
        assert expected["inCheck"] == (yes == "-1"), row["id"]
        if expected["inCheck"]:
            stats["skippedInCheck"] += 1
            continue
        stats["tested"] += 1
        screen = set(expected["screenMates"]) - set(expected["prohibited"])
        assert bool(screen) == bool(int(yes)), (row["id"],screen,yes,expected)
        if group == "symmetry":
            assert screen == {row["expected"]}, (row,expected)
        if group == "history":
            assert "4333" in banned and not screen, (row,expected,banned)
        if group == "near-miss" and row["id"] == "remove-D1-rook":
            assert not screen and "2529" in expected["escapes"], expected
        stats["screenMatePositions"] += bool(screen)
        stats["screenChecksWithEscape"] += len(expected["escapes"])
        stats["otherQuietMatePositions"] += bool(expected["otherQuietMates"])
        if group in {"near-miss","symmetry","history"}:
            details.append(dict(id=row["id"],guard=bool(int(yes)),**expected))
    data = dict(candidateSha256=sha(engine), patchSha256=sha(HERE/"candidate.patch"),
                method="Candidate function extracted verbatim from the patch and checked against the isolated search.cpp. "
                       "Called twice with the replayed history. Each call must restore all Position fields, history signature and doubles flag. "
                       "App rules independently replay each history, check all native repetition bans, enumerate quiet checks and geometric replies, "
                       "then classify their cannon screens by ray walking. "
                       "In-check parents are outside the razor guard precondition. B0 paths are deduplicated by board/turn/reversible suffix.",
                groups=groups, targeted=details, quietClock=dict(
                    method="Synthetic initial quiet clock on the original pre-mate board, candidate CLI, fixed depth 1.",
                    results=clock(engine,target["preMate"])))
    write_json(HERE / "correctness.json",data)
    print(json.dumps(data["groups"]))


if __name__ == "__main__":
    main()
