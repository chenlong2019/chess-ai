"""Freeze unscored, game-disjoint Xiangqi decisions for short-search experiments."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unicodedata
from zipfile import ZipFile

from nnue_decision_positions import decode_pgn, exclusions, move_code, replay_positions
from nnue_decisions import history
from nnue_teacher import sha
from nnue_teacher_v2 import canonical, play
from openings import START
from run import save


REVISION = "368a47a947773dd8692c026e286dd19b6277b993"
ARCHIVE_SHA = "f296f320aee4cc1cf1bf7f580dd5c3037e4b6aa261e736c9182d5ceb5a839fa2"
SEED = "ccpd-short-search-20261211-v1"
# Require an explicit event family in the header as well as the matching archive folder.
# The Silver Lychee Cup also sponsored a league. Exclude those headers from its standalone cup.
FAMILIES = {
    "national-individual": ("train", "全國賽對局譜", r"全國(?:象棋)?(?:男子|女子)?個人(?:錦標)?賽"),
    "national-team": ("train", "全國賽對局譜", r"全國(?:象棋)?(?:男子|女子)?團體(?:錦標)?賽"),
    "five-rams": ("dev", "五羊杯", r"五羊[杯盃]"),
    "league": ("dev", "象甲聯賽", r"象棋甲級聯賽|象甲聯賽"),
    "world-championship": ("blind", "世界盃", r"世界(?:象棋)?錦標賽|世錦賽"),
    "silver-lychee": ("blind", "銀荔杯", r"銀荔[杯盃]"),
}
PER_CELL = {"train": 80, "dev": 12, "blind": 12}
FILE_NAMES = {"train": "train-pool.json", "dev": "dev-pool.json", "blind": "blind.json"}
CELLS = [(phase, side) for phase in ("opening", "middlegame", "endgame") for side in ("red", "black")]
FLIP = str.maketrans("012345678", "876543210")


def digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def order(key):
    return digest(SEED + ":" + key)


def event_key(event):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", event))


def coordinates(tokens, engine):
    board, side, codes = START, "red", []
    for token in tokens:
        code = move_code(board, side, token, engine)
        board, side, _ = play(board, side, *map(int, code))
        codes.append(code)
    return codes


def game_key(codes):
    mirrored = "".join(m[0].translate(FLIP) + m[1] + m[2].translate(FLIP) + m[3] for m in codes)
    return digest(min("".join(codes), mirrored))


def legal_moves(engine, board, side):
    return subprocess.check_output([engine, "legal", board, side], text=True, timeout=20).split()


def classes(board, side, moves):
    return {canonical(board, side), *(canonical(*play(board, side, *map(int, m))[:2]) for m in moves)}


def json_data(path):
    return json.loads(path.read_bytes())


def prior_data(root, external, archive, members, engine):
    keys = exclusions(root)
    prior_games, notations, events, paths = set(), set(), set(), set()
    parents, inputs = set(), {}

    def read(path):
        inputs[str(path)] = sha(path)
        if path.suffix == ".jsonl":
            return [json.loads(line) for line in path.read_text(encoding="utf-8-sig").splitlines() if line]
        return json_data(path)

    def reserve(row):
        if row.get("repoPath") or row.get("path"):
            paths.add(row.get("repoPath") or row["path"])
        if row.get("sourceEvent"):
            events.add(event_key(row["sourceEvent"]))
        if "board" in row:
            parents.add((row["board"], row["turn"]))
        for child in row.get("choices", []):
            if "board" in child:
                keys.add(canonical(child["board"], child["turn"]))

    for sub in ("pairs-public-records", "public-records"):
        for row in read(root / "nnue-v3" / sub / "manifest.json")["files"]:
            reserve(row)
    for row in read(root / "nnue-v3/decision-pairs.jsonl"):
        reserve(row)
    for row in read(root / "nnue-v3/decision-positions.json")["positions"]:
        reserve(row)
    keys.update(map(tuple, read(root / "nnue-v3/decision-excluded-positions.json")["positions"]))
    v4 = read(root / "nnue-v4/independent/manifest.json")["roots"]
    if len(v4) != 252:
        raise ValueError("Expected all 252 original v4 reserve games")
    for row in [*v4, *read(root / "nnue-v4/one-second/positions.json"),
                *read(root / "nnue-v4/one-second-blind/plan.json")["rows"],
                *read(Path("docs/nnue-v4-holdout.jsonl"))]:
        reserve(row)
    for path in ("防守主题第二轮/采样/positions.jsonl", "防守主题第二轮/采样/positions-first.jsonl",
                 "防守主题第二轮/采样/positions.core.jsonl", "防守主题第二轮/训练/labeled-parents.jsonl",
                 "防守主题第二轮/核验/主题留出原始.jsonl", "将位车炮AB/验收/fresh-holdout.jsonl",
                 "中局扩样5秒验收/train/train.jsonl", "中局扩样5秒验收/evaluation/positions.jsonl"):
        for row in read(external / path):
            reserve(row)
    for row in read(external / "中局扩样5秒验收/train/sources/manifest.json")["files"]:
        reserve(row)
    for row in read(external / "中局扩样5秒验收/evaluation/manifest.json")["sources"]:
        reserve(row)
    keys.update(map(tuple, read(external / "中局扩样5秒验收/evaluation/reserve.json")["positions"]))

    # Identify reprints of old games even if the filename, header or side of the board changed.
    for path in sorted(paths):
        raw = archive.read(members[path])
        try:
            head, tokens = decode_pgn(raw)
            notations.add(digest(" ".join(tokens)))
            if head.get("Event"):
                events.add(event_key(head["Event"]))
            prior_games.add(game_key(coordinates(tokens, engine)))
        except (UnicodeError, ValueError, KeyError, IndexError):
            continue
    with ThreadPoolExecutor(4) as pool:
        for space in pool.map(lambda p: classes(*p, legal_moves(engine, *p)), sorted(parents)):
            keys.update(space)
    return keys, prior_games, notations, events, paths, inputs


def freeze(args):
    engine = args.engine.resolve()
    if sha(args.archive) != ARCHIVE_SHA:
        raise ValueError("CCPD archive SHA256 mismatch")
    output = args.output
    output.mkdir(exist_ok=True, parents=True)
    rows = {split: [] for split in PER_CELL}
    used_games, used_keys = set(), set()
    counts, family_counts, skips = Counter(), Counter(), Counter()
    with ZipFile(args.archive) as archive:
        members = {n.partition("/")[2]: n for n in archive.namelist() if n.endswith(".pgn")}
        old_keys, old_games, old_notations, old_events, old_paths, inputs = prior_data(
            args.root, args.historical_analysis, archive, members, engine)
        print(f"Excluded {len(old_keys)} prior classes and {len(old_paths)} source files", flush=True)
        folders = {folder for _, folder, _ in FAMILIES.values()}
        ordered = sorted((p for p in members if "/以賽事分類/" in p and p.split("/")[-2] in folders), key=order)
        for path in ordered:
            if all(len(rows[s]) == 6*n for s, n in PER_CELL.items()):
                break
            folder = path.split("/")[-2]
            if path in old_paths:
                continue
            raw = archive.read(members[path])
            try:
                head, tokens = decode_pgn(raw)
            except (UnicodeError, ValueError):
                continue
            event = event_key(head.get("Event", ""))
            matched = [f for f, (_, _, pattern) in FAMILIES.items() if re.search(pattern, event)]
            if len(matched) != 1:
                continue
            family = matched[0]
            split, expected_folder, _ = FAMILIES[family]
            # Equal weight per event family within each phase/side cell.
            eligible = [c for c in CELLS if family_counts[family, c] < PER_CELL[split] // 2]
            if folder != expected_folder or not eligible or event in old_events:
                continue
            if digest(" ".join(tokens)) in old_notations:
                continue
            try:
                codes = coordinates(tokens, engine)
            except (ValueError, KeyError, IndexError):
                continue
            game = game_key(codes)
            if game in old_games or game in used_games:
                continue
            positions, _ = replay_positions(codes, {"id": game, "group": family})
            viable = [p for p in positions if (p["phase"], p["turn"]) in eligible and p["quietPlies"] < 44
                      and canonical(p["board"], p["turn"]) not in old_keys]
            viable.sort(key=lambda p: (family_counts[family, (p["phase"], p["turn"])], order(p["id"])))
            for p in viable:
                if max(history(p).values()) > 1:
                    continue
                moves = legal_moves(engine, p["board"], p["turn"])
                if len(moves) < 2 or codes[p["ply"]] not in moves:
                    continue
                space = classes(p["board"], p["turn"], moves)
                if not (space.isdisjoint(old_keys) and space.isdisjoint(used_keys)):
                    continue
                # The engine rejects illegal recorded moves and continuations following adjudication.
                replay = [str(engine), "search", "start", "red", "1", "5", "1",
                          *(v for code in codes for v in ("--play", code))]
                checked = subprocess.run(replay, capture_output=True, timeout=25)
                if checked.returncode:
                    skips["fullGameReplay"] += 1
                    break
                p.update(repoPath=path, sourceEvent=head["Event"], sourceSha256=sha256(raw).hexdigest(),
                         sourceGamePlies=len(codes), date=head.get("Date", ""), legalMoves=moves, playedMove=codes[p["ply"]])
                rows[split].append(p)
                cell = (p["phase"], p["turn"])
                counts[split, cell] += 1
                family_counts[family, cell] += 1
                used_keys.update(space)
                used_games.add(game)
                if len(used_games) % 60 == 0:
                    print({s: len(v) for s, v in rows.items()}, flush=True)
                break
    hashes = {}
    for split, result in rows.items():
        if any(counts[split, c] != PER_CELL[split] for c in CELLS):
            raise ValueError(f"Insufficient eligible {split} games: {counts}, {family_counts}")
        # Keep small batches balanced even when a consumer only has time to score an initial slice.
        ranked = {c: sorted((p for p in result if (p["phase"], p["turn"]) == c), key=lambda p: order(p["id"])) for c in CELLS}
        result = [ranked[c][i] for i in range(PER_CELL[split]) for c in CELLS]
        path = output / FILE_NAMES[split]
        save(path, {"seed": SEED, "split": split, "rows": result})
        hashes[path.name] = sha(path)
    save(output / "manifest.json", {
        "seed": SEED, "source": "Chinese Chess Practical Dataset, Yu-Han Tseng and Bo-Nian Chen",
        "revision": REVISION, "archiveUrl": "https://codeload.github.com/Yvonne761/Chinese-Chess-Practical-Dataset/zip/"+REVISION,
        "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "sourceArchiveSha256": ARCHIVE_SHA, "rulesEngineSha256": sha(engine), "samplerSha256": sha(Path(__file__)),
        "rules": "Hashed archive path and ply order, fixed equal quotas per event family, phase and side, one root per source. No evaluation scores. All original moves verified by C++ replay. New root and all legal children checked as mirror/rotated-colour classes.",
        "families": FAMILIES, "perPhaseAndSide": PER_CELL, "inputSha256": inputs,
        "priorSourcePaths": len(old_paths), "priorCanonicalGames": len(old_games), "priorClasses": len(old_keys),
        "priorClassesSha256": digest(json.dumps(sorted(old_keys))), "newDistinctGames": len(used_games),
        "newDistinctParentAndChildClasses": len(used_keys), "skips": skips, "outputs": hashes,
    })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("play/learning"))
    parser.add_argument("--output", type=Path, default=Path("play/learning/nnue-v5/data"))
    parser.add_argument("--engine", type=Path, default=Path("modules/xiangqi-engine/build/nnue-eval-check/chess-cpp.exe"))
    parser.add_argument("--archive", type=Path, default=Path(tempfile.gettempdir()) / "CCPD-368a47a-theme.zip")
    parser.add_argument("--historical-analysis", type=Path, default=Path("../Fairy对弈100盘/analysis"))
    freeze(parser.parse_args())
