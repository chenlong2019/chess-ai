"""Check the model interchange and that search uses the same features as the trainer."""
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile


def run(*args, stdin=""):
    return subprocess.check_output([sys.argv[1], *map(str, args)], input=stdin, text=True)


def main():
    parent = "000c00000/000000000/000000000/000000000/000000000/000000000/000000000/010000000/000000000/000005000"
    child = parent.replace("000000000/010000000", "010000000/000000000")
    lines = run("features", stdin=f"{child} black\nstart red\n").splitlines()
    names = lines[0].split()[1:]
    base, *features = map(int, lines[1].split())
    assert base == int(run("eval", child, "black"))
    assert all(int(n) == 0 for n in lines[2].split()[1:])
    with tempfile.TemporaryDirectory() as folder:
        weights = Path(folder) / "model.weights"
        deltas = [1.5 if name == "rook_mobility" else 0.0 for name in names]
        model = "xiangqi-eval-v1\n" + "".join(f"{name} {v}\n" for name, v in zip(names, deltas))
        weights.write_text(model, encoding="ascii")
        expected = base + math.floor(sum(n * d for n, d in zip(features, deltas)) + 0.5)
        assert expected != base
        assert expected == int(run("eval", child, "black", "--weights", weights))
        # The child is quiet and has no captures, so depth one returns its static score.
        legal = run("legal", parent, "red").split()
        assert "1716" in legal
        flags = [flag for m in legal if m != "1716" for flag in ("--ban", m)]
        tokens = run("search", parent, "red", 1, 5000, 1, "--no-root-graph", *flags, "--weights", weights).split()
        assert tokens[:4] == ["bestmove", "1716", "score", str(expected)]
        # Preserve v1 (including explicit zero weights) and JS feature parity.
        # The classical search has a different score for a lone rook.
        weights.write_text(model.replace("1.5", "0.0"), encoding="ascii")
        raw = run("search", parent, "red", 1, 5000, 1, "--no-root-graph", *flags, "--weights", weights).split()
        diag = json.loads(run("search", parent, "red", 1, 5000, 1, "--no-root-graph",
                              "--diagnostics", "lite", "--weights", weights))
        assert "classicalPhase" not in diag["position"]
        calibrated = int(run("eval", child, "black", "--search-score"))
        plain = run("search", parent, "red", 1, 5000, 1, "--no-root-graph", *flags).split()
        assert calibrated == base + 100 and int(plain[3]) == calibrated and int(raw[3]) == base
        for bad in (model.replace("1.5", "nan"), model.replace("1.5", "65"),
                    model + f"{names[0]} 2\n", "xiangqi-eval-v1\n", model.replace("-v1", "-v0")):
            weights.write_text(bad, encoding="ascii")
            assert subprocess.run([sys.argv[1], "eval", child, "black", "--weights", str(weights)],
                                  capture_output=True).returncode != 0


if __name__ == "__main__":
    main()
