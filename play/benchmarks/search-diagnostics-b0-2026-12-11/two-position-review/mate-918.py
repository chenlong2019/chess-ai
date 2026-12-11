"""Check every defence against a four-check line after the horse recaptures."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
sys.path.insert(0, str(REPO / "scripts/learning"))
from b0_benchmark import read_json, search, sha, write_json
from b0_ordering_review import legal
from nnue_decision_pairs import child_state
from nnue_teacher import fen


def inspect(engine, pos):
    tool = REPO / "skills/xiangqi-engine/scripts/xiangqi.mjs"
    result = json.loads(subprocess.check_output([
        "node", "--no-warnings", tool, "legal", "--fen", fen(pos["board"], pos["turn"])
    ], encoding="utf8"))
    moves = {m["code"]: m for m in result["legal"]}
    assert set(legal(engine, pos)) == set(moves)
    return moves, result["position"]


def certificate(engine, root):
    moves, _ = inspect(engine, root)
    steps, seen = [], {(root["board"], root["turn"])}
    pos = root
    line = ("1015", "2715", "3339", "4948", "3938", "4849", "1719", "2907", "2529")
    for ply, code in enumerate(line):
        move = moves[code]
        capture = int(pos["board"].split("/")[int(code[3])][int(code[2])], 16)
        pos = child_state(pos, code)
        moves, info = inspect(engine, pos)
        key = pos["board"], pos["turn"]
        assert key not in seen
        seen.add(key)
        step = dict(**move, capturedPiece=capture, givesCheck=info["check"],
                    legalReplies=len(moves), terminal=info["terminal"])
        if ply >= 2 and pos["turn"] == "red":
            assert info["check"]
            replies = list(moves)
            assert replies == ([line[ply+1]] if ply+1 < len(line) else [])
            step["allDefences"] = replies
        steps.append(step)
    assert info["terminal"] and info["terminal"]["result"] == "0-1"
    return steps


def depth_eight_leaf(engine, pos):
    line = ("1015", "2715", "3339", "4948", "3938", "4849", "3839", "4948", "3959")
    for m in line:
        assert m in legal(engine, pos)
        pos = child_state(pos, m)
    moves, info = inspect(engine, pos)
    assert pos["turn"] == "red" and not info["check"] and not info["terminal"]
    scores = []
    for depth in (9, 13):
        search_result = search(engine, pos, depth=depth, mode="lite")["result"]
        assert search_result["completedDepth"] == depth
        scores.append({name: search_result[name] for name in ("bestMove", "score", "completedDepth", "pv")})
    return dict(line=line, legalRedReplies=len(moves), redInCheck=info["check"],
                staticRed=int(subprocess.check_output([engine, "eval", pos["board"], "red"])),
                rerootedRedScores=scores)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=REPO / "modules/xiangqi-engine/build/release/chess-cpp.exe")
    parser.add_argument("--out", type=Path, default=HERE / "mate-918.json")
    args = parser.parse_args()
    case = read_json(HERE / "branch-clue.json")
    assert sha(args.engine) == case["engineSha256"]
    pos = case["blackReply"]["position"]
    steps = certificate(args.engine, pos)
    write_json(args.out, dict(engineSha256=case["engineSha256"], rootId=pos["id"],
                             method="Frozen engine and JS rule implementation agree on every complete legal move list. "
                                    "The horse recapture resets the reversible suffix; no board/turn repeats in the line. "
                                    "The four checks exhaust all red defences after that recapture.",
                             steps=steps, depthEightAlternative=depth_eight_leaf(args.engine, pos)))


if __name__ == "__main__":
    main()
