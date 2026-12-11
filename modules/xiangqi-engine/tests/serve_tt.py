"""The persistent worker reuses its TT only for compatible evaluators."""
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

ENGINE = sys.argv[1]
MODEL = Path(sys.argv[2])
ENV = {**os.environ, "CHESS_CPP_STABLE_ROOT": "1", "CHESS_CPP_SKIP_ROOT_GRAPH": "1"}


def request(*flags, depth=5):
    return "\t".join(map(str, ("q", "search", "start", "red", depth, 30000, 1, *flags))) + "\n"


def parse(line):
    fields = line.split()
    assert fields[:1] == ["bestmove"], line
    return dict(zip(fields[::2], fields[1::2]))


def serve(*requests):
    output = subprocess.check_output([ENGINE, "serve"], input="".join(requests), text=True,
                                     timeout=30, env=ENV).splitlines()
    assert len(output) == len(requests), output
    return [parse(line) for line in output]


def decision(result):
    return result["bestmove"], int(result["score"]), int(result["depth"])


def weights(features, mobility):
    values = "".join(f"{name} {mobility if name == 'rook_mobility' else 0}\n" for name in features)
    return ("xiangqi-eval-v1\n" + values).encode("ascii")


def check_file_replacement(path, flag, before, after):
    # The process reloads this exact path. Equal file sizes and timestamps make
    # sure the cache identity follows the evaluator's contents.
    assert len(before) == len(after)
    command = request("--fixed-depth", flag, path)
    path.write_bytes(after)
    reference = decision(serve(command)[0])
    path.write_bytes(before)
    stat = path.stat()
    with subprocess.Popen([ENGINE, "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, env=ENV) as worker:
        try:
            worker.stdin.write(command)
            worker.stdin.flush()
            first = parse(worker.stdout.readline())
            assert decision(first) != reference, (first, reference)
            path.write_bytes(after)
            os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            output, _ = worker.communicate(command, timeout=30)
            assert worker.returncode == 0
            current = decision(parse(output))
            assert current == reference, (flag, current, reference)
        finally:
            worker.kill()


nnue = request("--nnue", MODEL, depth=7)
cold, hot = serve(nnue, nnue)
assert cold["bestmove"] == hot["bestmove"], (cold, hot)
assert int(hot["nodes"]) * 2 < int(cold["nodes"]), (cold, hot)

classical = request("--fixed-depth")
nnue = request("--fixed-depth", "--nnue", MODEL)
classical_only = decision(serve(classical)[0])
nnue_only = decision(serve(nnue)[0])
assert nnue_only != classical_only
for first, second, expected in [(classical, nnue, nnue_only), (nnue, classical, classical_only)]:
    actual = decision(serve(first, second)[1])
    assert actual == expected, (first, second, actual, expected)

with tempfile.TemporaryDirectory() as folder:
    original = MODEL.read_bytes()
    # XQNNUE1 stores the output bias as its final signed 32-bit word.
    assert original[:8] == b"XQNNUE1\0"
    bias = struct.unpack_from("<i", original, len(original) - 4)[0]
    modified = original[:-4] + struct.pack("<i", bias + 50000)
    check_file_replacement(Path(folder) / "model.nnue", "--nnue", original, modified)

    features = subprocess.check_output([ENGINE, "features"], input="", text=True).split()[1:]
    check_file_replacement(Path(folder) / "model.weights", "--weights",
                           weights(features, "+15"), weights(features, "-25"))
