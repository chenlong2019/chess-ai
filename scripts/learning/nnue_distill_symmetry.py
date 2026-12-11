"""Distil four rule-equivalent views of the frozen v3 network into one output head."""
import argparse
import json
from pathlib import Path

import numpy as np

from nnue_teacher import sha
from nnue_train import (ACTIVATION, DIVISOR, WIDTH, Evaluator, active_indices, atomic_write,
                        engine_scores, initialize_from_export, pack_model, symmetries)
from nnue_train_pairs import read_rows
from openings import read_json


def frozen_samples(root, model):
    report = read_json(root / "nnue-v3/training.json")
    pairs = root / "nnue-v3/decision-pairs.jsonl"
    replay = root / "nnue-v2/positions.jsonl"
    prior = root / "nnue-v2/report.json"
    if sha(model) != report["sha256"] or any(sha(path) != report["inputs"][key]
            for path, key in [(pairs, "pairs"), (replay, "replay"), (prior, "prior_report")]):
        raise ValueError("Model or training inputs differ from the frozen v3 split")
    parents = [p for p in read_rows(pairs) if p["split"] == "train"]
    groups = set(read_json(prior)["split"]["train_groups"])
    originals = [row for row in read_rows(replay) if set(row["groups"]) <= groups]
    if len(parents) != report["trainParents"] or len(originals) != report["originalReplayPositions"]:
        raise ValueError("Could not reconstruct the v3 training groups")
    return [c for p in parents for c in p["choices"]], originals


def training_matrix(samples, weights, engine, model):
    # Keep all four views of a board adjacent. Convert to the same colour's
    # perspective before averaging, then return each target to Red's perspective.
    views = [v for row in samples for v in symmetries(row["board"], row["turn"])]
    signs = np.array([s for _, _, s in views]).reshape(-1, 4)
    base, _, raw = engine_scores(engine, views, model).T
    scores = engine_scores(engine, views, model, search_score=True)[:, 2]
    target = ((scores.reshape(-1, 4) * signs).mean(axis=1, keepdims=True) * signs).ravel()

    embedding, bias, _, _ = weights
    features = np.empty((len(views), WIDTH + 1))
    for i, (board, turn, _) in enumerate(views):
        active = embedding[active_indices(board, turn)].sum(axis=0, dtype=np.int32)
        features[i, :WIDTH] = np.clip(active + bias, 0, ACTIVATION)
    features[:, -1] = 1  # Output bias in quantized units.
    # Linearize the existing material-compensation guard around v3. Use the
    # actual integer search scores above as targets, even at rounding boundaries.
    residual = raw - base
    damped = (np.sign(base) != np.sign(residual)) & (abs(residual) > 200)
    slope = np.where(damped, 1 - np.clip((abs(base) - 400) / 200, 0, 1) / 2, 1)
    return features * (slope / DIVISOR)[:, None], target - scores


def fit_head(features, errors, sample_weights):
    # Huber fit anchored to the original quantized output. The intercept is in
    # units of 1/64 cp and has a separate, much smaller regularization penalty.
    penalty = np.diag([0.01] * WIDTH + [1e-8])
    update = np.zeros(WIDTH + 1)
    for _ in range(6):
        error = abs(errors - features @ update)
        weight = sample_weights * np.minimum(1, 100 / np.maximum(error, 1e-12))
        weighted = (features * weight[:, None]).T
        update = np.linalg.solve(weighted @ features + penalty, weighted @ errors)
    return np.rint(update).astype(np.int64)


def distil(root, engine, initial):
    model = Evaluator()
    initialize_from_export(model, initial)
    weights = model.quantize()
    children, replay = frozen_samples(root, initial)
    matrices = []
    targets = []
    shares = []
    for rows, share in [(children, 0.6), (replay, 0.4)]:
        features, errors = training_matrix(rows, weights, engine, initial)
        matrices.append(features)
        targets.append(errors)
        shares.append(np.full(len(errors), share / len(errors)))
    delta = fit_head(np.vstack(matrices), np.concatenate(targets), np.concatenate(shares))
    embedding, hidden_bias, old_head, old_bias = weights
    head = old_head.astype(np.int64) + delta[:-1]
    bias = old_bias.astype(np.int64) + delta[-1]
    for tensor, dtype in [(head, np.int16), (bias, np.int32)]:
        if np.any(tensor < np.iinfo(dtype).min) or np.any(tensor > np.iinfo(dtype).max):
            raise ValueError("Output exceeds quantized storage range")
    packed = pack_model((embedding, hidden_bias, head.astype("<i2"), bias.astype("<i4")))
    # XQNNUE3 has the v1 input tower and a second output for sparse endgames.
    return b"XQNNUE3\0" + packed[8:] + old_head.tobytes() + old_bias.tobytes()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("play/learning"))
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--initial", type=Path, default=Path("modules/xiangqi-engine/models/xiangqi-v3.nnue"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.suffix != ".nnue" or args.output.resolve() in (args.initial.resolve(), args.engine.resolve()):
        parser.error("Choose a separate .nnue output file")
    atomic_write(args.output, distil(args.root, args.engine, args.initial))
    print(json.dumps({"file": str(args.output), "sha256": sha(args.output)}))
