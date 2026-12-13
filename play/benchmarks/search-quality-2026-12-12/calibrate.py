"""Reproduce the classical calibration from archived Fairy-Stockfish scores (NumPy)."""
import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
from random import Random
import subprocess
import sys

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / 'scripts/learning'))
from nnue_teacher_v2 import canonical, play
from nnue_decisions import history_risk, teacher_line
from nnue_decision_pairs import new_teacher, position_command, search_lines


def features(row):
    board = row['board']
    side = 1 if row['turn'] == 'red' else -1
    material = [board.count(hex(p)[2:]) - board.count(hex(p + 7)[2:]) for p in (1, 2, 6, 3, 4)]
    king = int(board[94] != '5') - int(board[4] != 'c')
    return [row['baseline'], side, *material, king]


def fit(x, y, ridge=0):
    penalty = np.diag([0] + [ridge] * (x.shape[1] - 1))
    weights = np.ones(len(y))
    for _ in range(10):
        weighted = x.T * weights
        coefficients = np.linalg.solve(weighted @ x + penalty, weighted @ y)
        weights = 1 / np.maximum(1, np.abs(y - x @ coefficients) / 80)
    return coefficients


def resample(delta, sources):
    # All sampled positions from a game travel together in a bootstrap replicate.
    groups = defaultdict(list)
    for diff, key in zip(delta, sources, strict=True):
        groups[key].append(float(diff))
    totals = [(sum(g), len(g)) for g in groups.values()]
    rng = Random(20261212)
    values = []
    for _ in range(10000):
        draw = rng.choices(totals, k=len(totals))
        values.append(sum(pair[0] for pair in draw) / sum(pair[1] for pair in draw))
    values.sort()
    return len(groups), (round(values[250], 3), round(values[9749], 3))


def validate(data, teacher, engine):
    if teacher:
        assert hashlib.sha256(teacher.read_bytes()).hexdigest() == data['teacher']
    nodes = data['nodes']
    assert nodes == 65536
    seen, sets = set(), {}
    for row in data['rows']:
        key = canonical(row['board'], row['turn'])
        group = 'reserved' if row['set'] == 'extra' else row['set']
        assert key not in seen and sets.setdefault(row['sourceId'], group) == group
        seen.add(key)
        g = row['grade']
        if teacher:
            with new_teacher(teacher, 1, data['network']) as proc:
                lines = search_lines(proc, position_command(row) + f'\ngo nodes {nodes}', data['network'])
            result = teacher_line(lines, nodes)
            if 'unusable' not in result:
                risk = history_risk(row, result['pv'])
                if risk:
                    result['unusable'] = risk
            assert result == g, row['id']
        if engine:
            for field, args in [('baseline', []), ('calibrated', ['--search-score'])]:
                score = int(subprocess.check_output([engine, 'eval', row['board'], row['turn'], *args]))
                assert score == row[field], (field, row['id'])
        if 'unusable' not in g:
            assert 0 < g['nodes'] < nodes and g['pv'][0] == g['move'] and not history_risk(row, g['pv'])
    print('Teacher output by set', Counter((r['set'], r['grade'].get('unusable') or r['grade']['unit'])
                                            for r in data['rows']))


def eligible(row):
    g = row['grade']
    if 'unusable' in g or g['unit'] != 'cp' or abs(g['value']) > 1100:
        return False
    return not play(row['board'], row['turn'], *map(int, g['move']))[2]


def main(args):
    data = json.loads(gzip.decompress((HERE / 'calibration.json.gz').read_bytes()))
    validate(data, args.teacher, args.engine)
    rows = [r for r in data['rows'] if eligible(r)]
    mask = np.array([r['set'] == 'train' for r in rows])
    assert len(data['rows']) == 3546 + 120 + 1225
    assert sum(mask) == 1849 and sum(r['set'] == 'development' for r in rows) == 904
    x = np.array([features(r) for r in rows])
    y = x[:, 1] * np.array([r['grade']['value'] for r in rows])
    model = fit(x[mask], y[mask], ridge=12)
    print('Scale', round(float(model[0]), 6), 'fitted deltas in engine units',
          dict(zip(['side', 'rook', 'horse', 'cannon', 'elephant', 'advisor', 'king'],
                   np.round(model[1:] / model[0], 2).tolist())))
    errors = []
    for name in ('baseline', 'calibrated'):
        design = np.array([[r[name], side] for r, side in zip(rows, x[:, 1], strict=True)])
        coeff = fit(design[mask], y[mask])
        print(name, 'scale and tempo', coeff)
        errors.append(np.abs(design @ coeff - y))
    for name in ('train', 'development', 'reserved', 'extra'):
        chosen = np.array([r['set'] == name for r in rows])
        if not chosen.any():
            continue
        before, after = (a[chosen] for a in errors)
        n, ci = resample(after - before, [r['sourceId'] for r in rows if r['set'] == name])
        print(name, 'positions, sources, MAE old, new, change, 95% CI', len(before), n,
              *(round(float(v.mean()), 3) for v in (before, after, after - before)), ci)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', type=Path, help='rerun all unrestricted teacher queries')
    parser.add_argument('--engine', type=Path, help='also recompute both static evaluations via the CLI')
    if not __debug__:
        parser.error('Run without -O to enable the checks.')
    main(parser.parse_args())
