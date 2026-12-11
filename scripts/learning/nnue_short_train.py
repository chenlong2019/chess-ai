"""Compare output-only and shared-tower updates on the same one-second disagreements."""
import argparse
import json
from pathlib import Path
import tempfile

import numpy as np
import torch
from torch.nn import functional as F

from nnue_teacher import sha
from nnue_train import (ACTIVATION, CP_SCALE, DIVISOR, FEATURES, MODEL_MAGIC, RESIDUAL_LIMIT,
                        WIDTH, Evaluator, atomic_write, engine_scores, initialize_from_export,
                        inputs, integer_scores, pack_model)
from nnue_train_pairs import family_keys, read_rows, siblings, validate_parent


MAGIC = b"XQNNUE3\0"
HEAD_BYTES = WIDTH * 2 + 4


def is_sparse(board):
    return sum(p in "126789de" for p in board) <= 3


def export(model, sparse_head):
    return MAGIC + pack_model(model.quantize())[8:] + sparse_head


def warm_start(path, scratch):
    data = path.read_bytes()
    if data[:8] != MAGIC:
        raise ValueError("Expected the two-head v4 format")
    ordinary = scratch / "ordinary.nnue"
    ordinary.write_bytes(MODEL_MAGIC[FEATURES] + data[8:-HEAD_BYTES])
    model = Evaluator()
    initialize_from_export(model, ordinary)
    tail = data[-HEAD_BYTES:]
    if export(model, tail) != data:
        raise ValueError("Warm start did not reproduce v4 byte for byte")
    return model, tail


def sparse_parameters(tail):
    weights = np.frombuffer(tail, "<i2", WIDTH).copy()
    bias = np.frombuffer(tail, "<i4", 1, offset=2 * WIDTH).copy()
    return weights, bias


def guarded_scores(model, ids, base, sparse, head, bias):
    hidden = (model.hidden_bias + model.pieces(ids).sum(dim=1)).clamp(0, 1)
    output = torch.where(sparse, hidden @ head + bias, model.output(hidden).flatten())
    residual = output.clamp(-RESIDUAL_LIMIT/CP_SCALE, RESIDUAL_LIMIT/CP_SCALE)
    compensation = (residual.abs() - 200/CP_SCALE).clamp_min(0)
    imbalance = ((base.abs() - 400/CP_SCALE) / (200/CP_SCALE)).clamp(0, 1)
    discount = torch.where(base * residual < 0, compensation * imbalance / 2, 0)
    return base + residual - residual.sign() * discount


def verify_native(model, tail, rows, base, expected):
    weights = model.quantize()
    raw = integer_scores(weights, rows, base)
    sparse = [i for i, (board, _, _) in enumerate(rows) if is_sparse(board)]
    if sparse:
        endgame = (*weights[:2], *sparse_parameters(tail))
        raw[sparse] = integer_scores(endgame, [rows[i] for i in sparse], base[sparse])
    residual = raw - base
    excess = np.maximum(abs(residual) - 200, 0)
    discount = (excess - excess // 2) * np.clip(abs(base) - 400, 0, 200) // 200
    guarded = raw - np.where(np.sign(base) != np.sign(residual), np.sign(residual) * discount, 0)
    if not np.array_equal(guarded, expected):
        raise ValueError("Native and integer guarded search scores differ")


def metrics(parents, scores):
    truth = np.array([[c["teacherCpRed"] for c in p["choices"]] for p in parents])
    prediction = np.asarray(scores).reshape(truth.shape)
    errors = prediction - truth
    side = np.array([1 if p["turn"] == "red" else -1 for p in parents])[:, None]
    best = prediction * side == (prediction * side).max(axis=1, keepdims=True)
    loss = (truth * side).max(axis=1) - (truth * side * best).sum(axis=1) / best.sum(axis=1)
    return {"gapMaeCp": float(abs(errors[:, 0] - errors[:, 1]).mean()),
            "meanRegretCp": float(loss.mean()), "childMaeCp": float(abs(errors).mean())}


def selection(score):
    return score["gapMaeCp"], score["meanRegretCp"], score["epoch"]


def load_split(train_path, dev_path):
    train, dev = (read_rows(path) for path in (train_path, dev_path))
    if not train or not dev:
        raise ValueError("Empty split")
    for parents in (train, dev):
        if len({p["sourceId"] for p in parents}) != len(parents):
            raise ValueError("Duplicate game within split")
        for p in parents:
            validate_parent(p)
            if len(p["choices"]) != 2:
                raise ValueError("A disagreement must have exactly two independently judged choices")
    for field in ("group", "sourceId"):
        if {p[field] for p in train} & {p[field] for p in dev}:
            raise ValueError(f"Training and development share {field}")
    if set().union(*(family_keys(p) for p in train)) & set().union(*(family_keys(p) for p in dev)):
        raise ValueError("Training and development share a position or symmetry")
    return train, dev


def train_arm(arm, data, dev, dev_rows, base_dev, args, cfg, scratch):
    ids, base, sparse, truth, links = data
    model, tail = warm_start(args.initial, scratch)
    initial_weights = model.quantize()
    weights, offset = sparse_parameters(tail)
    head = torch.from_numpy(weights).float() * (ACTIVATION / (DIVISOR * CP_SCALE))
    bias = float(offset[0]) / (DIVISOR * CP_SCALE)
    train_tower = arm == "full"
    model.pieces.requires_grad_(train_tower)
    model.hidden_bias.requires_grad_(train_tower)
    groups = [{"params": model.output.parameters(), "lr": cfg["outputLr"]}]
    if train_tower:
        groups.append({"params": [model.pieces.weight, model.hidden_bias], "lr": cfg["towerLr"]})
    optimizer = torch.optim.Adam(groups)
    rng = torch.Generator().manual_seed(cfg["seed"])
    candidate = scratch / "candidate.nnue"
    destination = args.out / (arm + ".nnue")
    history = []
    best = None
    for epoch in range(1, max(cfg["epochs"]) + 1):
        for batch in torch.randperm(len(links), generator=rng).split(cfg["batchPairs"]):
            idx = links[batch].flatten()
            pred = guarded_scores(model, ids[idx], base[idx], sparse[idx], head, bias).reshape(-1, 2)
            target = truth[idx].reshape(-1, 2)
            delta = F.smooth_l1_loss(pred[:, 0]-pred[:, 1], target[:, 0]-target[:, 1], beta=0.25)
            absolute = F.smooth_l1_loss(pred, target, beta=0.5)
            optimizer.zero_grad(set_to_none=True)
            (delta + 0.25 * absolute).backward()
            optimizer.step()
        if epoch in cfg["epochs"]:
            candidate.write_bytes(export(model, tail))
            native = engine_scores(args.engine, dev_rows, candidate, search_score=True)[:, 2]
            verify_native(model, tail, dev_rows, base_dev, native)
            current = {"epoch": epoch, **metrics(dev, native)}
            history.append(current)
            if best is None or selection(current) < selection(best):
                best = current
                atomic_write(destination, candidate.read_bytes())
                changed = [int(np.count_nonzero(a != b)) for a, b in zip(initial_weights, model.quantize())]
    return {"selected": best, "checkpoints": history, "sha256": sha(destination),
            "changedCoefficients": dict(zip(("input", "hiddenBias", "normalOutput", "normalBias"),
                                           changed)), "sparseOutputChanged": False}


def run(args):
    cfg = json.loads(args.protocol.read_bytes())
    if sha(args.initial) != cfg["baseSha256"]:
        raise ValueError("Unexpected initial checkpoint")
    args.out.mkdir(parents=True, exist_ok=True)
    torch.set_num_threads(1)
    torch.manual_seed(cfg["seed"])
    torch.use_deterministic_algorithms(True)
    train, dev = load_split(args.train, args.dev)
    rows, links = siblings(train, True)
    dev_rows, _ = siblings(dev, False)
    train_base = engine_scores(args.engine, rows)[:, 0]
    base, classical, v4 = engine_scores(args.engine, dev_rows, args.initial, search_score=True).T
    data = (inputs(rows, "cpu"), torch.from_numpy(train_base).float() / CP_SCALE,
            torch.tensor([is_sparse(board) for board, _, _ in rows]),
            torch.tensor([cp for _, _, cp in rows], dtype=torch.float32) / CP_SCALE, links)
    with tempfile.TemporaryDirectory(dir=args.out) as folder:
        scratch = Path(folder)
        initial_model, sparse_head = warm_start(args.initial, scratch)
        verify_native(initial_model, sparse_head, dev_rows, base, v4)
        arms = {name: train_arm(name, data, dev, dev_rows, base, args, cfg, scratch)
                for name in ("head-only", "full")}
    primary = min(arms, key=lambda name: selection(arms[name]["selected"]))
    # Measure the chosen checkpoints on the original training positions to distinguish fit
    # from generalization. These metrics do not enter either checkpoint or arm selection.
    original, _ = siblings(train, False)
    _, train_hand, train_v4 = engine_scores(args.engine, original, args.initial, search_score=True).T
    train_metrics = {"classical": metrics(train, train_hand), "v4": metrics(train, train_v4)}
    for name in arms:
        scores = engine_scores(args.engine, original, args.out / (name + ".nnue"), search_score=True)
        train_metrics[name] = metrics(train, scores[:, 2])
    report = {"inputs": {name: sha(getattr(args, name)) for name in ("protocol","initial","engine","train","dev")},
              "trainParents": len(train), "devParents": len(dev), "augmentedPairs": len(links),
              "sparseChildrenTrain": sum(is_sparse(c["board"]) for p in train for c in p["choices"]),
              "sparseChildrenDev": sum(is_sparse(r[0]) for r in dev_rows), "nativeParityChildren": len(dev_rows),
              "torch": str(torch.__version__), "numpy": np.__version__, "devClassical": metrics(dev, classical),
              "devV4": metrics(dev, v4), "arms": arms, "primary": primary, "train": train_metrics}
    atomic_write(args.out / "training.json", (json.dumps(report, indent=2, allow_nan=False)+"\n").encode())
    return report


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for option in ("engine", "train", "dev", "out"):
        cli.add_argument("--" + option, type=Path, required=True)
    cli.add_argument("--initial", type=Path, default=Path("modules/xiangqi-engine/models/xiangqi-v4.nnue"))
    cli.add_argument("--protocol", type=Path, default=Path(__file__).with_name("nnue_short_protocol.json"))
    print(json.dumps(run(cli.parse_args()), indent=2))
