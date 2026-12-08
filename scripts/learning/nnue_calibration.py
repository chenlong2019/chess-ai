"""Separate score calibration at the root from move choice on an existing decision suite."""
import argparse
import json
from pathlib import Path
from statistics import mean, median

from nnue_teacher import sha
from nnue_train import engine_scores
from openings import read_json
from run import save


def score_metrics(pairs):
    return {
        "n": len(pairs),
        "maeCp": mean(abs(value - teacher) for value, teacher in pairs),
        "medianMagnitudeCp": median(abs(value) for value, _ in pairs),
        "medianTeacherMagnitudeCp": median(abs(teacher) for _, teacher in pairs),
        "overstatementAtLeast100Cp": sum(abs(value) - abs(teacher) >= 100 for value, teacher in pairs),
    }


def run(args):
    suite = read_json(args.decisions/"manifest.json")
    if suite["inputs"]["engine"] != sha(args.engine) or suite["inputs"]["model"] != sha(args.model):
        raise ValueError("Model or engine differs from the decision run")
    source = args.decisions/"positions.jsonl"
    if sha(source) != read_json(args.decisions/"report.json")["positionsSha256"]:
        raise ValueError("Judged positions differ from the decision report")
    items = [row for row in map(json.loads, source.read_text(encoding="utf-8").splitlines())
             if row["teacher"]["free"].get("unit") == "cp" and "unusable" not in row["teacher"]["free"]]
    rows = [(r["position"]["board"], r["position"]["turn"], 0) for r in items]
    features = engine_scores(args.engine, rows, args.model)
    scores = []
    for r, (_, hand, net) in zip(items, features, strict=True):
        sign = 1 if r["position"]["turn"] == "red" else -1
        root = r["search"]["choices"]
        # Each root search reports the side-to-move value. The native static
        # command uses Red's perspective, so reverse it when Black is to move.
        scores.append({
            "id": r["id"], "sameMove": not r["decision"]["disagreement"],
            "teacherCp": r["teacher"]["free"]["value"], "staticNnue": int(net)*sign,
            "staticClassical": int(hand)*sign, "staticClassicalCalibrated": float(hand)*sign*args.classical_scale,
            "searchNnue": root["nnue"]["score"], "searchClassical": root["classical"]["score"],
        })
    report = {"sourceSha256": sha(source), "staticClassicalScale": args.classical_scale,
              "teacher": "unrestricted parent search, exact ordinary score from the side to move",
              "scores": scores, "subsets": {}}
    for name, batch in [("all", scores), ("nearEqual", [s for s in scores if abs(s["teacherCp"]) < 100]),
                        ("sameMove", [s for s in scores if s["sameMove"]])]:
        if batch:
            report["subsets"][name] = {
                k: score_metrics([(s[k], s["teacherCp"]) for s in batch
                                  if not k.startswith("search") or abs(s[k]) < 998903])
                for k in ("staticNnue","staticClassical","staticClassicalCalibrated","searchNnue","searchClassical")
                if any(not k.startswith("search") or abs(s[k]) < 998903 for s in batch)}
    save(args.decisions/"calibration.json", report)
    print(json.dumps(report["subsets"], ensure_ascii=False))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for key in ("decisions", "engine", "model", "reference-report"):
        p.add_argument("--"+key, type=Path, required=True)
    args = p.parse_args()
    args.classical_scale = read_json(args.reference_report)["classical_calibration"]["scale"]
    run(args)
