"""Distil red-relative teacher scores into the XQNNUE1 residual evaluator."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile

import numpy as np
import torch
from torch import nn

from texel import BOARD, validation_split


FEATURES, WIDTH, DIVISOR = 1261, 128, 64
KING_FILE_FEATURES = FEATURES + 2 * 3 * 4 * 90
MODEL_MAGIC = {FEATURES: b"XQNNUE1\0", KING_FILE_FEATURES: b"XQNNUE2\0"}
ACTIVATION = 127
CP_SCALE = 400.0
RESIDUAL_LIMIT = 4000
OTHER_COLOUR = str.maketrans("123456789abcde", "89abcde1234567")


def symmetries(board, turn):
    """Return (board, turn, red-score multiplier) for exact rule symmetries."""
    ranks = board.split("/")
    mirror = "/".join(rank[::-1] for rank in ranks)
    opposite = "black" if turn == "red" else "red"
    return ((board, turn, 1), (mirror, turn, 1),
            (board[::-1].translate(OTHER_COLOUR), opposite, -1),
            (mirror[::-1].translate(OTHER_COLOUR), opposite, -1))


def class_key(board, turn):
    return min((b, t) for b, t, _ in symmetries(board, turn))


def partition_labels(path, seed, holdout=None, challenge=(), exclude_train=(), exclude_challenge=(), exclude_valid=()):
    # Keep one original observation per symmetry class. Track *all* source
    # groups before splitting, even when the teacher file already deduplicated.
    classes = {}
    groups = set()
    count = 0
    with path.open(encoding="utf-8-sig") as stream:
        for i, line in enumerate(stream, 1):
            if not line.strip():
                continue
            row = json.loads(line)
            board, turn, cp = row["board"], row["turn"], row["teacherCpRed"]
            sources = row.get("groups", [row.get("group")])
            if (not isinstance(board, str) or not BOARD.fullmatch(board) or turn not in ("red", "black")
                    or type(cp) is not int or not isinstance(sources, list) or not sources
                    or not all(isinstance(g, str) and g for g in sources)):
                raise ValueError(f"Invalid NNUE sample on line {i}")
            count += 1
            key = class_key(board, turn)
            _, seen = classes.setdefault(key, ((board, turn, cp), set()))
            seen.update(sources)
            groups.update(sources)
    challenge = set(challenge)
    holdout = set(holdout) if holdout is not None else validation_split(groups - challenge, seed)
    if challenge & holdout or not (challenge | holdout) <= groups:
        raise ValueError("Validation/challenge groups overlap or are missing from the labels")
    train, valid, test = [], [], []
    mixed = 0
    for key in sorted(classes):
        row, sources = classes[key]
        if sources <= challenge and key not in exclude_challenge:
            test.append(row)
        elif sources <= holdout and key not in exclude_valid:
            valid.append(row)
        elif sources.isdisjoint(holdout | challenge) and key not in exclude_train:
            train.append(row)
        else:
            mixed += 1
    if not train or not valid or (challenge and not test):
        raise ValueError("Source split has no independent training or validation positions")
    return train, valid, test, {
        "input_rows": count, "symmetry_classes": len(classes), "cross_split_classes_removed": mixed,
        "train_groups": sorted(groups - holdout - challenge), "validation_groups": sorted(holdout),
        "challenge_groups": sorted(challenge), "challenge_positions": len(test),
        "train_positions": len(train), "validation_positions": len(valid)
    }


def split_labels(path, seed):
    train, valid, _, split = partition_labels(path, seed)
    return train, valid, split


def engine_scores(exe, rows, network=None, *, search_score=False):
    """Get material/PST, classical, and optionally raw or search-adjusted NNUE scores."""
    args = [str(exe.resolve()), "nnue-features"]
    if network is not None:
        args.extend(["--nnue", str(network.resolve())])
    if search_score:
        if network is None:
            raise ValueError("A search-adjusted NNUE score requires a network")
        args.append("--search-score")
    result = []
    for i in range(0, len(rows), 4096):
        batch = rows[i:i+4096]
        proc = subprocess.run(args, text=True,
                              input="".join(f"{b} {t}\n" for b, t, _ in batch),
                              capture_output=True, check=True)
        scores = [list(map(int, line.split())) for line in proc.stdout.splitlines()]
        if len(scores) != len(batch) or any(len(row) != (3 if network else 2) for row in scores):
            raise ValueError("Unexpected nnue-features output")
        result.extend(scores)
    return np.asarray(result, dtype=np.int32)


def active_indices(board, turn, features=FEATURES):
    squares = board.replace("/", "")
    indices = [(int(piece, 16) - 1) * 90 + square for square, piece in
               enumerate(squares) if piece != "0"]
    if turn == "black":
        indices.append(FEATURES - 1)
    if features == KING_FILE_FEATURES:
        majors = [(square, "168d".index(p)) for square, p in enumerate(squares) if p in "168d"]
        for side, king in enumerate("5c"):
            rank, file = divmod(squares.find(king), 9)
            palace = range(7, 10) if side == 0 else range(3)
            if rank in palace and 3 <= file <= 5:
                bucket = side * 3 + file - 3
                indices.extend(FEATURES + (bucket * 4 + kind) * 90 + square for square, kind in majors)
    return indices


def inputs(rows, device, features=FEATURES):
    positions = [active_indices(b, t, features) for b, t, _ in rows]
    ids = np.full((len(rows), max(map(len, positions))), features, dtype=np.int64)
    for i, indices in enumerate(positions):
        ids[i, :len(indices)] = indices
    return torch.from_numpy(ids).to(device)


def quantized(tensor, scale, dtype):
    values = np.rint(tensor.detach().cpu().numpy().astype(np.float64) * scale)
    bounds = np.iinfo(dtype)
    if not np.isfinite(values).all() or (values < bounds.min).any() or (values > bounds.max).any():
        raise ValueError("Model coefficient outside representable range")
    return values.astype(dtype)


class Evaluator(nn.Module):
    def __init__(self, features=FEATURES):
        super().__init__()
        if features not in MODEL_MAGIC:
            raise ValueError("Unknown NNUE feature set")
        self.features = features
        self.pieces = nn.Embedding(features + 1, WIDTH, padding_idx=features)
        nn.init.normal_(self.pieces.weight, std=0.025)
        with torch.no_grad():
            self.pieces.weight[FEATURES:].zero_()
        self.hidden_bias = nn.Parameter(torch.full((WIDTH,), 0.25))
        self.output = nn.Linear(WIDTH, 1)
        nn.init.zeros_(self.output.weight)
        nn.init.zeros_(self.output.bias)

    def forward(self, ids):
        accum = self.hidden_bias + self.pieces(ids).sum(dim=1)
        return self.output(accum.clamp(0, 1)).flatten().clamp(-RESIDUAL_LIMIT/CP_SCALE, RESIDUAL_LIMIT/CP_SCALE)

    def quantize(self):
        return (quantized(self.pieces.weight[:self.features], ACTIVATION, "<i2"),
                quantized(self.hidden_bias, ACTIVATION, "<i2"),
                quantized(self.output.weight.flatten(), CP_SCALE*DIVISOR/ACTIVATION, "<i2"),
                quantized(self.output.bias, CP_SCALE*DIVISOR, "<i4"))


def pack_model(weights):
    features = len(weights[0])
    return struct.pack("<8sIII", MODEL_MAGIC[features], features, WIDTH, DIVISOR) + b"".join(w.tobytes() for w in weights)


def initialize_from_export(model, path):
    blob = path.read_bytes()
    header_size = struct.calcsize("<8sIII")
    if len(blob) < header_size:
        raise ValueError("Truncated NNUE header")
    magic, stored, width, divisor = struct.unpack_from("<8sIII", blob)
    expected = header_size + 2 * WIDTH * (stored + 2) + 4
    if (MODEL_MAGIC.get(stored) != magic or stored > model.features or width != WIDTH
            or divisor != DIVISOR or len(blob) != expected):
        raise ValueError("Incompatible NNUE model for warm start")
    words = np.frombuffer(blob, dtype="<i2", offset=header_size, count=(stored + 2) * WIDTH)
    inp, bias, out = np.split(words.astype(np.float32), [stored * WIDTH, (stored + 1)*WIDTH])
    out_bias = struct.unpack_from("<i", blob, len(blob)-4)[0]
    with torch.no_grad():
        model.pieces.weight[stored:].zero_()
        model.pieces.weight[:stored].copy_(torch.from_numpy(inp.reshape(stored, WIDTH) / ACTIVATION))
        model.hidden_bias.copy_(torch.from_numpy(bias / ACTIVATION))
        model.output.weight.copy_(torch.from_numpy(out * (ACTIVATION / (CP_SCALE * DIVISOR))))
        model.output.bias.fill_(out_bias / (CP_SCALE * DIVISOR))
    embedding, *output_params = model.quantize()
    if np.any(embedding[stored:]) or pack_model((embedding[:stored], *output_params)) != blob:
        raise ValueError("Warm-start coefficients failed an exact integer round trip")


def integer_scores(weights, rows, base):
    embedding, bias, output, output_bias = weights
    scores = []
    for (board, turn, _), material in zip(rows, base):
        active = embedding[active_indices(board, turn, len(embedding))].sum(axis=0, dtype=np.int32)
        hidden = np.clip(bias + active, 0, ACTIVATION)
        total = int(output_bias[0]) + int(hidden.astype(np.int64) @ output.astype(np.int64))
        residual = (abs(total) // DIVISOR) * (1 if total >= 0 else -1)
        scores.append(int(material) + max(-RESIDUAL_LIMIT, min(RESIDUAL_LIMIT, residual)))
    return np.asarray(scores, dtype=np.int32)


def metrics(prediction, target):
    error = np.asarray(prediction, dtype=np.float64) - target
    return {"mae_cp": float(np.abs(error).mean()), "rmse_cp": float(np.sqrt(np.square(error).mean()))}


def symmetry_errors(rows, engine, network):
    views = [view for b,t,_ in rows for view in symmetries(b,t)]
    values = engine_scores(engine, views, network)[:,2].reshape(-1,4) * np.array([1,1,-1,-1])
    difference = np.abs(values[:,1:] - values[:,:1])
    return {name: {"mean_abs_cp": float(delta.mean()), "max_abs_cp": int(delta.max())}
            for name, delta in zip(("mirror", "rotate_swap", "mirror_rotate_swap"), difference.T)}


def compare_models(rows, engine, reference_model, candidate, weights, scale):
    material, classical, reference = engine_scores(engine, rows, reference_model).T
    actual = engine_scores(engine, rows, candidate)[:, 2]
    if not np.array_equal(actual, integer_scores(weights, rows, material)):
        raise ValueError("C++ and Python disagree in paired model comparison")
    target = np.array([cp for _,_,cp in rows])
    few = np.array([sum(p in "12689d" for p in b) < 6 for b,_,_ in rows])
    scores = {"classical": classical, "calibrated_classical": classical * scale,
              "v1": reference, "candidate": actual}
    result = {"positions": len(rows), "cpp_integer_parity_positions": len(rows)}
    for name, mask in (("all", np.ones(len(rows), dtype=bool)),
                       ("fewer_than_six_rooks_horses_cannons", few),
                       ("near_equal_abs_cp_below_100", np.abs(target) < 100),
                       ("clear_advantage_abs_cp_at_least_500", np.abs(target) >= 500)):
        if np.any(mask):
            result[name] = {"positions": int(mask.sum()), **{
                k: metrics(values[mask], target[mask]) for k, values in scores.items()}}
    decisive = np.abs(target) >= 100
    result["decisive_direction"] = {"positions": int(decisive.sum()), **{
        name: int((np.sign(values[decisive]) == np.sign(target[decisive])).sum())
        for name, values in (("classical",classical), ("v1", reference), ("candidate", actual))}}
    result["symmetry_error"] = {label: symmetry_errors(rows, engine, model)
                                for label, model in (("v1", reference_model), ("candidate", candidate))}
    return result


def classical_scale(hand, teacher):
    # No intercept: exchanging colours must reverse the calibrated score.
    hand = np.asarray(hand, dtype=np.float64)
    teacher = np.asarray(teacher, dtype=np.float64)
    squared = hand @ hand
    return float((hand @ teacher) / squared) if squared else 0.0


def advantage_sign(teacher, hand, nnue):
    # A predicted draw on a decisively signed teacher position is a miss.
    mask = np.abs(teacher) >= 100
    count = int(mask.sum())
    result = {"minimum_abs_teacher_cp": 100, "positions": count}
    expected = np.sign(teacher[mask])
    for name, prediction in (("classical", hand), ("nnue", nnue)):
        correct = int(np.count_nonzero(np.sign(prediction[mask]) == expected))
        result[name] = {"correct": correct, "accuracy": correct / count if count else None}
    return result


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as scratch:
        name = Path(scratch) / path.name
        with name.open("wb") as temp:
            temp.write(data)
        name.replace(path)


def fit(args):
    # Deterministic CPU replay by default; CUDA also requires a deterministic
    # cuBLAS workspace before its first matrix multiply.
    os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
    torch.manual_seed(args.seed)
    torch.set_num_threads(args.threads)
    torch.use_deterministic_algorithms(True)
    device = torch.device(args.device)
    holdout = None
    legacy = []
    exclude_train, exclude_valid = set(), set()
    if args.split_report:
        frozen = json.loads(args.split_report.read_text(encoding="utf-8"))
        holdout = frozen["split"]["validation_groups"]
        if args.reference_labels:
            digest = hashlib.sha256(args.reference_labels.read_bytes()).hexdigest()
            if digest != frozen["labels_sha256"]:
                raise ValueError("Reference labels differ from the frozen report")
            prior_train, legacy, _, _ = partition_labels(args.reference_labels, args.seed, holdout)
            exclude_train = {class_key(b,t) for b,t,_ in legacy}
            exclude_valid = {class_key(b,t) for b,t,_ in prior_train}
    train, valid, test, split = partition_labels(args.labels, args.seed, holdout, args.challenge_group,
                                                exclude_train, exclude_train | exclude_valid, exclude_valid)
    augmented = []
    originals = []
    for board, turn, cp in train:
        originals.append(len(augmented))
        seen = set()
        for b, t, sign in symmetries(board, turn):
            if (b, t) not in seen:
                seen.add((b, t))
                augmented.append((b, t, sign * cp))
    train_ids = inputs(augmented, device)
    train_base, train_hand = engine_scores(args.engine, augmented).T
    cp = np.asarray([x[2] for x in augmented], dtype=np.float32)
    targets = torch.from_numpy(((cp - train_base) / CP_SCALE).astype(np.float32)).to(device)
    model = Evaluator().to(device)
    if args.initialize:
        initialize_from_export(model, args.initialize)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    for _ in range(args.epochs):
        order = torch.randperm(len(augmented), device=device)
        for batch in order.split(args.batch_size):
            optimizer.zero_grad(set_to_none=True)
            loss = nn.functional.smooth_l1_loss(model(train_ids[batch]), targets[batch], beta=0.5)
            loss.backward()
            optimizer.step()
    # The held-out data is first evaluated after all predefined training epochs.
    model.eval()
    valid_ids = inputs(valid, device)
    with torch.no_grad():
        float_residual = torch.cat([model(part) for part in valid_ids.split(args.batch_size)]).cpu().numpy() * CP_SCALE
    base, hand = engine_scores(args.engine, valid).T
    labels = np.asarray([x[2] for x in valid], dtype=np.float64)
    weights = model.quantize()
    artifact = pack_model(weights)
    predicted = integer_scores(weights, valid, base)
    # Estimate the calibration from the original examples, once per class.
    scale = classical_scale(train_hand[originals], [x[2] for x in train])
    scores = dict(material_pst=base, classical=hand, calibrated_classical=hand * scale,
                  float_nnue=base + float_residual, nnue=predicted)
    report = {
        "format": "XQNNUE1", "inputs": FEATURES, "hidden": WIDTH, "model_bytes": len(artifact),
        "model_sha256": hashlib.sha256(artifact).hexdigest(), "labels_sha256": hashlib.sha256(args.labels.read_bytes()).hexdigest(),
        "target": "teacherCpRed", "split": split, "train_rows_after_augmentation": len(augmented),
        "settings": {"seed": args.seed, "epochs": args.epochs, "learning_rate": args.lr, "batch_size": args.batch_size,
                     "device": str(device), "threads": args.threads, "torch_version": torch.__version__,
                     "initial_model_sha256": hashlib.sha256(args.initialize.read_bytes()).hexdigest() if args.initialize else None},
        "holdout": {name: metrics(scoreset, labels) for name, scoreset in scores.items()},
        "classical_calibration": {"scale": scale, "intercept": 0, "training_positions": len(train)},
        "holdout_advantage_sign": advantage_sign(labels, hand, predicted),
        "quantization_mae_cp": float(np.abs(predicted - scores["float_nnue"]).mean()),
        "parity_examples": [
            {"board": b, "turn": t, "teacher_cp_red": teacher, "base": int(material), "nnue_cp_red": int(score)}
            for (b,t,teacher),material,score in zip(valid[:12], base[:12], predicted[:12])],
    }
    few_majors = np.asarray([sum(p in "12689d" for p in board) < 6 for board, _, _ in valid])
    report["holdout_by_material"] = {}
    for label, mask in [("fewer_than_six_rooks_horses_cannons", few_majors),
                        ("at_least_six_rooks_horses_cannons", ~few_majors)]:
        if mask.any():
            report["holdout_by_material"][label] = {
                "positions": int(mask.sum()),
                **{name: metrics(pred[mask], labels[mask]) for name, pred in scores.items()},
            }
    args.model.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.model.parent) as scratch:
        candidate = Path(scratch) / "candidate.nnue"
        candidate.write_bytes(artifact)
        native = engine_scores(args.engine, valid, candidate)[:, 2]
        if not np.array_equal(native, predicted):
            i = np.flatnonzero(native != predicted)[0]
            raise ValueError(f"Native NNUE mismatch at {valid[i][:2]}: C++={native[i]}, Python={predicted[i]}")
        if args.reference_model:
            report["reference_model_sha256"] = hashlib.sha256(args.reference_model.read_bytes()).hexdigest()
            assessments = {"frozen_groups_current_teacher": valid}
            if test:
                assessments["unseen_challenge"] = test
            if legacy:
                assessments["v1_exact_holdout_original_teacher"] = legacy
            report["comparison"] = {
                name: compare_models(rows, args.engine, args.reference_model, candidate, weights, scale)
                for name, rows in assessments.items()
            }
        candidate.replace(args.model)
    report["cpp_integer_parity_positions"] = len(native)
    atomic_write(args.report, (json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8"))
    return report


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--labels", type=Path, required=True)
    cli.add_argument("--engine", type=Path, required=True)
    cli.add_argument("--model", type=Path, required=True)
    cli.add_argument("--report", type=Path, required=True)
    cli.add_argument("--seed", type=int, default=1)
    cli.add_argument("--epochs", type=int, default=24)
    cli.add_argument("--batch-size", type=int, default=256)
    cli.add_argument("--lr", type=float, default=0.002)
    cli.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    cli.add_argument("--threads", type=int, default=1)
    cli.add_argument("--split-report", type=Path, help="Pin validation groups from an earlier training report")
    cli.add_argument("--reference-labels", type=Path, help="Original labels matching the frozen split report")
    cli.add_argument("--reference-model", type=Path, help="Evaluate the earlier network on the same held-out rows")
    cli.add_argument("--initialize", type=Path, help="Initialize training from an existing XQNNUE1 export")
    cli.add_argument("--challenge-group", action="append", default=[], help="Withhold this source for final comparison")
    args = cli.parse_args()
    if min(args.epochs, args.batch_size, args.threads) < 1 or not np.isfinite(args.lr) or args.lr <= 0:
        cli.error("Epochs, batch size, thread count and learning rate must be positive")
    if args.reference_labels and (not args.split_report or not args.reference_model):
        cli.error("Reference labels require --split-report and --reference-model")
    if args.challenge_group and not args.reference_model:
        cli.error("Challenge groups require --reference-model")
    sources = [p.resolve() for p in (args.labels,args.engine,args.reference_model,args.reference_labels,args.split_report,args.initialize) if p]
    if args.model.resolve() == args.report.resolve() or {args.model.resolve(),args.report.resolve()} & set(sources):
        cli.error("Output model and report must be distinct and cannot overwrite input files")
    report = fit(args)
    print(json.dumps({"split": report["split"], "holdout": report["holdout"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
