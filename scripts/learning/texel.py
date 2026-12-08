"""Fit additive, red-relative C++ evaluation weights from adjudicated games."""

import hashlib
import json
import math
import random
import re
import subprocess
from collections import Counter
from pathlib import Path


FEATURES = (
    "rook_mobility", "horse_mobility", "cannon_rook_target", "cannon_minor_target",
    "exposed_rook", "exposed_minor", "high_pawn", "low_pawn", "protected_pawn",
    "king_support",
)
MODEL_VERSION = "xiangqi-eval-v1"
OUTCOMES = {"1-0": 1.0, "1/2-1/2": 0.5, "0-1": 0.0}
BOARD = re.compile(r"[0-9a-e]{9}(?:/[0-9a-e]{9}){9}")
MOVE = re.compile(r"[0-8][0-9][0-8][0-9]")
LOGISTIC_K = math.log(10) / 400
# A 16-point change in every coefficient costs 0.02 in the training objective.
REGULARIZATION = 0.02 / (16 ** 2 * len(FEATURES))


class InsufficientData(ValueError):
    """The records are valid but do not support an independent train/validation split."""


def load_weights(path):
    if path is None:
        return [0.0] * len(FEATURES)
    lines = Path(path).read_text(encoding="utf-8-sig").splitlines()
    if not lines or lines[0].strip() != MODEL_VERSION:
        raise ValueError(f"{path}: expected {MODEL_VERSION}")
    values = {}
    for line in lines[1:]:
        if not line.strip():
            continue
        name, raw = line.split()
        value = float(raw)
        if name not in FEATURES or name in values or not -64 <= value <= 64:
            raise ValueError(f"{path}: invalid weight {line!r}")
        values[name] = value
    if values.keys() != set(FEATURES):
        raise ValueError(f"{path}: incomplete feature set")
    return [values[name] for name in FEATURES]


def _record_paths(inputs):
    if isinstance(inputs, (str, Path)):
        inputs = [inputs]
    paths = set()
    for item in inputs:
        source = Path(item).resolve()
        if source.is_dir():
            source = source / "summary.json"
        if source.name == "summary.json":
            summary = json.loads(source.read_text(encoding="utf-8-sig"))
            for game in summary["games"]:
                paths.add((source.parent / game["file"]).resolve())
        else:
            paths.add(source)
    return sorted(paths)


def _random_key(seed, text):
    return int.from_bytes(hashlib.sha256(f"{seed}\n{text}".encode()).digest(), "big")


def validation_split(group_names, seed):
    """Select holdout groups from the league's full opening pool once."""
    groups = sorted(set(group_names), key=lambda g: (_random_key(seed, g), g))
    if len(groups) < 2:
        raise InsufficientData("Texel fitting needs at least two opening groups")
    return set(groups[:max(1, round(len(groups) * 0.2))])


def _games(inputs, seed, limit, excluded):
    games = []
    seen_lines = set()
    stats = Counter(total_games=0, duplicate_games=0, unfinished_games=0, games_without_samples=0, repeat_position_visits=0,
                    excluded_position_visits=0, overlap_removed_from_validation=0)
    for path in _record_paths(inputs):
        stats["total_games"] += 1
        record = json.loads(path.read_text(encoding="utf-8-sig"))
        game = record.get("learning", {})
        result = game.get("result")
        if result == "*":
            stats["unfinished_games"] += 1
            continue
        if result not in OUTCOMES or not isinstance(game.get("group"), str) or not game["group"]:
            raise ValueError(f"{path}: expected an adjudicated learning record with an opening group")
        unique = {}
        line_hash = hashlib.sha256()
        excluded_visits = repeat_visits = 0
        for ply in game["timeline"]:
            key = (ply["board"], ply["turn"])
            if key[1] not in ("red", "black") or not BOARD.fullmatch(key[0]):
                raise ValueError(f"{path}: invalid board or side to move")
            code = ply.get("code")
            if not isinstance(code, str) or not MOVE.fullmatch(code):
                raise ValueError(f"{path}: invalid move in learning timeline")
            # Hash the entire line before filtering and sampling, including the final move.
            # Score, clock, seat and filesystem path can change in a replay of the same line.
            line_hash.update((key[0] + key[1] + code).encode("ascii"))
            if key in excluded:
                excluded_visits += 1
            elif key in unique:
                repeat_visits += 1
            else:
                unique[key] = None
        identity = (game["group"], result, line_hash.digest())
        if identity in seen_lines:
            stats["duplicate_games"] += 1
            continue
        seen_lines.add(identity)
        stats["excluded_position_visits"] += excluded_visits
        stats["repeat_position_visits"] += repeat_visits
        positions = list(unique)
        if not positions:
            stats["games_without_samples"] += 1
            continue
        if len(positions) > limit:
            # Sample evenly along the played line. The seed follows the actual
            # game, so moving an archive to a different directory changes nothing.
            ident = " ".join(board + side for board, side in positions)
            rng = random.Random(_random_key(seed, ident))
            n = len(positions)
            positions = [positions[rng.randrange(i*n//limit, (i+1)*n//limit)] for i in range(limit)]
        games.append((game["group"], result, positions))
    return games, stats


def _extract(engine, positions):
    positions = sorted(set(positions))
    result = {}
    for begin in range(0, len(positions), 4096):
        batch = positions[begin:begin + 4096]
        process = subprocess.run(
            [str(Path(engine).resolve()), "features"], text=True, capture_output=True,
            input="".join(f"{board} {side}\n" for board, side in batch), check=False,
        )
        if process.returncode:
            raise RuntimeError(f"C++ feature extraction failed: {process.stderr.strip()}")
        lines = process.stdout.splitlines()
        if len(lines) != len(batch) + 1 or lines[0].split() != ["base", *FEATURES]:
            raise ValueError("unexpected C++ feature header or row count")
        for position, line in zip(batch, lines[1:]):
            row = tuple(map(int, line.split()))
            if len(row) != len(FEATURES) + 1:
                raise ValueError("unexpected C++ feature count")
            result[position] = (row[0], tuple((i, x) for i, x in enumerate(row[1:]) if x))
    return result


def _rows(games, features):
    # For each game all its samples together carry precisely one game's weight.
    rows = []
    for _, result, positions in games:
        target = OUTCOMES[result]
        mass = 1.0 / (len(games) * len(positions))
        for key in positions:
            base, vector = features[key]
            rows.append((base, vector, target, mass))
    return rows


def _loss(rows, weights, *, rounded=False, gradient=None):
    total = 0.0
    for base, vector, target, mass in rows:
        adjustment = sum(weights[i] * x for i, x in vector)
        score = base + (math.floor(adjustment + 0.5) if rounded else adjustment)
        exp = math.exp(-abs(LOGISTIC_K * score))
        predicted = (1 if score >= 0 else exp) / (1 + exp)
        error = predicted - target
        total += mass * error * error
        if gradient is not None:
            factor = 2 * mass * LOGISTIC_K * error * predicted * (1 - predicted)
            for i, x in vector:
                gradient[i] += factor * x
    return total


def _fit(rows, prior):
    weights = prior.copy()
    # Scale the gradient by each feature's weighted second moment so that a
    # rook mobility count and a rare king-support flag can be fitted together.
    scale = [2 * REGULARIZATION] * len(weights)
    for _, vector, _, mass in rows:
        for i, x in vector:
            scale[i] += mass * (LOGISTIC_K * x) ** 2 / 8

    def penalty(w):
        return REGULARIZATION * sum((a - b) ** 2 for a, b in zip(w, prior))

    steps = 0
    for _ in range(80):
        gradient = [2 * REGULARIZATION * (a - b) for a, b in zip(weights, prior)]
        objective = _loss(rows, weights, gradient=gradient) + penalty(weights)
        step = 1.0
        while step >= 1 / 1024:
            candidate = [min(64.0, max(-64.0, w - step * g / s))
                         for w, g, s in zip(weights, gradient, scale)]
            if _loss(rows, candidate) + penalty(candidate) < objective - 1e-10:
                weights = candidate
                steps += 1
                break
            step /= 2
        else:
            break
    return [round(x, 8) for x in weights], steps


def train(engine, records, output_dir, *, baseline=None, seed=1,
          max_positions_per_game=32, exclude_positions=(), validation_groups=None):
    """Train on game files, arena summaries or arena directories. Return the report."""
    if max_positions_per_game < 1:
        raise ValueError("max_positions_per_game must be positive")
    prior = load_weights(baseline)
    games, stats = _games(records, seed, max_positions_per_game, set(exclude_positions))
    holdout = (validation_split((g[0] for g in games), seed) if validation_groups is None
               else set(validation_groups))
    training = [g for g in games if g[0] not in holdout]
    if not training:
        raise InsufficientData("no sampled, completed games from training groups")
    if not any(g[0] in holdout for g in games):
        raise InsufficientData("no sampled, completed games from validation groups")
    train_positions = {key for _, _, positions in training for key in positions}
    validation = []
    for group, result, positions in games:
        if group in holdout:
            novel = [p for p in positions if p not in train_positions]
            stats["overlap_removed_from_validation"] += len(positions) - len(novel)
            if novel:
                validation.append((group, result, novel))
    if not validation:
        raise InsufficientData("no independent validation positions after removing training-set overlap")
    features = _extract(engine, train_positions | {p for _, _, keys in validation for p in keys})
    train_rows = _rows(training, features)
    validation_rows = _rows(validation, features)
    fitted, steps = _fit(train_rows, prior)
    report = {
        "version": 1, "seed": seed, "method": "Texel", "perspective": "red",
        "score_scale": 400, "regularization_per_squared_weight": REGULARIZATION,
        "max_positions_per_game": max_positions_per_game, "optimizer_steps": steps,
        "samples": {**stats, "feature_positions": len(features), "train": len(train_rows),
                    "validation": len(validation_rows)},
        "split": {"train_groups": sorted({g[0] for g in training}), "validation_groups": sorted({g[0] for g in validation}),
                  "train_games": len(training), "validation_games": len(validation),
                  "train_results": dict(Counter(g[1] for g in training)),
                  "validation_results": dict(Counter(g[1] for g in validation))},
        "loss": {name: {"baseline": _loss(rows, prior, rounded=True),
                        "candidate": _loss(rows, fitted, rounded=True)}
                 for name, rows in (("train", train_rows), ("validation", validation_rows))},
        "weights": {name: {"baseline": a, "candidate": b}
                    for name, a, b in zip(FEATURES, prior, fitted)},
    }
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    model_path, report_path = output / "candidate.weights", output / "training.json"
    if model_path.exists() or report_path.exists():
        raise FileExistsError(f"Texel outputs already exist in {output}")
    with model_path.open("x", encoding="utf-8") as f:
        print(MODEL_VERSION, file=f)
        for name, weight in zip(FEATURES, fitted):
            print(f"{name} {weight:.8f}", file=f)
    with report_path.open("x", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2, allow_nan=False)
        f.write("\n")
    return report
