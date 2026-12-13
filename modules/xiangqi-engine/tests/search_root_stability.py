"""Keep time-limited root selection stable when unrelated root moves change."""
import os
import subprocess
import sys


ENGINE = sys.argv[1]
BOARD = "80abcba98/000000000/0d90000d0/e0e0e0e0e/000000000/000000000/707070707/060060200/000000000/123454301"


def search(*bans, threads=1):
    args = [ENGINE, "search", BOARD, "black", "32", "2000", str(threads)]
    for code in bans:
        args.extend(("--ban", code))
    output = subprocess.check_output(
        args,
        env={**os.environ, "CHESS_CPP_STABLE_ROOT": "1"},
        text=True,
        timeout=10,
    )
    values = dict(zip(output.split()[::2], output.split()[1::2]))
    return values["bestmove"], int(values["score"]), int(values["depth"])


# At one second the unstable engine chose B7-B5 at depth eight. Time-limited
# gameplay must retain the depth-seven choice even if an unrelated root move
# is banned and changes root ordering.
for bans, threads in (((), 1), (("7082",), 1), ((), 2)):
    result = search(*bans, threads=threads)
    assert result[0] == "7242", (bans, threads, result)
