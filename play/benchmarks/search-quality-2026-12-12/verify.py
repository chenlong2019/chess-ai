"""Check the search, calibration and paired-game archives with Python 3.10+."""
import argparse
from collections import Counter
import gzip
import importlib.util
from itertools import combinations
import json
from pathlib import Path
from statistics import mean

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('paired_search', HERE.parent / 'paired-search-2026-12-12/verify.py')
paired = importlib.util.module_from_spec(spec)
spec.loader.exec_module(paired)
from nnue_teacher_v2 import canonical, play
from b0_benchmark import signature

BASE, SEARCH, FINAL = ENGINES = ('paired2', 'speed3final', 'final3')
PHASES = ('opening', 'middlegame', 'endgame')


def load(name):
    return json.loads(gzip.decompress((HERE / (name + '.json.gz')).read_bytes()))


def check_suites(data):
    suites = data['suites']
    assert [len(suites[k]) for k in ('debug', 'tuning', 'development', 'reserved')] == [84, 240, 120, 120]
    roots = {r['id']: r for suite in suites.values() for r in suite}
    assert len(roots) == 564
    for r in roots.values():
        h = r.setdefault('reversible', dict(origin=r['board'], first=r['turn'], moves=[]))
        board, side = h['origin'], h['first']
        r['quietPlies'] = len(h['moves'])
        for m in h['moves']:
            board, side, capture = play(board, side, *map(int, m))
            assert not capture
        assert (board, side) == (r['board'], r['turn'])
    assert len({r.get('sourceId', r['id'].split('-p')[0]) for r in roots.values()}) == len(roots)
    assert Counter((r['category'], r['turn']) for r in suites['reserved']) == {
        (phase, side): 20 for phase in PHASES for side in ('red', 'black')}
    labels = load('calibration')
    assert labels['teacher'] == data['teachers'][-1]['teacher']
    assert labels['network'] == data['teachers'][-1]['network']
    used = {canonical(r['board'], r['turn']) for r in roots.values()}
    assert len(used) == len(roots)
    for group, name in [('train', 'tuning'), ('development', 'development'), ('reserved', 'reserved'),
                        ('extra', 'reserved')]:
        rows = [r for r in labels['rows'] if r['set'] == group]
        assert {r['sourceId'] for r in rows} == {r['sourceId'] for r in suites[name]}
        if group == 'reserved':
            assert [r['id'] for r in rows] == [r['id'] for r in suites[name]]
        else:
            for row in rows:
                key = canonical(row['board'], row['turn'])
                assert key not in used
                used.add(key)
    return roots


def gap(scores, old, new):
    if old == new:
        return 0
    if all('unusable' not in scores[m] and scores[m]['unit'] == 'cp' for m in (old, new)):
        return scores[new]['value'] - scores[old]['value']


def differences(config, teacher, old, new):
    for group in zip(*config['rounds'], strict=True):
        key = group[0]['id']
        scores = teacher['scores'].get(key, {})
        values = [gap(scores, r[old]['bestMove'], r[new]['bestMove']) for r in group]
        if None not in values:
            yield mean(values), key, sorted({r[e]['bestMove'] for e in (old, new) for r in group})


def detail(label, config, teacher, roots):
    # Keep a position as the resampling unit, including when a move repeats six times.
    for old, new in combinations(ENGINES, 2):
        paired.compare(f'{label} {old} ->', config, teacher, old, new)
    if config['threads'] == 2:
        groups = list(zip(*config['rounds'], strict=True))
        for metric, measure in [('disagreement pp', lambda group: paired.disagreement([r['bestMove'] for r in group])),
                                ('depth', lambda group: mean(r['completedDepth'] for r in group))]:
            if metric == 'depth' and not config['ms']:
                continue
            deltas = [measure([r[FINAL] for r in group]) - measure([r[BASE] for r in group]) for group in groups]
            print(label, metric, round(mean(deltas), 4), paired.interval(deltas))
    if config['ms']:
        for phase in PHASES:
            samples = [d for d, key, _ in differences(config, teacher, BASE, FINAL) if roots[key]['category'] == phase]
            print('timed', phase, len(samples), round(mean(samples), 3), paired.interval(samples))


def check_counters(data):
    rows = data['measurements']['final3one6']['rounds'][0]
    assert set(data['counters']) == {r['id'] for r in rows}
    for e in ENGINES:
        stats = Counter()
        for r in rows:
            c = data['counters'][r['id']][e]
            assert c['mainNodes'] + c['qNodes'] == r[e]['nodes']
            assert 0 <= c['ttLowerCutoffs'] <= c['ttCutoffs'] <= c['ttProbes']
            stats.update(c)
        print('D6 single-thread counters', e, dict(stats),
              'first-move cutoff %', round(100 * stats['firstMoveCutoffs'] / stats['cutoffs'], 3))


def check_traces(data, roots, engine):
    for prefix, traces in data['traces'].items():
        assert sum(k.startswith(prefix) for k in roots) == 1
        for version, trace in traces.items():
            last = trace['iterations'][-1]
            assert last['completed'] and last['bestMove'] == trace['result']['bestMove']
            if prefix == 'cf527bb':
                main = {r['move']: r['score'] for r in trace['roots']}
                rv = last['rootVerification']
                assert rv['status'] == 'completed' and main['1426'] > main['0402']
                assert (rv['previous'], rv['challenger']) == ('0402', '1426')
                if version == BASE:
                    assert last['bestMove'] == '0402' and rv['previousScore'] > rv['challengerScore']
                else:
                    assert rv['protectedReply'] == '6254' and last['bestMove'] == '1426'
                    assert rv['previousScore'] < rv['challengerScore']
    # An independently recorded time-limited recheck held the depth-six leader
    # after a small verified gain, then ran out of time on a different pair.
    timed = data['loss']['32']
    seventh, eighth = timed['iterations'][6:8]
    assert seventh['rootVerification']['challenger'] == '2565'
    assert seventh['rootVerification']['status'] == 'completed' and seventh['publishedDepth'] == 6
    assert eighth['rootVerification']['timedOut'] and timed['result']['bestMove'] == '2131'
    probe = data['shortMate']
    board = probe['board']
    parent = dict(board=board, turn='black', quietPlies=0, reversible=dict(origin=board, first='black', moves=[]))
    paired.check_teacher(probe['teacher'], {'short-mate': parent}, engine)
    scores = probe['teacher']['scores']['short-mate']
    assert {m: v['value'] for m, v in scores.items() if v['unit'] == 'mate'} == {'8717': 3, '8727': 3, '8747': 4}


def check_runs(data, roots, engine=None):
    pilot, teacher = data['teachers']
    high = data['spot']
    assert [t['nodes'] for t in (pilot, teacher, high)] == [524288, 2097152, 8388608]
    for t in [pilot, teacher, high]:
        assert t['teacher'] == teacher['teacher'] and t['network'] == teacher['network']
        paired.check_teacher(t, roots, engine)
    check_traces(data, roots, engine)
    check_counters(data)
    suites = data['suites']
    for label, config in data['measurements'].items():
        runs, engines = config['rounds'], config['engines']
        assert set(engines) <= data['hashes'].keys()
        ids = [r['id'] for r in runs[0]]
        assert set(ids) <= roots.keys() and len(ids) == len(set(ids))
        assert all([r['id'] for r in run] == ids for run in runs)
        if label.startswith('root3'):
            assert len(ids) == 444 and len(runs) == config['threads'] == 1
            paired.compare(label, config, teacher, *engines)
            continue
        if label.startswith('guard3'):
            expected = suites['development'] if config['ms'] else suites['tuning'] + suites['development']
            assert ids == [r['id'] for r in expected]
            paired.compare(label, config, pilot, *engines)
            continue
        if label in ('margin3', 'lossClock3'):
            assert engines == [FINAL, 'strong3'] and config['threads'] == 2 and config['ms'] == 1000
            if label == 'margin3':
                assert len(ids) == 444 and len(runs) == 2
                assert ids == [r['id'] for k in ('debug', 'tuning', 'development') for r in suites[k]]
                paired.stability(label, config)
                paired.compare(label, config, teacher, *engines)
            else:
                assert len(ids) == 1 and ids[0].startswith('6bb9035') and len(runs) == 6
                for e in engines:
                    print(label, e, Counter(run[0][e]['bestMove'] for run in runs))
            continue
        assert tuple(engines) == ENGINES and ids == [r['id'] for r in suites['reserved']]
        assert config['ms'] == (1000 if label == 'final3clock' else 0)
        assert len(runs) == (6 if config['ms'] else config['threads'] * 2)
        if not config['ms']:
            assert all(r[e]['completedDepth'] == config['depth'] and r[e]['proven'] is False
                       for run in runs for r in run for e in engines)
        if config['threads'] == 1:
            for group in zip(*runs, strict=True):
                for e in engines:
                    assert len({signature(r[e]) for r in group}) == 1
        paired.stability(label, config)
        detail(label, config, teacher, roots)
        if config['threads'] == 2:
            values = list(differences(config, teacher, BASE, FINAL))
            for delta, key, moves in [min(values), max(values)]:
                assert set(moves) <= high['scores'][key].keys()
                filtered = {'rounds': [[r for r in run if r['id'] == key] for run in runs]}
                recheck = next((v for v, _, _ in differences(filtered, high, BASE, FINAL)), None)
                print(label, 'spot', key[:7], moves, round(delta, 3), '->', recheck)


def check_games(data, roots, engine):
    games = load('games')
    used = {r.get('sourceId', r['id'].split('-p')[0]) for r in roots.values()}
    assert not used & {p['opening']['group'] for p in games['pairs']}
    pairs = Counter()
    for pair in games['pairs']:
        score = 0
        for record in pair['records']:
            info = record['learning']
            red = {'1-0': 1, '0-1': 0, '1/2-1/2': .5}[info['result']]
            score += red if info['red'] == 'b' else 1 - red
        pairs[score] += 1
    print('Pair scores', pairs)
    paired.check_games(data, games)
    paired.game_choices(games, engine)
    print('Longest game after opening', max(len(r['learning']['timeline']) for p in games['pairs'] for r in p['records']))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', type=Path, help='rerun archived forced-move evaluations with Fairy-Stockfish')
    if not __debug__:
        parser.error('Run without -O to enable the checks.')
    args = parser.parse_args()
    data = load('measurements')
    roots = check_suites(data)
    check_runs(data, roots, args.teacher)
    check_games(data, roots, args.teacher)
