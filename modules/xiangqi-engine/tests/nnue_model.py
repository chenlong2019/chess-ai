"""Exercise NNUE file formats, Red-score convention and search integration."""
import json
from pathlib import Path
import random
import struct
import subprocess
import sys
import tempfile


ENGINE, ACCUMULATOR_TEST = sys.argv[1:]
START = "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321"
HEADER = struct.pack("<8sIII", b"XQNNUE1\0", 1261, 128, 64)
KING_HEADER = struct.pack("<8sIII", b"XQNNUE2\0", 3421, 128, 64)
SPARSE_HEADER = struct.pack("<8sIII", b"XQNNUE3\0", 1261, 128, 64)
ROW = struct.Struct("<128h")


def run(*args, stdin=""):
    return subprocess.check_output([ENGINE, *map(str, args)], input=stdin, text=True).strip()


def move_board(board, code):
    x, y, tx, ty = map(int, code)
    cells = list(board.replace("/", ""))
    cells[9 * ty + tx], cells[9 * y + x] = cells[9 * y + x], "0"
    return "/".join("".join(cells[i:i + 9]) for i in range(0, 90, 9))


def test_king_rows(model):
    rng = random.Random(1803)
    inputs = [[rng.randrange(-4, 5) for _ in range(128)] for _ in range(3421)]
    bias = [50] * 128
    output = [rng.randrange(-64, 65) for _ in range(128)]
    model.write_bytes(KING_HEADER + b"".join(ROW.pack(*r) for r in inputs + [bias, output]) + bytes(4))
    subprocess.run([ACCUMULATOR_TEST, str(model)], check=True)

    lines, expected = [], []
    for red_file in (3, 4, 5):
        for black_file in (3, 4, 5):
            cells = list("0" * 90)
            cells[81 + red_file], cells[black_file] = "5", "c"
            for sq, piece in [(45, "1"), (79, "6"), (17, "8"), (28, "d"), (39, "7"), (40, "7"), (41, "7")]:
                cells[sq] = piece
            board = "/".join("".join(cells[i:i + 9]) for i in range(0, 90, 9))
            for turn in ("red", "black"):
                lines.append(f"{board} {turn}\n")
                indices = [(int(p, 16) - 1) * 90 + s for s, p in enumerate(cells) if p != "0"]
                if turn == "black":
                    indices.append(1260)
                for s, p in enumerate(cells):
                    if p in "168d":
                        offset = "168d".index(p) * 90 + s
                        indices.append(1261 + (red_file - 3) * 360 + offset)
                        indices.append(1261 + black_file * 360 + offset)
                sums = [max(0, min(127, b + sum(inputs[f][i] for f in indices))) for i, b in enumerate(bias)]
                expected.append(int(sum(a * w for a, w in zip(sums, output)) / 64))
    rows = run("nnue-features", "--nnue", model, stdin="".join(lines)).splitlines()
    assert len(rows) == len(expected)
    for row, correction in zip(rows, expected):
        base, _, evaluation = map(int, row.split())
        assert evaluation == base + correction

    # The three folded weights at the red rook on A0 sum to 32816. Narrowing
    # before adding the negative hidden bias would erase the 48-point residual.
    data = bytearray(KING_HEADER + bytes(3423 * ROW.size) + bytes(4))
    for row, weight in [(81, 32760), (1261 + 360 + 81, 26), (1261 + 4 * 360 + 81, 30),
                        (3421, -32768), (3422, 64)]:
        struct.pack_into("<h", data, len(KING_HEADER) + row * ROW.size, weight)
    model.write_bytes(data)
    base, _, evaluation = map(int, run("nnue-features", "--nnue", model, stdin="start red\n").split())
    assert evaluation == base + 48
    for header in (HEADER, KING_HEADER[:8] + HEADER[8:], HEADER[:8] + KING_HEADER[8:]):
        model.write_bytes(header + data[len(header):])
        assert subprocess.run([ENGINE, "eval", "start", "red", "--nnue", str(model)], capture_output=True).returncode != 0


def test_sparse_head(model):
    parent = "000c00000/080000000/000000000/000000000/000000000/000000000/000000000/000000060/000000000/10005d000"
    child = move_board(parent, "4959")
    # Use the last lane and distinct signed output biases for each head.
    last = [0] * 127
    tempo = ROW.pack(*last, 7)
    hidden_bias = ROW.pack(*last, 40)
    regular = ROW.pack(*last, 128) + struct.pack("<i", -17 * 64)
    sparse = ROW.pack(*last, -192) + struct.pack("<i", 23 * 64)
    body = bytes(1260 * ROW.size) + tempo + hidden_bias + regular
    data = SPARSE_HEADER + body + sparse
    model.write_bytes(data)
    report = json.loads(run("search", "start", "red", 1, 0, 1, "--fixed-depth", "--nnue", model,
                            "--diagnostics", "lite"))
    assert "classicalPhase" not in report["position"]
    for turn, activation in (("red", 40), ("black", 47)):
        for board, correction in ((parent, 2 * activation - 17), (child, 23 - 3 * activation)):
            row = run("nnue-features", "--nnue", model, stdin=f"{board} {turn}\n")
            base, _, actual = map(int, row.split())
            assert actual == base + correction
    subprocess.run([ACCUMULATOR_TEST, str(model)], check=True)
    for invalid in (SPARSE_HEADER + body, HEADER + body + sparse, KING_HEADER + body + sparse,
                    SPARSE_HEADER[:8] + KING_HEADER[8:] + body + sparse, data[:-1], data + b"!"):
        model.write_bytes(invalid)
        assert subprocess.run([ENGINE, "eval", "start", "red", "--nnue", str(model)], capture_output=True).returncode != 0


def main(model):
    rng = random.Random(0x584e)
    inputs = [[rng.randrange(-32, 33) for _ in range(128)] for _ in range(1261)]
    bias = [rng.randrange(-64, 128) for _ in range(128)]
    output = [rng.randrange(-64, 65) for _ in range(128)]
    output_bias = -107
    data = HEADER + b"".join(ROW.pack(*row) for row in inputs) + ROW.pack(*bias) + ROW.pack(*output) + struct.pack("<i", output_bias)
    model.write_bytes(data)

    def expected(board, turn, base):
        indices = [(int(p, 16) - 1) * 90 + sq for sq, p in enumerate(board.replace("/", "")) if p != "0"]
        if turn == "black":
            indices.append(1260)
        hidden = [max(0, min(127, b + sum(inputs[k][i] for k in indices))) for i, b in enumerate(bias)]
        raw = output_bias + sum(a * w for a, w in zip(hidden, output))
        correction = (abs(raw) // 64) * (1 if raw >= 0 else -1)
        return base + max(-4000, min(4000, correction))

    subprocess.run([ACCUMULATOR_TEST, str(model)], check=True)
    red_parent = "000c00000/000000000/000000000/000000000/000000000/000000000/000000000/010000000/000000000/000005000"
    black_parent = "000c00000/000000000/080000000/000000000/000000000/000000000/000000000/000000000/000000000/000005000"
    for parent, turn, allowed in [(red_parent, "red", ["1716", "1715"]), (black_parent, "black", ["1213", "1214"])]:
        other = "black" if turn == "red" else "red"
        children = [move_board(parent, move) for move in allowed]
        positions = [(START, "red"), (START, "black"), (parent, turn)] + [(child, other) for child in children]
        lines = "".join(f"{board} {side}\n" for board, side in positions)
        base_rows = run("nnue-features", stdin=lines).splitlines()
        model_rows = run("nnue-features", "--nnue", model, stdin=lines).splitlines()
        assert len(base_rows) == len(model_rows) == len(positions)
        child_scores = []
        for (board, side), raw_base, raw_model in zip(positions, base_rows, model_rows):
            base, handcrafted = map(int, raw_base.split())
            score = expected(board, side, base)
            assert handcrafted == int(run("eval", board, side))
            assert list(map(int, raw_model.split())) == [base, handcrafted, score]
            assert int(run("eval", board, side, "--nnue", model)) == score
            if board in children:
                child_scores.append(score if turn == "red" else -score)
        # Both allowed children are quiet. At depth one the winning root
        # candidate must have the better NNUE score from the root side.
        assert len(set(child_scores)) == 2
        legal = run("legal", parent, turn).split()
        assert set(allowed) <= set(legal)
        bans = [arg for move in legal if move not in allowed for arg in ("--ban", move)]
        for threads in (1, 2):
            result = run("search", parent, turn, 1, 5000, threads, "--no-root-graph", "--nnue", model, *bans).split()
            assert result[:6] == ["bestmove", allowed[child_scores.index(max(child_scores))], "score", str(max(child_scores)), "depth", "1"]
            assert result[-2:] == ["threads", str(threads)]

    for invalid in (data[:-1], data + b"!", b"XQNNUE2\0" + data[8:], data[:8] + bytes(4) + data[12:],
                    data[:12] + bytes(4) + data[16:], data[:16] + bytes(4) + data[20:]):
        model.write_bytes(invalid)
        cmd = [ENGINE, "eval", "start", "red", "--nnue", str(model)]
        assert subprocess.run(cmd, capture_output=True).returncode != 0

    # Only the last four lanes contribute. Widen the signed turn weights before
    # adding them to the accumulators, then clamp the activations to [0, 127].
    prefix = [0] * 124
    tempo = ROW.pack(*prefix, -32768, 32767, -2, 1)
    hidden_bias = ROW.pack(*prefix, 127, 0, 3, 126)
    output_weights = ROW.pack(*prefix, 64, -192, 256, -128)
    model.write_bytes(HEADER + bytes(1260 * ROW.size) + tempo + hidden_bias + output_weights + bytes(4))
    assert int(run("eval", "start", "red", "--nnue", model)) == 127 + 4 * 3 - 2 * 126
    assert int(run("eval", "start", "black", "--nnue", model)) == -3 * 127 + 4 - 2 * 127

    # The hidden sums can exceed int16. Add the signed turn row before packing:
    # 32800 - 32768 produces 32, and 32800 - 32674 produces 126.
    inputs = bytearray(1261 * ROW.size)
    red_general = (5 - 1) * 90 + 85
    inputs[red_general * ROW.size:(red_general + 1) * ROW.size] = ROW.pack(*([0] * 120 + [12800] * 8))
    inputs[1260 * ROW.size:] = ROW.pack(*([0] * 120 + [-32768] * 4 + [-32674] * 4))
    bias = ROW.pack(*([0] * 120 + [20000] * 8))
    output = ROW.pack(*([0] * 120 + [64] * 4 + [-64] * 4))
    model.write_bytes(HEADER + inputs + bias + output + bytes(4))
    assert int(run("eval", "start", "black", "--nnue", model)) == 4 * (32 - 126)
    subprocess.run([ACCUMULATOR_TEST, str(model)], check=True)

    # Setup boards can fill all 90 squares. Including bias and black's turn
    # gives 92 rows: weight 356 still fits int16, while 357 must remain wide.
    dense = "/".join(["eeeeceeee"] + ["e" * 9] * 4 +
                     ["7" * 9] * 4 + ["777757777"])
    output = ROW.pack(64, -64, *([0] * 126))
    for weight in (356, 357):
        row = ROW.pack(weight, -weight, *([0] * 126))
        model.write_bytes(HEADER + row * 1262 + output + bytes(4))
        assert int(run("eval", dense, "black", "--nnue", model)) == 127

    # A valid file can have arbitrary int16 weights and int32 bias. In this
    # fixture adding the bias in 32 bits would even reverse the output sign.
    zeros = bytes(1261 * ROW.size)
    for sign in (1, -1):
        extreme = 32767 if sign == 1 else -32768
        output_bias = 2**31 - 1 if sign == 1 else -(2**31)
        model.write_bytes(HEADER + zeros + ROW.pack(*([127] * 128)) + ROW.pack(*([extreme] * 128)) + struct.pack("<i", output_bias))
        assert int(run("eval", "start", "red", "--nnue", model)) == sign * 4000

    # A quiet move with an extra rook isolates the material compensation rule.
    # Check both colors, the allowance, and a correction in favor of the extra rook.
    for parent, turn, move, sign in [(red_parent, "red", "1716", 1), (black_parent, "black", "1213", -1)]:
        other = "black" if turn == "red" else "red"
        child = move_board(parent, move)
        base = int(run("nnue-features", stdin=f"{child} {other}\n").split()[0])
        assert sign * base >= 600
        bans = [arg for m in run("legal", parent, turn).split() if m != move for arg in ("--ban", m)]
        for residual, effective in [(-800, -500), (-200, -200), (800, 800)]:
            bias = sign * residual * 64
            model.write_bytes(HEADER + bytes(1263 * ROW.size) + struct.pack("<i", bias))
            assert int(run("eval", child, other, "--nnue", model)) == base + sign * residual
            lines = f"{child} {other}\n"
            raw = list(map(int, run("nnue-features", "--nnue", model, stdin=lines).split()))
            adjusted = list(map(int, run("nnue-features", "--nnue", model, "--search-score", stdin=lines).split()))
            assert raw[0] == base and raw[2] == base + sign * residual
            assert adjusted == [*raw[:2], base + sign * effective]
            result = run("search", parent, turn, 1, 5000, 1, "--no-root-graph", "--nnue", model, *bans).split()
            assert result[:4] == ["bestmove", move, "score", str(sign * base + effective)]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        main(Path(directory) / "test.nnue")
        test_king_rows(Path(directory) / "test-king.nnue")
        test_sparse_head(Path(directory) / "test-sparse.nnue")
