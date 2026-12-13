"""Paired classical searches and fresh Fairy-Stockfish grades for differing choices."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import json
import subprocess
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'decision-quality-2026-12-13'))
from measure import MASKS as AVAILABLE_MASKS, TEACHER_SHA, NETWORK, bench, dump, grade, read, search

VERSIONS = ['before', 'final']
MASKS = [AVAILABLE_MASKS[i] for i in (0, 1, 4, 5, 6, 7)]
SUITE_SHA = 'fb08b7f4fc7c42178a4bb1a2c9ddf54b19450df76dd5bbec457a060972ad9b9e'
CONFIGS = [(5, 0, 2), (6, 0, 3), (7, 0, 3), (8, 0, 3), (9, 0, 2), (32, 1000, 2), (32, 3000, 2)]
NODES = 8388608
CHECKS_SHA = 'af4deed93367b8173078919837c2488cbc95abc65787ad8d8d3f213bec996022'
CHECK_CORES = [AVAILABLE_MASKS[i] for i in (0, 2, 3, 4, 5, 6, 7, 8)]
CHECK_ARMS = VERSIONS + ['guard']
VALIDATION_SHA = '7ba65400c895893dc42638b9b683ca258175a156b9ad8f85e5cbf64be8ca6d7f'
VALIDATION_CORES = AVAILABLE_MASKS[2:10]
VALIDATION_ARMS = ['before', 'release']
CAPTURE_SHA = '4a869bf3ce4ceb59c5ec00b75b75f38c09038d9c1a126a13f4ab1003776ac33b'
CAPTURE_ARMS = ['before', 'capture']
CHECK_LEVELS = [(32, 1000, 2), (32, 3000, 1)]


def ending(row):
    board = row['board']
    units = 2 * sum(k in '18' for k in board) + sum(k in '269d' for k in board)
    pawns = sum(k in '7e' for k in board)
    guards = sum(k in '34ab' for k in board)
    return min(16, max(0, 6 * (8 - units) - pawns - (guards + 1) // 2))


def prepare(folder):
    folder.mkdir(exist_ok=True, parents=True)
    data = read(HERE / 'results.json.gz')
    inputs = {'hold': data['suite'], 'starts': data['starts'], 'checks': read(HERE / 'checks.json.gz')['suite']}
    inputs['validation'] = read(HERE / 'validation.json.gz')['suite']
    inputs['confirmatory'] = read(HERE / 'confirmatory.json.gz')['suite']
    for name, rows in inputs.items():
        text = json.dumps(rows, ensure_ascii=False, indent=2) + '\n'
        path = folder / (name + '.json')
        raw = text.replace('\n', '\r\n').encode()
        if path.exists():
            if path.read_bytes() != raw:
                raise ValueError(f'Will not overwrite a different input at {path}')
        else:
            path.write_bytes(raw)
    assert bench.sha(folder / 'confirmatory.json') == CAPTURE_SHA
    assert bench.sha(folder / 'validation.json') == VALIDATION_SHA
    assert bench.sha(folder / 'checks.json') == CHECKS_SHA
    assert bench.sha(folder / 'hold.json') == SUITE_SHA


def parameters(group):
    if group == 'capture':
        return 'confirmatory', 'confirmatory', VALIDATION_CORES, CAPTURE_ARMS, CHECK_LEVELS, CAPTURE_SHA, 160
    if group == 'validation':
        return 'validation', 'validation', VALIDATION_CORES, VALIDATION_ARMS, CHECK_LEVELS, VALIDATION_SHA, 200
    if group == 'check':
        return 'checks', 'checks', CHECK_CORES, CHECK_ARMS, CHECK_LEVELS, CHECKS_SHA, 384
    return 'hold', 'results', MASKS, VERSIONS, CONFIGS, SUITE_SHA, 180


def part(folder, idx, group):
    name, _, masks, versions, configs, _, _ = parameters(group)
    bench.affinity(masks[idx])
    rows = read(folder / (name + '.json'))
    output = []
    for depth, ms, reps in configs:
        for rep in range(reps):
            selected = [r for r in rows if depth not in (8, 9) or r['phase'] == 'endgame']
            for pos in range(idx, len(selected), len(masks)):
                row = selected[pos]
                item = dict(id=row['id'], depth=depth, ms=ms, rep=rep, core=idx)
                order = idx + pos // len(masks) + rep + int(bool(group) and ms == 3000)
                for key in bench.rotate(versions, order):
                    item[key] = search(folder / (key + '.exe'), row, depth, ms)
                output.append(item)
            dump(folder / f'{name}{idx}.json.gz', output)
        print(idx, depth, ms, len(output), flush=True)


def run(folder, group):
    name, output, masks, versions, _, digest, size = parameters(group)
    binaries = {v: bench.sha(folder / (v + '.exe')) for v in versions}
    rows = read(folder / (name + '.json'))
    assert bench.sha(folder / (name + '.json')) == digest
    assert len(rows) == size and all(ending(r) >= 8 for r in rows if r['phase'] == 'endgame')

    def worker(i):
        action = f'{group}-part' if group else 'part'
        subprocess.run([sys.executable, '-B', '-X', 'utf8', __file__, action, str(folder), str(i)], check=True)

    with ThreadPoolExecutor(len(masks)) as pool:
        list(pool.map(worker, range(len(masks))))
    assert binaries == {v: bench.sha(folder / (v + '.exe')) for v in versions}
    pairs = [item for i in range(len(masks)) for item in read(folder / f'{name}{i}.json.gz')]
    dump(folder / (output + '.json.gz'), dict(suite=rows, masks=masks, binaries=binaries, pairs=pairs, nodes=NODES,
                                               hardware=bench.hardware(), teacher=TEACHER_SHA, network=NETWORK))


def choices(pairs, versions=VERSIONS):
    by_config = defaultdict(set)
    for p in pairs:
        by_config[p['id'], p['depth'], p['ms']].update(p[v]['result']['bestMove'] for v in versions)
    result = defaultdict(set)
    for (key, _, _), moves in by_config.items():
        if len(moves) > 1:
            result[key].update(moves)
    return result


def rate(folder, teacher, jobs, group):
    assert bench.sha(teacher) == TEACHER_SHA
    _, output, _, versions, _, _, _ = parameters(group)
    data = read(folder / (output + '.json.gz'))
    candidates = choices(data['pairs'], versions)
    rows = {r['id']: r for r in data['suite']}
    prefix = {'check': 'check', 'validation': 'val', 'capture': 'cap', '': ''}[group]
    path = folder / f'{prefix}grades.json.gz'
    cache = read(path) if path.exists() else {}
    assert data['teacher'] == TEACHER_SHA and data['network'] == NETWORK
    with ThreadPoolExecutor(jobs) as pool:
        work = {pool.submit(grade, teacher, rows[key], NODES, m): (key, m)
                for key, moves in candidates.items() for m in sorted(moves)
                if m not in cache.get(key, {})}
        for n, task in enumerate(as_completed(work), 1):
            key, m = work[task]
            cache.setdefault(key, {})[m] = task.result()
            if n % 20 == 0 or n == len(work):
                print(NODES, n, len(work), flush=True)
                dump(path, cache)
    dump(path, cache)


if __name__ == '__main__':
    action, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    group, _, action = action.rpartition('-')
    if group not in ('', 'check', 'validation', 'capture'):
        raise SystemExit('Unknown sample group')
    if action == 'prepare':
        prepare(folder)
    elif action == 'part':
        part(folder, int(sys.argv[3]), group)
    elif action == 'search':
        run(folder, group)
    elif action == 'grade':
        rate(folder, Path(sys.argv[3]), int(sys.argv[4]), group)
    else:
        raise SystemExit('prepare DIR, [check-|validation-|capture-]search DIR or [check-|validation-|capture-]grade DIR TEACHER JOBS')
