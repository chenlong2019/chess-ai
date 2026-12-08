"""Replay self-play pair 3 from its last captures, including the v3 checking history."""
import subprocess
import sys


ENGINE, NETWORK = sys.argv[1:]


def search(after_capture, turn, moves, depth, *, nnue=False):
    args = [ENGINE, "search", after_capture, turn, str(depth), "180000", "1"]
    for move in moves.split():
        args.extend(("--play", move))
    if nnue:
        args.extend(("--nnue", NETWORK))
    tokens = subprocess.check_output(args, text=True, timeout=195).split()
    result = dict(zip(tokens[::2], tokens[1::2]))
    score = int(result["score"])
    assert int(result["depth"]) == depth or abs(score) >= 998903, f"Search interrupted: {result}"
    return result["bestmove"], score


# Each move below was within 150 cp of the published alternative under BOTH
# same-parent Fairy-Stockfish search budgets (524,288 and 1,048,576 nodes).
# Moves with a rule-sensitive PV were excluded. Search the unrestricted root.
move, score = search(
    "0000cba90/0000b0000/00d0a8000/e000e0d0e/000000000/006000000/700070707/000030060/000822001/013454000",
    "black", "4030 2907 5254", 6,
)
# 16. C4-G4 allowed a forcing rook attack; the alternative C4-C2 scored -68/-84.
assert move in {"2527", "2535", "4765"}, f"Missed rook threat at turn 16: {move}, {score}"

move, score = search(
    "0600cb000/0000b0000/0010a0900/e070e006e/000000a00/000000d00/700070007/000000000/000000000/008454000",
    "red",
    "2220 4130 2021 3041 2120 4130 2022 3041 5948 2924 "
    "2220 4130 2022 3041 2220 4130 2021 3041 4645 2454 "
    "2313 4030 2120 3031 7371 5451 2021 3130 2120 3031 "
    "2021 3130 7172 5171 2120 3031 2021 3130",
    9, nnue=True,
)
# Red is already worse. 54. H7-H4 lost a cannon, while C8-C9+ scored -353/-346.
assert move in {"1000", "1012", "2101", "2126", "2127", "2120", "1312", "1323", "4859", "4837"}, (
    f"Failed to limit the loss at turn 54: {move}, {score}"
)
assert score < 0, f"Turn 54 still scored as favorable for Red: {move}, {score}"
