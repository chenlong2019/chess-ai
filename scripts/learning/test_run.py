import io
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import run


def openings(group, count, file):
    starts = []
    for i in range(count):
        rows = [list("000000000") for _ in range(10)]
        rows[0][4], rows[9][5], rows[i + 2][file] = "c", "5", "1"
        name = f"{group}-{i}"
        starts.append(dict(id=name, group=name, board="/".join(map("".join, rows)),
                           turn="red", moves=[], phase="endgame"))
    return starts


class LeagueTests(unittest.TestCase):
    def test_restart_after_promotion_rebuilds_champion_and_trains_with_champion_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            league = root / "league"
            engine = root / run.PROGRAM
            engine.write_bytes(b"test engine")
            pools = {"train": openings("training", 4, 0), "arena": openings("held-out", 5, 1)}
            opening_file = root / "openings.json"
            run.save(opening_file, pools)
            args = SimpleNamespace(league=league, engine=engine, initial_weights=None, openings=opening_file,
                                   profile="standard", train_pairs=4, arena_pairs=5, train_ms=10, train_depth=2,
                                   arena_ms=5000, jobs=1, max_plies=10, seed=1, rounds=1)
            plans = []
            fits = []

            # Substitute only game execution and model fitting. Plans, league snapshots,
            # train/arena splitting, promotion decisions and restart are real.
            def execute(command, **kwargs):
                if command[0] != "node":
                    self.assertEqual(command[1:4], ["eval", "start", "red"])
                    return
                plan = run.read_json(command[-1])
                output = Path(plan["output"])
                output.mkdir(parents=True)
                plans.append((output, plan))
                games = []
                for pair in plan["pairs"]:
                    for red, result in (("a", "1-0"), ("b", "0-1")):
                        games.append(dict(red=red, result=result, openingId=pair["opening"]["id"],
                                          group=pair["opening"]["group"], pairId=pair["id"],
                                          file=f"{pair['id']}-{red}.json"))
                run.save(output / "summary.json", {"games": games})

            def fit(engine, sources, output, *, baseline, seed, validation_groups, exclude_positions):
                fits.append((list(sources), seed, set(validation_groups), set(exclude_positions)))
                output.mkdir()
                values = run.load_weights(baseline)
                values[0] = 1.0  # Different in round one, the same as the champion in later rounds.
                (output / "candidate.weights").write_text(run.MODEL_VERSION + "\n" +
                    "".join(f"{k} {v}\n" for k, v in zip(run.FEATURES, values)), encoding="utf-8")
                return {"loss": {"validation": {"candidate": 0.20, "baseline": 0.25}}}

            with patch.object(run.subprocess, "run", side_effect=execute), \
                    patch.object(run, "train", side_effect=fit), \
                    patch.object(run, "check_tactics", return_value={"passed": True}), redirect_stdout(io.StringIO()):
                mirror = run.set_weights

                def interrupt_copy(target, model):
                    if model.name == "candidate.weights":
                        raise OSError("interrupted champion mirror update")
                    mirror(target, model)

                with patch.object(run, "set_weights", side_effect=interrupt_copy):
                    with self.assertRaisesRegex(OSError, "interrupted champion"):
                        run.run(args)
                first = league / "round-0001"
                self.assertEqual(run.read_json(first / "report.json")["status"], "promoted")
                champion = league / "champion.weights"
                self.assertEqual(champion.read_bytes(), (league / "initial.weights").read_bytes())

                args.seed, args.rounds = 99, 3
                run.run(args)

            winner = (first / "training/candidate.weights").read_bytes()
            self.assertEqual(champion.read_bytes(), winner)
            rounds = [league / f"round-{i:04d}" for i in range(1, 5)]
            held_out = {run.start_key(item) for item in pools["arena"]}
            manifest = run.read_json(league / "league.json")
            self.assertEqual(len(fits), 4)
            for i, (sources, seed, groups, excluded) in enumerate(fits):
                self.assertEqual(sources, [p / "selfplay" for p in rounds[max(0, i - 2):i + 1]])
                self.assertEqual(excluded, held_out)
                self.assertEqual(seed, manifest["trainingSeed"])
                self.assertEqual(groups, set(manifest["validationGroups"]))
                if i:
                    self.assertEqual((rounds[i] / "baseline.weights").read_bytes(), winner)
                    self.assertEqual(run.read_json(rounds[i] / "report.json")["status"], "retained")

            # The archived 25% is selected from distinct starting positions and uses
            # the old champion, while the remaining 75% uses the new champion twice.
            second = rounds[1]
            by_output = dict(plans)
            current = by_output[second / "selfplay/current"]
            archive = by_output[second / "selfplay/archive"]
            self.assertEqual([len(p["pairs"]) for p in (current, archive)], [3, 1])
            self.assertEqual(len({m["id"] for p in (current, archive) for m in p["pairs"]}), 4)
            for player in (*current["players"].values(), archive["players"]["a"]):
                self.assertEqual(Path(player["weights"]).read_bytes(), winner)
            archived = Path(archive["players"]["b"]["weights"])
            self.assertEqual(archived.read_bytes(), (league / "initial.weights").read_bytes())
            self.assertNotEqual(archived.read_bytes(), winner)


if __name__ == "__main__":
    unittest.main()
