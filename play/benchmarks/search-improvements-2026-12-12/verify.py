"""Recompute the paired results from the two compressed data files. Python 3.10+."""
import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
from random import Random
from statistics import mean, median
import sys

HERE = Path(__file__).resolve().parent


def load(name):
    return json.loads(gzip.decompress((HERE / (name + '.json.gz')).read_bytes()))


def interval(group_means):
    # Resample starts, preserving both colors or all repetitions of the same root.
    rng = Random(20261212)
    values = list(group_means)
    n = len(values)
    samples = sorted(sum(rng.choices(values, k=n)) / n for _ in range(10000))
    return round(samples[250], 5), round(samples[9749], 5)


def check_record(record):
    game = record['learning']
    moves = record['moves'][game['prefixPlies']:]
    for step, move in zip(game['timeline'], moves, strict=True):
        assert step['turn'] == move[0] and step['code'] == ''.join(map(str, move[1:]))
    return game


def matches(group):
    outcomes = Counter()
    pairs = defaultdict(dict)
    prefixes = {}
    extensions = dict(group['extensions'])
    for record in group['records']:
        game = check_record(record)
        red, key = game['red'], game['pairId']
        assert red in ('a', 'b') and red not in pairs[key]
        prefix = (record['setup'], record['initialTurn'], record['moves'][:game['prefixPlies']])
        assert prefix == prefixes.setdefault(key, prefix)
        if game['result'] == '*':
            # Same players and colors. The standalone continuation calls red 'a'.
            assert game['reason'] == 'ply limit' and len(game['timeline']) == group['maxPlies']
            extra = extensions.pop(game['file'])
            game = check_record(extra)
            assert game['pairId'] == key and record['moves'] == extra['moves'][:game['prefixPlies']]
            assert record['setup'] == extra['setup'] and record['initialTurn'] == extra['initialTurn']
            print('  continued', key[:8], len(game['timeline']), 'plies,', game['result'], game['reason'])
        red_points = {'1-0': 1, '0-1': 0, '1/2-1/2': .5}[game['result']]
        points = red_points if red == 'b' else 1 - red_points
        pairs[key][red] = points
        outcomes[points] += 1
    assert not extensions and len(pairs) == 20 and all(set(pair) == {'a', 'b'} for pair in pairs.values())
    scores = [mean(pair.values()) for pair in pairs.values()]
    print(group['candidate'], group['search']['threads'], 'threads, W/D/L',
          [outcomes[p] for p in (1, .5, 0)], 'score', mean(scores), '95% CI', interval(scores))
    return prefixes, pairs


def regression(data):
    # The staged generator and the CPU flag must preserve the full search tree.
    fields = ('bestMove', 'score', 'completedDepth', 'nodes', 'proven')
    for name in ('stable6', 'stable7', 'stable8', 'flags'):
        config = data['measurements'][name]
        before, after = config['order']
        for run in config['rounds']:
            for row in run:
                assert all(row[before][k] == row[after][k] for k in fields), (name, row['id'])
    for name in ('last6', 'last7', 'last7t2', 'last7t4'):
        runs = data['measurements'][name]['rounds']
        assert len(runs) == 3
        for run in runs:
            for row in run:
                a, b = row['base'], row['final']
                assert a['proven'] == b['proven'] and a['completedDepth'] == b['completedDepth']
                if a['proven']:
                    assert (a['score'], a['bestMove']) == (b['score'], b['bestMove'])
    for d in (6, 7):
        real = data['measurements'][f'last{d}']['rounds'][0]
        pilot = data['measurements'][f'pilot{d}']['rounds'][0]
        for a, b in zip(real, pilot, strict=True):
            assert a['id'] == b['id'] and all(a['final'][k] == b['deepPilot'][k] for k in fields)
    audit = data['stagingAudit']
    assert [r['id'] for r in audit] == [r['id'] for r in data['measurements']['last7']['rounds'][0]]
    totals = {k: sum(r[k] for r in audit) for k in audit[0] if k != 'id'}
    print('Staging, fixed depth 7', totals)
    timed = data['measurements']['play1sdiag']['rounds'][0]
    elapsed = [sum(v['elapsedUs'] for v in row['final']['rv']) for row in timed]
    print('Verification per root in microseconds, mean', round(mean(elapsed)), 'maximum', max(elapsed))
    for row in timed:
        for v in row['final']['rv']:
            if v['attempts']:
                assert v['depth'] >= 7 and 0 < v['budgetUs'] <= 150000
                assert bool(v['completed']) == (v['status'] == 'completed')


def compare(data, names, before, after):
    runs = [run for name in names for run in data['measurements'][name]['rounds']]
    # Deterministic repeats time the same decisions. Count their teacher scores once.
    config = data['measurements'][names[0]]
    for run in runs:
        assert len(run) == len({row['id'] for row in run})
        assert [row['id'] for row in run] == [row['id'] for row in runs[0]]
    unique = not config['ms'] and config['threads'] == 1
    if unique:
        for run in runs[1:]:
            for ref, row in zip(runs[0], run, strict=True):
                assert ref['id'] == row['id']
                for engine in (before, after):
                    assert all(ref[engine][k] == row[engine][k] for k in
                               ('bestMove', 'nodes', 'score', 'completedDepth', 'proven'))
    results = [row for run in (runs[:1] if unique else runs) for row in run]
    diffs = defaultdict(list)
    changed = 0
    for row in results:
        a, b = row[before]['bestMove'], row[after]['bestMove']
        if a == b:
            diffs[row['id']].append(0)
            continue
        changed += 1
        ratings = data['teacher']['scores'][row['id']]
        for m in (a, b):
            rating = ratings[m]
            if 'unusable' not in rating:
                assert m == rating['move'] == rating['pv'][0]
                assert 0 < rating['nodes'] < data['teacher']['nodes']
        if all(m in ratings and 'unusable' not in ratings[m] and ratings[m]['unit'] == 'cp' for m in (a, b)):
            diffs[row['id']].append(ratings[b]['value'] - ratings[a]['value'])
    deltas = [d for group in diffs.values() for d in group]
    assert len(deltas) == len(results), 'unscored decision in ' + str(names)
    print('+'.join(names), before, '->', after, 'changed', changed, 'excluded', len(results) - len(deltas),
          'better/equal/worse', [sum(d > 0 for d in deltas), deltas.count(0), sum(d < 0 for d in deltas)],
          'cp', round(mean(deltas), 3), '95% CI', interval(map(mean, diffs.values())))
    def total(engine, field):
        return median(sum(row[engine][field] for row in run) for run in runs)

    for engine in (before, after):
        ms = round(total(engine, 'elapsedMs'), 2) if 'elapsedMs' in runs[0][0][engine] else None
        print(' ', engine, 'ms', ms, 'nodes', total(engine, 'nodes'),
              'depth', round(mean(row[engine]['completedDepth'] for row in results), 3))
        if config['mode'] == 'lite':
            rv = [i for row in results for i in row[engine]['rv']]
            fraction = sum(i['nodes'] for i in rv) / sum(row[engine]['nodes'] for row in results)
            print('  verification', round(100 * fraction, 3), '%', sum(i['completed'] for i in rv),
                  '/', sum(i['attempts'] for i in rv), dict(Counter(i.get('status') for i in rv)))


def replay_fixed(data, binaries):
    # Existing repository CLI driver, one cold process for each position.
    sys.path.insert(0, str(HERE.parents[2] / 'scripts/learning'))
    import b0_benchmark as bench
    rows = {r['id']: r for r in bench.read_json(bench.SUITE)['positions']}
    for name, binary in zip(('base', 'final'), binaries, strict=True):
        for depth in (6, 7):
            for row in data['measurements'][f'last{depth}']['rounds'][0]:
                actual = bench.search(binary.resolve(), rows[row['id']], depth=depth)
                if bench.signature(actual) != bench.signature(row[name]):
                    raise ValueError((name, depth, row['id'], actual, row[name]))
            print(name, 'matched', len(rows), 'fixed roots at depth', depth)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--replay', type=Path, nargs=2, metavar=('BASE', 'FINAL'),
                        help='also rerun all single-worker fixed-depth positions with these executables')
    args = parser.parse_args()
    if not __debug__:
        parser.error('verification requires Python assertions')
    data = load('measurements')
    suite = HERE.parents[2] / 'scripts/learning/b0-positions.json'
    assert hashlib.sha256(suite.read_bytes().replace(b'\r\n', b'\n')).hexdigest() == data['suiteSha256']
    regular = {r['id'] for r in json.loads(suite.read_bytes())['positions']}
    holdout = {r['id'] for r in data['holdout']}
    assert len(regular) == 48 and len(holdout) == 36 and not regular & holdout
    for name, config in data['measurements'].items():
        expected = holdout if name.startswith(('fresh', 'holdout')) else regular
        for run in config['rounds']:
            ids = {row['id'] for row in run}
            if name in ('pool2', 'pool4', 'pv2', 'pv4', 'stable8'):
                assert len(ids) == 14 and ids <= expected
            else:
                assert ids == expected, name
    regression(data)
    groups = load('games')
    assert [(g['candidate'], g['search']['threads']) for g in groups] == [
        ('fix', 1), ('early', 1), ('early', 2), ('final', 1), ('final', 2)]
    reference, _ = matches(groups[0])
    combined = defaultdict(list)
    for group in groups[1:]:
        prefixes, pairs = matches(group)
        assert prefixes == reference
        if group['candidate'] == 'final':
            for key, pair in pairs.items():
                combined[key].extend(pair.values())
    assert len(combined) == 20 and all(len(v) == 4 for v in combined.values())
    totals = Counter(x for values in combined.values() for x in values)
    scores = [mean(values) for values in combined.values()]
    print('Final combined W/D/L', [totals[p] for p in (1, .5, 0)],
          'score', mean(scores), '95% CI', interval(scores))
    for version, samples in data['stability'].items():
        print('Root stability', version, Counter(entry[0] for entry in samples))
    for name in ('first6', 'first7', 'rv5d6', 'rv5depth', 'stage7', 'stable6', 'stable7', 'stable8',
                 'pool2', 'pool4', 'pv2', 'pv4', 'flags', 'guard2s', 'cold2t', 'pilot6', 'pilot7', 'deep1s'):
        order = data['measurements'][name]['order']
        compare(data, [name], order[-2], order[-1])
    compare(data, ['rv3timed'], 'fix', 'budget10')
    compare(data, ['rv3timed'], 'fix', 'budget15')
    for names in (['final6'], ['final7'], ['final7t2'], ['final7t4'], ['game1s0', 'game1s1', 'game1s2'],
                  ['game1s2t'], ['game1s4t'], ['game1sdiag'], ['holdout'], ['holdout2t'], ['holdout4t']):
        compare(data, names, 'base', 'early')
    for names in (['last6'], ['last7'], ['last7t2'], ['last7t4'], ['play1s0', 'play1s1', 'play1s2'],
                  ['play1s2t'], ['play1s4t'], ['play1sdiag'], ['fresh1t'], ['fresh2t'], ['fresh4t']):
        compare(data, names, 'base', 'final')
    print('Second teacher budget', data['secondTeacher']['nodes'])
    assert data['teacher']['teacher'] == data['secondTeacher']['teacher']
    assert data['teacher']['network'] == data['secondTeacher']['network']
    deeper = dict(data, teacher=data['secondTeacher'])
    compare(deeper, ['play1s0', 'play1s1', 'play1s2'], 'base', 'final')
    compare(deeper, ['fresh1t'], 'base', 'final')
    if args.replay:
        replay_fixed(data, args.replay)
