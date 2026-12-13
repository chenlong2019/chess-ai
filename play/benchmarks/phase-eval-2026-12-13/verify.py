"""Check phase regression data and reproduce paired candidate scores. Python 3.10+, NumPy."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import gzip
from hashlib import sha256
import json
from pathlib import Path
from random import Random
from statistics import mean, median
import subprocess
import sys

import numpy as np

HERE = Path(__file__).resolve().parent
CAL = HERE.parent / 'search-quality-2026-12-12'
sys.path.insert(0, str(CAL))
sys.path.insert(0, str(HERE.parents[2] / 'scripts/learning'))
from calibrate import eligible, fit, resample
from nnue_decision_pairs import new_teacher, position_command, search_lines
from nnue_decisions import history_risk, move_uci, teacher_line
from nnue_short_positions import classes
from nnue_teacher_v2 import play

ENGINES = ('before', 'after')
PHASES = ('opening', 'middlegame', 'endgame')


def check_positions(dataset, used):
    suite = dataset['suite']
    # The frozen files were written in UTF-8 with Windows line endings.
    text = json.dumps(suite, ensure_ascii=False, indent=2) + '\n'
    assert sha256(text.replace('\n', '\r\n').encode()).hexdigest() == dataset['suiteSha256']
    cells = Counter((r['phase'], r['turn'], r['group']) for r in suite)
    assert len(cells) == 18 and set(cells.values()) == {10}
    for r in suite:
        family = classes(r['board'], r['turn'], r['legalMoves'])
        assert used.isdisjoint(family)
        used.update(family)
        board, turn = r['rootBoard'], r['rootTurn']
        history = {'origin': board, 'first': turn, 'moves': []}
        for move in r['prefixMoves']:
            board, turn, taken = play(board, turn, *map(int, move))
            if taken:
                history = {'origin': board, 'first': turn, 'moves': []}
            else:
                history['moves'].append(move)
        assert (board, turn, history) == (r['board'], r['turn'], r['reversible'])
        assert r['quietPlies'] == len(history['moves'])
        majors = sum(p in '12689d' for p in board)
        assert r['phase'] == ('endgame' if majors < 6 else 'opening' if r['ply'] <= 14 else 'middlegame')


def check_scores(dataset, network, args, supplement=None):
    positions = {r['id']: r for r in dataset['suite']}
    required = defaultdict(set)
    for cfg in dataset['configs'].values():
        for root, group in zip(dataset['suite'], zip(*cfg['rounds'], strict=True), strict=True):
            moves = set()
            for row in group:
                assert row['id'] == root['id']
                for e in ENGINES:
                    v = row[e]
                    assert v['bestMove'] in root['legalMoves']
                    assert cfg['ms'] or v['proven'] or v['completedDepth'] == cfg['depth']
                    moves.add(v['bestMove'])
            if len(moves) > 1:
                required[root['id']].update(moves)
    scores = dataset['scores']
    assert required == {k: set(v) for k, v in scores['2097152'].items()}
    high = {}
    for key, values in scores['2097152'].items():
        cp = [s['value'] for s in values.values() if s.get('unit') == 'cp' and 'unusable' not in s]
        if len(cp) != len(values) or max(cp) - min(cp) >= 100:
            high[key] = set(values)
    assert high == {k: set(v) for k, v in scores.get('8388608', {}).items()}

    if '33554432' in scores:
        assert high == {k: set(v) for k, v in scores['33554432'].items()}

    # Extra answers used only for tactical replays are outside the paired means.
    if supplement:
        scores = {n: {k: v | supplement[n].get(k, {}) for k, v in scores[n].items()} for n in scores}

    def check(task):
        nodes, key, move, record = task
        root = positions[key]
        if args.teacher:
            forced = move_uci(move)
            cmd = position_command(root) + f'\ngo nodes {nodes} searchmoves {forced}'
            with new_teacher(args.teacher, 1, network, timeout=240) as proc:
                actual = teacher_line(search_lines(proc, cmd, network), nodes, forced)
            if 'unusable' not in actual and (reason := history_risk(root, actual['pv'])):
                actual['unusable'] = reason
            assert actual == record, (key, move, nodes, actual, record)
        if 'unusable' not in record:
            assert record['pv'][0] == record['move'] == move and 0 < record['nodes'] < nodes
            assert not history_risk(root, record['pv'])
        return record.get('unusable', record.get('unit'))

    with ThreadPoolExecutor(args.jobs) as pool:
        for n, by_id in scores.items():
            tasks = [(int(n), k, m, v) for k, moves in by_id.items() for m, v in moves.items()]
            print(n, 'roots', len(by_id), 'moves', Counter(pool.map(check, tasks)))


def interval(values):
    rng = Random(20261213)
    n = len(values)
    samples = sorted(sum(rng.choices(values, k=n)) / n for _ in range(10000))
    return tuple(round(samples[p], 3) for p in (250, 9749))


def compare(dataset, name, config):
    rounds = config['rounds']
    groups = list(zip(*rounds, strict=True))
    paired = [r for group in groups for r in group]
    changed = sum(r['before']['bestMove'] != r['after']['bestMove'] for r in paired)
    print(name, 'changed', changed, '/', len(paired))
    for e in ENGINES:
        unstable = sum(len({r[e]['bestMove'] for r in g}) > 1 for g in groups)
        print(' ', e, 'unstable', unstable, 'depth, nodes, ms',
              *(round(mean(r[e][k] for r in paired), 3) for k in ('completedDepth', 'nodes', 'elapsedMs')))
    scores = dataset['scores']['2097152']
    runs = [('2M', scores), ('rechecked', scores | dataset['scores'].get('8388608', {}))]
    if '33554432' in dataset['scores']:
        runs.append(('rechecked32', scores | dataset['scores']['33554432']))
    for label, grades in runs:
        by_phase, omitted, trimmed = defaultdict(list), Counter(), []
        for root, group in zip(dataset['suite'], groups, strict=True):
            key, values = root['id'], []
            for row in group:
                old, new = (row[e]['bestMove'] for e in ENGINES)
                if old == new:
                    values.append(0)
                    continue
                a, b = grades[key][old], grades[key][new]
                if any(s.get('unit') != 'cp' or 'unusable' in s for s in (a, b)):
                    omitted[key[:7], old, new] += 1
                    continue
                values.append(b['value'] - a['value'])
            # Exclude the entire position if any repeat lacks comparable scores.
            if len(values) == len(group):
                for phase in ('all', root['phase']):
                    by_phase[phase].append(mean(values))
                if key[:7] not in ('369f5e3', '5fcf786'):
                    trimmed.append(mean(values))
        all_values = by_phase['all']
        # Check dependence on the two largest gains in the final timed sample.
        if config['ms'] and label != '2M' and '33554432' in dataset['scores']:
            print('  omit 369f5e3 and 5fcf786', len(trimmed), round(mean(trimmed), 3), interval(trimmed))
        print(' ', label, len(all_values), 'cp', round(mean(all_values), 3), interval(all_values),
              'better / worse', sum(v > 0 for v in all_values), sum(v < 0 for v in all_values),
              'by phase', *(round(mean(by_phase[k]), 3) for k in PHASES), 'omitted', dict(omitted))


def phase_weights(row):
    cells = row['board'].replace('/', '')
    start = row['rootBoard'].replace('/', '')
    material = sum(2 if c in '18' else int(c in '269d') for c in cells)
    home = sum(c == original for c, original in zip(cells, start, strict=True) if original in '12689d')
    pawns = sum(c in '7e' for c in cells)
    guards = sum(c in '34ab' for c in cells)
    opening = max(0, min(16, 2 * (material - 8), 5 * home))
    ending = min(16, max(0, 6 * (8 - material) - pawns - (guards + 1) // 2))
    return dict(opening=opening, middlegame=16-opening-ending, endgame=ending, scale=16)


def phase_label(row):
    weights = phase_weights(row)
    return '+'.join(phase for phase in PHASES if weights[phase])


def check_static(data, engine):
    static = data['static']
    path = CAL / 'calibration.json.gz'
    assert sha256(path.read_bytes()).hexdigest() == static['dataSha256']
    original = json.loads(gzip.decompress(path.read_bytes()))
    assert original['teacher'] == data['teacher'] and original['nodes'] == 65536
    assert set(r['sourceId'] for r in original['rows']).isdisjoint(r['sourceId'] for r in data['suite'])
    positions = original['rows'] + data['suite']
    assert set(static['scores']) == {r['id'] for r in positions}
    for e in ENGINES:
        tests = static['symmetry'][e]
        for mode in ('horizontal', 'rotatedSwap', 'verticalSwap'):
            print(e, mode, Counter(tests[mode].values()))
            if e == 'after':
                assert not tests[mode]
    for phase in PHASES:
        print(phase, Counter(phase_label(r) for r in data['suite'] if r['phase'] == phase))
    if engine:
        inp = ''.join(f"{r['board']} {r['turn']}\n" for r in positions)
        actual = subprocess.check_output([engine, 'features'], input=inp, text=True)
        assert sha256(actual.encode()).hexdigest() == static['featuresSha256']
        for r in data['suite']:
            score = int(subprocess.check_output([engine, 'eval', r['board'], r['turn'], '--search-score']))
            assert score == static['scores'][r['id']]
            args = [engine, 'search', r['board'], r['turn'], '1', '0', '1', '--fixed-depth',
                    '--no-root-graph', '--no-exchange-probe', '--diagnostics', 'lite']
            assert json.loads(subprocess.check_output(args))['position']['classicalPhase'] == phase_weights(r)
    repeat = [r for r in original['rows'] if eligible(r)]
    fresh = []
    for root, old in zip(data['suite'], static['symmetry']['before']['scores'], strict=True):
        grade = static['blindGrades'][root['id']]
        if 'unusable' not in grade:
            assert 0 < grade['nodes'] < 65536 and not history_risk(root, grade['pv'])
        row = dict(root, calibrated=old, grade=grade, set='final')
        if eligible(row):
            fresh.append(row)
    rows = repeat + fresh
    train = np.array([r['set'] == 'train' for r in rows])
    assert train.sum() == 1849
    tempo = np.array([1 if r['turn'] == 'red' else -1 for r in rows])
    y = tempo * np.array([r['grade']['value'] for r in rows])
    errors = []
    for values in ([r['calibrated'] for r in rows], [static['scores'][r['id']] for r in rows]):
        x = np.column_stack([values, tempo])
        coeff = fit(x[train], y[train])
        errors.append(abs(x @ coeff - y))
        print('static scale and tempo', coeff)
    for subset in (('extra', 'reserved'), ('final',)):
        for phase in ('all', *PHASES, 'boundary'):
            def selected(r):
                if r['set'] not in subset:
                    return False
                material = sum(2 if p in '18' else int(p in '269d') for p in r['board'])
                return 4 <= material <= 7 if phase == 'boundary' else phase in ('all', r['phase'])
            keep = np.array([selected(r) for r in rows])
            a, b = (v[keep] for v in errors)
            games, ci = resample(b - a, [r['sourceId'] for r in rows if selected(r)])
            print(subset, phase, len(a), games, 'MAE', *(round(float(v.mean()), 3) for v in (a, b, b - a)), ci)


def main(args):
    data = json.loads(gzip.decompress((HERE / 'measurements.json.gz').read_bytes()))
    if args.teacher:
        assert sha256(args.teacher.read_bytes()).hexdigest() == data['teacher']
    datasets = [('Pilot', data['pilot']), ('Second', data['second']), ('Final', data)]
    assert len({r['sourceId'] for _, dataset in datasets for r in dataset['suite']}) == 540
    used = set()
    for label, dataset in datasets:
        assert dataset['engines']['before'] == data['engines']['before']
        print(label, dataset['engines'])
        check_positions(dataset, used)
        check_scores(dataset, data['network'], args, data['supplement'] if label == 'Second' else None)
        for name, cfg in dataset['configs'].items():
            compare(dataset, name, cfg)
    for name, case in data['replays'].items():
        print(name, *(Counter(r[e]['bestmove'] for r in case['rounds']) for e in ENGINES))
    for key, case in data['stress'].items():
        print('stress', key, case['depth'], Counter(case['moves']))
    for e in ENGINES:
        for r in data['bench']:
            assert len({x['checksum'] for x in r[e].values()}) == 1
    for k in data['bench'][0]['before']:
        print(k, *(median(float(r[e][k]['batch_median_ns_per_eval']) for r in data['bench']) for e in ENGINES))
    check_static(data, args.engine)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', type=Path, help='rerun all three batches of Fairy-Stockfish candidate scores')
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--engine', type=Path, help='verify v1 features and the final 180 classical static scores')
    if not __debug__:
        parser.error('Run without -O to enable the checks.')
    main(parser.parse_args())
