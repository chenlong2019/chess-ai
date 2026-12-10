"""Warm-start a Xiangqi NNUE on equally judged siblings and replay earlier teacher labels."""
import argparse
from collections import Counter
from itertools import combinations
import json
from pathlib import Path
import tempfile

import numpy as np
import torch
from torch.nn import functional as F

from nnue_teacher import sha
from nnue_teacher_v2 import play
from nnue_train import (CP_SCALE, FEATURES, KING_FILE_FEATURES, Evaluator, atomic_write, class_key, engine_scores,
                        initialize_from_export, inputs, integer_scores, pack_model, symmetries)
from openings import BOARD, read_json
from texel import validation_split


def read_rows(path):
    with path.open(encoding="utf-8-sig") as stream:
        return [json.loads(line) for line in stream if line.strip()]


def pos_key(row):
    return class_key(row["board"], row["turn"])


def family_keys(parent):
    return {pos_key(row) for row in [parent, *parent["choices"]]}


def verify_external_holdouts(paths, train, replay, replay_groups):
    if not paths:
        return {}
    train_keys = {class_key(b, t) for b, t, _ in replay}.union(*(family_keys(p) for p in train))
    source_ids = {p["sourceId"] for p in train}
    groups = replay_groups | {p["group"] for p in train}
    checked = {}
    for path in paths:
        held = read_rows(path)
        # Canonicalize roots and all legal children, including alternatives the
        # two networks may not select in the eventual timed search.
        keys = {pos_key(p) for p in held}
        for p in held:
            for move in p["legalMoves"]:
                b, t, _ = play(p["board"], p["turn"], *map(int, move))
                keys.add(class_key(b, t))
        if keys & train_keys or any(p["sourceId"] in source_ids or p["group"] in groups for p in held):
            raise ValueError(f"Holdout overlaps training by group, source or board: {path}")
        checked[str(path)] = {"sha256": sha(path), "roots": len(held), "rootAndChildClasses": len(keys)}
    return checked


def validate_parent(parent):
    board, turn = parent["board"], parent["turn"]
    if not BOARD.fullmatch(board) or turn not in ("red", "black") or not parent["group"]:
        raise ValueError("Invalid training parent")
    choices = parent["choices"]
    if len({c["move"] for c in choices}) != len(choices) or len(choices) < 2:
        raise ValueError("Need at least two distinct moves from one parent")
    for c in choices:
        move = c["move"]
        if len(move) != 4 or not move.isascii() or not move.isdigit() or max(move[0], move[2]) > "8":
            raise ValueError("Bad training move")
        child, side, _ = play(board, turn, *map(int, move))
        if (child, side) != (c["board"], c["turn"]) or type(c["teacherCpRed"]) is not int:
            raise ValueError("Child or red-relative teacher score does not match the parent")


def split_data(parents, old_rows, split, blocked, seed):
    eligible = []
    seen = set()
    for p in parents:
        validate_parent(p)
        key = pos_key(p)
        if key in seen:
            raise ValueError("Duplicate or symmetrical training parent")
        seen.add(key)
        if not family_keys(p) & blocked:
            eligible.append(p)
    # The source split is fixed before rule/overlap filtering. A lost group must
    # not silently change which other families are used for development.
    dev_groups = validation_split([p["group"] for p in parents], seed)
    for p in parents:
        if "split" in p and p["split"] != ("dev" if p["group"] in dev_groups else "train"):
            raise ValueError("Source split disagrees with the frozen pair dataset")
    dev = [p for p in eligible if p["group"] in dev_groups]
    dev_keys = set().union(*(family_keys(p) for p in dev))
    train = [p for p in eligible if p["group"] not in dev_groups and not family_keys(p) & dev_keys]
    allowed = set(split["train_groups"]) - dev_groups
    excluded_replay = blocked | dev_keys
    replay = [(r["board"], r["turn"], r["teacherCpRed"]) for r in old_rows
              if set(r["groups"]) <= allowed and pos_key(r) not in excluded_replay]
    if not train or not replay or not dev:
        raise ValueError("Insufficient independent training, replay or development groups")
    return train, replay, dev, sorted(dev_groups)


def siblings(parents, augment):
    rows, links = [], []
    for parent in parents:
        children = parent["choices"]
        for view in range(4 if augment else 1):
            offset = len(rows)
            for c in children:
                b, t, sign = symmetries(c["board"], c["turn"])[view]
                rows.append((b, t, sign * c["teacherCpRed"]))
            links.extend(combinations(range(offset, len(rows)), 2))
    return rows, torch.tensor(links, dtype=torch.long)


def tensor_data(rows, engine, features=FEATURES):
    base = engine_scores(engine, rows)[:, 0]
    target = np.asarray([r[2] for r in rows]) - base
    return inputs(rows, "cpu", features), torch.tensor(target/CP_SCALE, dtype=torch.float32)


def fit_epoch(model, optimizer, data, batch_size, delta_weight, replay_weight, generator=None):
    (child_ids, child_targets), links, (replay_ids, replay_targets) = data
    for indices in torch.randperm(len(links), generator=generator).split(batch_size):
        pair = links[indices]
        pred = model(child_ids[pair.flatten()]).reshape(-1, 2)
        target = child_targets[pair]
        # The skip term is fixed, so its contribution cancels from each error.
        absolute = F.smooth_l1_loss(pred, target, beta=0.5)
        delta = F.smooth_l1_loss(pred[:,0]-pred[:,1], target[:,0]-target[:,1], beta=0.25)
        old = torch.randint(len(replay_ids), (len(indices)*2,), generator=generator)
        replay_loss = F.smooth_l1_loss(model(replay_ids[old]), replay_targets[old], beta=0.5)
        optimizer.zero_grad(set_to_none=True)
        (absolute + delta_weight*delta + replay_weight*replay_loss).backward()
        optimizer.step()


def move_metrics(parents, values):
    offset, loss, delta_errors, errors, near = 0, [], [], [], []
    for p in parents:
        children = p["choices"]
        truth = np.array([c["teacherCpRed"] for c in children])
        pred = np.asarray(values[offset:offset+len(children)])
        offset += len(children)
        sign = 1 if p["turn"] == "red" else -1
        pick = int(np.argmax(sign*pred))
        loss.append(int(max(sign*truth) - sign*truth[pick]))
        error = pred - truth
        errors.extend(abs(error))
        near.extend(abs(error[abs(truth) < 100]))
        delta_errors.extend(abs(error[a]-error[b]) for a,b in combinations(range(len(truth)), 2))
    if offset != len(values):
        raise ValueError("Wrong number of child predictions")
    return {"parents": len(loss), "children": offset, "childMaeCp": float(np.mean(errors)),
            "nearEqualChildren": len(near), "nearEqualMaeCp": float(np.mean(near)) if near else None,
            "pairDeltaMaeCp": float(np.mean(delta_errors)), "meanRegretCp": float(np.mean(loss)),
            "severeRegrets": sum(cp >= 150 for cp in loss)}


def benchmark_scores(labels, engine, initial, candidate, reference_name="v2"):
    rows = [(r["board"], r["turn"], r["teacherCpRed"]) for r in labels]
    reference = engine_scores(engine, rows, initial)[:, 2]
    actual = engine_scores(engine, rows, candidate)[:, 2]
    target = np.asarray([cp for _, _, cp in rows])
    masks = {
        "all": np.ones(len(rows), dtype=bool),
        "nearEqual": abs(target) < 100,
        "endgame": np.array([sum(p in "12689d" for p in board) < 6 for board, _, _ in rows]),
    }
    return {name: {"positions": int(mask.sum()),
                   reference_name+"MaeCp": float(abs(reference[mask] - target[mask]).mean()),
                   "candidateMaeCp": float(abs(actual[mask] - target[mask]).mean())}
            for name, mask in masks.items() if mask.any()}


def run(args):
    prior = read_json(args.prior_report)
    continuation = read_json(args.continue_report) if args.continue_report else None
    origin = continuation["sha256"] if continuation else prior["model_sha256"]
    if sha(args.initial) != origin or sha(args.replay) != prior["labels_sha256"]:
        raise ValueError("Initial model or replay differs from frozen training report")
    exclusions = {str(p): sha(p) for p in [*args.exclude, *args.earlier_labels, *args.reviewed, *args.benchmark_labels]}
    if continuation:
        source = continuation["inputs"]
        if (sha(args.pairs) != source["pairs"] or sha(args.prior_report) != source["prior_report"]
                or sha(args.replay) != source["replay"] or args.seed != continuation["seed"]
                or sorted(exclusions.values()) != sorted(continuation["exclusions"].values())):
            raise ValueError("Continuation inputs differ from the original training split")
    torch.manual_seed(args.seed)
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    old = read_rows(args.replay)
    train_groups = set(prior["split"]["train_groups"])
    blocked = {pos_key(r) for r in old if not set(r["groups"]) <= train_groups}
    for path in args.earlier_labels:
        blocked.update(pos_key(r) for r in read_rows(path)
                       if not set(r["groups"]) <= train_groups)
    benchmarks = {path: read_rows(path) for path in args.benchmark_labels}
    blocked.update(pos_key(r) for labels in benchmarks.values() for r in labels)
    # Reserve every reviewed decision and child, including alternative moves never
    # played in the source game. Later training cannot inherit their labels.
    for path in args.reviewed:
        for item in read_rows(path):
            p = item["position"]
            blocked.add(pos_key(p))
            reviews = [item["teacher"]]
            if item.get("severeRecheck"):
                reviews.append(item["severeRecheck"]["teacher"])
            for review in reviews:
                for move in review["forced"]:
                    b, t, _ = play(p["board"], p["turn"], *map(int, move))
                    blocked.add(class_key(b, t))
    reserved_groups = set()
    for path in args.exclude:
        reserved = read_json(path)
        reserved_groups.update(reserved.get("groups", []))
        for entry in reserved["positions"]:
            blocked.add(pos_key(entry) if isinstance(entry, dict) else class_key(*entry))
    parents = read_rows(args.pairs)
    if any(p["group"] in reserved_groups for p in parents):
        raise ValueError("Training pair belongs to a reserved source group")
    old = [r for r in old if reserved_groups.isdisjoint(r["groups"])]
    train, replay, dev, dev_groups = split_data(parents, old, prior["split"], blocked, args.seed)
    if continuation and (len(train) != continuation["trainParents"]
                         or len(replay) != continuation["originalReplayPositions"]
                         or dev_groups != continuation["devGroups"]):
        raise ValueError("Could not reconstruct the original training split")
    reserved_eval = verify_external_holdouts(args.holdout_positions, train, replay, train_groups)
    features = KING_FILE_FEATURES if args.king_files else FEATURES
    rows, links = siblings(train, True)
    augmented = [(board, turn, cp*sign) for b,t,cp in replay for board,turn,sign in symmetries(b,t)]
    data = tensor_data(rows, args.engine, features), links, tensor_data(augmented, args.engine, features)
    dev_rows, _ = siblings(dev, False)
    base, hand, initial_scores = engine_scores(args.engine, dev_rows, args.initial).T
    model = Evaluator(features)
    initialize_from_export(model, args.initial)
    if not np.array_equal(integer_scores(model.quantize(), dev_rows, base), initial_scores):
        raise ValueError("Warm start altered development scores before training")
    # In fixed-budget comparisons model sizes consume different amounts of RNG
    # at initialization; isolate the batch and replay sampling stream.
    generator = torch.Generator().manual_seed(args.seed) if args.fixed_epochs else None
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    history = []
    # Fixed-budget runs export the last epoch; otherwise select by the
    # sibling score-difference error on the development groups.
    best_mae = float("inf")
    for epoch in range(1, args.epochs+1):
        fit_epoch(model, optimizer, data, args.batch_size, args.delta_weight, args.replay_weight, generator)
        weights = model.quantize()
        predicted = integer_scores(weights, dev_rows, base)
        result = move_metrics(dev, predicted)
        history.append({"epoch": epoch, **result})
        if args.fixed_epochs or result["pairDeltaMaeCp"] < best_mae:
            best_mae = result["pairDeltaMaeCp"]
            best = (epoch, pack_model(weights), predicted)
    epoch, artifact, predicted = best
    args.model.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.model.parent) as tmp:
        temp = Path(tmp)/"candidate.nnue"
        temp.write_bytes(artifact)
        actual = engine_scores(args.engine, dev_rows, temp)[:,2]
        if not np.array_equal(actual, predicted):
            raise ValueError("Native and Python integer predictions disagree")
        temp.replace(args.model)
    reference_name = "initial" if continuation else "v2"
    report = {
        "sha256": sha(args.model),
        "inputs": {k: sha(getattr(args, k)) for k in ("pairs", "initial", "replay", "prior_report", "engine")},
        "exclusions": exclusions,
        "featureCount": features, "fixedEpochs": args.fixed_epochs, "holdoutChecks": reserved_eval,
        "seed": args.seed, "learningRate": args.lr, "batchSize": args.batch_size,
        "deltaWeight": args.delta_weight, "replayWeight": args.replay_weight,
        "selectedEpoch": epoch, "blockedClasses": len(blocked), "inputParents": len(parents),
        "trainGroups": dict(Counter(p["group"] for p in train)), "trainParents": len(train),
        "devGroups": dev_groups, "originalReplayPositions": len(replay), "parityChildren": len(actual),
        "dev": {reference_name: move_metrics(dev, initial_scores), "classical": move_metrics(dev, hand),
                "candidate": history[epoch-1]}, "epochs": history,
        "frozenLabelBenchmarks": {str(p): benchmark_scores(labels, args.engine, args.initial, args.model, reference_name)
                                  for p, labels in benchmarks.items()},
    }
    if continuation:
        report["continueReportSha256"] = sha(args.continue_report)
    atomic_write(args.report,(json.dumps(report, indent=2, allow_nan=False)+"\n").encode())
    return report


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("initial","replay","prior-report","pairs","engine","model","report"):
        cli.add_argument("--"+name, type=Path, required=True)
    cli.add_argument("--exclude", action="append", required=True, type=Path)
    cli.add_argument("--earlier-labels", action="append", default=[], type=Path)
    cli.add_argument("--benchmark-labels", action="append", default=[], type=Path)
    cli.add_argument("--reviewed", action="append", required=True, type=Path)
    cli.add_argument("--continue-report", type=Path, help="Continue the exported pair model on its exact original split")
    cli.add_argument("--holdout-positions", action="append", default=[], type=Path,
                     help="Verify external acceptance roots, all legal children, source IDs and groups are disjoint")
    cli.add_argument("--king-files", action="store_true", help="Add rook and cannon features conditioned on each king's file")
    cli.add_argument("--fixed-epochs", action="store_true", help="Export the final epoch with architecture-independent sampling")
    cli.add_argument("--epochs", type=int, default=8)
    cli.add_argument("--batch-size", type=int, default=64)
    cli.add_argument("--lr", type=float, default=0.00035)
    cli.add_argument("--delta-weight", type=float, default=1.0)
    cli.add_argument("--replay-weight", type=float, default=0.6)
    cli.add_argument("--seed", type=int, default=20261208)
    args = cli.parse_args()
    paths = [p.resolve() for p in (args.initial,args.replay,args.prior_report,args.pairs,args.engine,
                                   args.continue_report, *args.holdout_positions,
                                   *args.exclude,*args.earlier_labels,*args.reviewed,*args.benchmark_labels) if p]
    if (args.model.resolve() in paths or args.report.resolve() in paths+[args.model.resolve()] or
            min(args.epochs,args.batch_size) < 1 or not all(np.isfinite(x) and x>0 for x in
            (args.lr,args.delta_weight,args.replay_weight))):
        cli.error("Invalid training parameters or colliding output path")
    print(json.dumps(run(args)["dev"], indent=2))
