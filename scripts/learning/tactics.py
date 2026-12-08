"""Fixed-position regressions run on both sides of a promotion match."""

from dataclasses import dataclass
import subprocess


@dataclass(frozen=True)
class Puzzle:
    name: str
    board: str
    turn: str = "red"
    depth: int = 5
    expected: str = ""
    forbidden: str = ""
    win: bool = False
    immediate: bool = False
    required: bool = True
    flags: tuple = ()


def _mirror(puzzle):
    def other_piece(ch):
        value = int(ch, 16)
        return format(value + 7 if 1 <= value <= 7 else value - 7 if value else 0, "x")

    def move(code):
        return code and f"{code[0]}{9-int(code[1])}{code[2]}{9-int(code[3])}"

    board = "/".join("".join(map(other_piece, row)) for row in reversed(puzzle.board.split("/")))
    return Puzzle(puzzle.name + "-black", board, "black", puzzle.depth, move(puzzle.expected),
                  move(puzzle.forbidden), puzzle.win, puzzle.immediate)


def _puzzles():
    basics = [
        Puzzle("double-rook-mate", "0000c0000/100000000/010000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",
               win=True, immediate=True),
        Puzzle("horse-stalemate", "0000c0000/200000020/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",
               win=True, immediate=True),
        Puzzle("only-evasion", "000c00000/000000000/000000000/000000000/000000000/000080000/000000000/000000000/000000000/000050000",
               expected="4959"),
        Puzzle("defended-horse", "0000c0000/000000000/000000000/000000000/000000000/980000000/000000000/000000000/100000000/000500000",
               forbidden="0805"),
        Puzzle("cannon-takes-rook", "0000c0000/000000000/000000000/000000000/800000000/000000000/700000000/000000000/600000000/000500000",
               expected="0804"),
    ]
    for puzzle in basics:
        yield puzzle
        yield _mirror(puzzle)
    yield Puzzle("quiet-horse-mate", "00abc8000/0000b0000/a000d0000/e02000000/00e00000e/000060010/7000e0000/000000000/000040000/000054300",
                 depth=6, expected="2311", win=True, required=False)
    yield Puzzle("perpetual-check-cannot-save", "00ac00000/000910000/00000100a/000d00000/000000e0e/000000000/000070707/000030002/080050000/000000000",
                 depth=11, expected="4849", win=True, required=False)
    cycle = ("4333", "3040", "3343", "4030") * 2
    yield Puzzle("perpetual-check-ban", "000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000",
                 forbidden="4333", flags=tuple(arg for m in cycle for arg in ("--play", m)))


def _probe(engine, weights, puzzle):
    args = [str(engine), "search", puzzle.board, puzzle.turn, str(puzzle.depth), "60000", "1", *puzzle.flags]
    if weights is not None:
        args += ["--weights", str(weights)]
    tokens = subprocess.check_output(args, text=True, timeout=70).split()
    result = dict(zip(tokens[::2], tokens[1::2]))
    move, score, depth = result["bestmove"], int(result["score"]), int(result["depth"])
    solved = abs(score) >= 998903  # same mate-score band as the C++ search
    if depth < puzzle.depth and not solved:
        raise RuntimeError(f"{puzzle.name}: engine exhausted its budget before fixed depth {puzzle.depth}")
    passed = move != "none" and (not puzzle.expected or move == puzzle.expected)
    passed &= move != puzzle.forbidden and (not puzzle.win or score >= 998903)
    if passed and puzzle.immediate:
        rows = [list(row) for row in puzzle.board.split("/")]
        x, y, u, v = map(int, move)
        rows[v][u], rows[y][x] = rows[y][x], "0"
        child = "/".join(map("".join, rows))
        replies = subprocess.check_output([str(engine), "legal", child, "black" if puzzle.turn == "red" else "red"],
                                          text=True, timeout=10)
        passed &= not replies.strip()
    return {"move": move, "score": score, "depth": depth, "solved": passed}


def check_tactics(engine, baseline, candidate):
    """Both models play identical fixtures with one worker and the same ply target."""
    cases = []
    for puzzle in _puzzles():
        before = _probe(engine, baseline, puzzle)
        after = _probe(engine, candidate, puzzle)
        must_solve = puzzle.required or before["solved"]
        cases.append({"id": puzzle.name, "depth": puzzle.depth, "required": must_solve,
                      "baseline": before, "candidate": after, "passed": not must_solve or after["solved"]})
    return {"passed": all(case["passed"] for case in cases), "cases": cases}
