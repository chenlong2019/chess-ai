"""The persistent worker keeps its transposition table between requests."""
import os
import subprocess
import sys

ENGINE = sys.argv[1]
MODEL = sys.argv[2]
args = ["start", "red", "7", "30000", "1", "--nnue", MODEL]
lines = "\n".join(f"{request}\tsearch\t" + "\t".join(args) for request in (1, 2)) + "\n"
output = subprocess.check_output(
    [ENGINE, "serve"], input=lines, text=True, timeout=30,
    env={**os.environ, "CHESS_CPP_STABLE_ROOT": "1", "CHESS_CPP_SKIP_ROOT_GRAPH": "1"},
).splitlines()
results = [dict(zip(line.split()[::2], line.split()[1::2]))
           for line in output if line.startswith("bestmove ")]
assert len(results) == 2, output
assert results[0]["bestmove"] == results[1]["bestmove"], results
assert int(results[1]["nodes"]) * 2 < int(results[0]["nodes"]), results
