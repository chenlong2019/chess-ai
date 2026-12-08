"""Reproduce the quiet general move missed in NNUE v3 self-play, pair 6, turn 102."""
import subprocess
import sys


ENGINE, NETWORK = sys.argv[1:]
# Immediately after 101. RxD9: the capture reset the reversible clock.
AFTER_CAPTURE = "000100000/0000c0000/000000000/000000000/000000000/000000000/000000000/000480000/00050e000/003000000"
# All 16 replies to ...Re2-e0 were individually checked with the same teacher
# budget. These seven defenses held an even score; each of the other nine
# allowed a mate or stalemate line. Allow the engine to choose among defenses.
DEFENSES = {"2907", "3050", "3032", "3033", "3034", "3035", "3036"}


def search(depth, *moves):
    args = [ENGINE, "search", AFTER_CAPTURE, "black", str(depth), "180000", "1",
            "--nnue", NETWORK]
    for code in moves:
        args.extend(("--play", code))
    tokens = subprocess.check_output(args, text=True, timeout=195).split()
    result = dict(zip(tokens[::2], tokens[1::2]))
    score = int(result["score"])
    # A forced result legitimately ends iterative deepening before the target.
    assert int(result["depth"]) == depth or abs(score) >= 998903, f"Search interrupted: {result}"
    return result["bestmove"], score


# After the blunder D9-B9, Black can step E8-D8, pinning Red's advisor
# between the generals. The CLI score is relative to the side to move.
reply, black_score = search(9, "4749", "3010")
assert reply == "4131" and black_score > 0, (reply, black_score)

# At Red's actual decision test the unrestricted root. Banning competing moves
# changes search order and reductions and would hide the original regression.
# The old engine lost on different rook moves at depths 11 and 12.
for depth in (11, 12):
    defense, red_score = search(depth, "4749")
    assert defense in DEFENSES, f"Red missed a playable defense at depth {depth}: {defense}, score {red_score}"
