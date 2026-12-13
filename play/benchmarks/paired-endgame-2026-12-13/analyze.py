"""Audit the frozen root searches, replays, and colour-swapped games."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
from statistics import mean, median
from zipfile import ZipFile

import numpy as np

from compare import (AVAILABLE_MASKS, CAPTURE_ARMS, CAPTURE_SHA, CHECK_ARMS, CHECK_CORES, CHECK_LEVELS,
                     CHECKS_SHA, CONFIGS, HERE, MASKS, NETWORK, NODES, SUITE_SHA, TEACHER_SHA,
                     VALIDATION_ARMS, VALIDATION_CORES, VALIDATION_SHA, VERSIONS, bench, choices, ending, read)
from supplement import ABLATION, ARMS, CORES, SPEED
from verify import SEED, check_grades, delta, first_difference, interval
from nnue_short_positions import classes
from nnue_teacher_v2 import play

STARTS_SHA = '66866d8e512f48d4d2b26758e5b93e30d200014ef0ab9aae50159fa4a72eda05'


def frozen(rows, digest, positions, games):
    text = json.dumps(rows, ensure_ascii=False, indent=2) + '\n'
    assert sha256(text.replace('\n', '\r\n').encode()).hexdigest() == digest
    for r in rows:
        assert r['sourceId'] not in games
        games.add(r['sourceId'])
        keys = classes(r['board'], r['turn'], r['legalMoves'])
        assert positions.isdisjoint(keys)
        positions.update(keys)
        board, turn = r['rootBoard'], r['rootTurn']
        history = dict(origin=board, first=turn, moves=[])
        for move in r['prefixMoves']:
            board, turn, capture = play(board, turn, *map(int, move))
            if capture:
                history = dict(origin=board, first=turn, moves=[])
            else:
                history['moves'].append(move)
        assert (board, turn, history) == (r['board'], r['turn'], r['reversible'])
        assert len(history['moves']) == r['quietPlies']
        if r['phase'] == 'endgame':
            assert ending(r) >= 8


def verify_pairs(checks, ms):
    used, ceiling = 0, None
    for x in checks:
        if 'challenger' not in x:
            continue
        a, b = x['previous'], x['challenger']
        assert a != b
        if 'captureUpperGap' in x:
            assert x['depth'] == 9 and 0 <= x['captureUpperGap'] <= 25 and x['mainLead'] == 0
            assert not x.get('checkingIncumbent') and not x.get('protectedReply')
            assert any(prev['depth'] in (7, 8) and prev.get('previous') == b and prev['best'] == a
                       and prev['status'] == 'completed' for prev in checks)
        if x.get('pairedEndgame'):
            assert ms and x['depth'] in (8, 9) and (not x['attempts'] or x['parallel'])
        if x['attempts'] and ms:
            if ceiling is None:
                ceiling = min(150 * ms, 600000 if x['forcing'] else 150000)
            assert 0 < x['budgetUs'] <= ceiling - used
            assert x['forcing'] or x['budgetUs'] <= 150000
            used += x['elapsedUs']
        else:
            assert x['budgetUs'] is None and not x['parallel']
        if x['status'] != 'completed':
            assert x['best'] == a and 'challengerScore' not in x and x['published'] < x['depth']
            continue
        assert x['completed'] and not x['timedOut']
        assert x['best'] == (a if x['deferred'] or x['challengerScore'] <= x['previousScore'] else b)


def quality(pairs, roots, grades, versions, configs, stable=True):
    by_config = defaultdict(lambda: defaultdict(list))
    for p in pairs:
        by_config[p['depth'], p['ms']][p['id']].append(p)
        for v in versions:
            item = p[v]
            assert item['result']['bestMove'] in roots[p['id']]['legalMoves']
            verify_pairs(item['pairs'], p['ms'])
    assert set(by_config) == {(d, ms) for d, ms, _ in configs}
    for d, ms, n in configs:
        group = by_config[d, ms]
        assert set(group) == {k for k, r in roots.items() if d not in (8, 9) or r['phase'] == 'endgame'}
        shift, unstable, noisy = {}, Counter(), Counter()
        changes = 0
        for key, rows in group.items():
            assert sorted(r['rep'] for r in rows) == list(range(n))
            moves = []
            for v in versions:
                results = [r[v]['result'] for r in rows]
                moves.append([r['bestMove'] for r in results])
                unstable[v] += len(set(moves[-1])) > 1
                noisy[v] += len({(r['bestMove'], r['score'], r['nodes']) for r in results}) > 1
            changes += sum(a != b for a, b in zip(*moves))
            if not grades:
                continue
            diffs = [delta(grades.get(key, {}), a, b) for a, b in zip(*moves)]
            if None in diffs:
                print('  excluded', key[:7], [(m, grades[key][m].get('unit'), grades[key][m].get('value'),
                      grades[key][m].get('unusable')) for m in sorted(set(sum(moves, [])))])
            else:
                shift[key] = mean(diffs)
        if stable and not ms:
            assert noisy[versions[-1]] == 0
        print(ms or d, len(group), 'changes', changes, 'unstable', list(unstable.values()), 'variable signature', list(noisy.values()))
        for v in versions:
            results = [p[v]['result'] for rows in group.values() for p in rows]
            checks = [x for rows in group.values() for p in rows for x in p[v]['pairs']]
            print(' ', v, 'depth/nodes/ms', [round(mean(r[k] for r in results), 3) for k in ('completedDepth', 'nodes', 'elapsedMs')],
                  'status', dict(Counter(x['status'] for x in checks)), 'deferred', sum(bool(x.get('deferred')) for x in checks),
                  'parallel', sum(x['parallel'] for x in checks))
        if shift:
            print('  mean without largest gain', round(mean(sorted(shift.values())[:-1]), 4))
            print('  n/mean/95%', len(shift), interval(list(shift.values())), 'better/same/worse',
                  [sum(((x > 0) - (x < 0)) == sign for x in shift.values()) for sign in (1, 0, -1)])
            print('  largest', [(k[:7], round(shift[k], 2)) for k in sorted(shift, key=lambda k: -abs(shift[k]))[:5]])
            for phase in ('opening', 'middlegame', 'endgame'):
                scores = [x for k, x in shift.items() if roots[k]['phase'] == phase]
                if scores:
                    print(' ', phase, len(scores), interval(scores))


def replays(data, args):
    special = data['special']
    roots = {r['id']: r for r in special['roots'].values()}
    check_grades(roots, {str(NODES): special['grades']}, args.teacher, args.jobs)
    counts = defaultdict(Counter)
    assert len(special['searches']) == 328
    for x in special['searches']:
        key, ms, v = x['k'], x['ms'], x['v']
        verify_pairs([dict(a, depth=a['d']) for a in x['steps']], ms)
        move = x['result']['bestMove']
        assert move in special['grades'][special['roots'][key]['id']]
        counts[key, ms, v][move] += 1
        if key == 'fc52485' and v == 'final':
            assert x['steps'][-1]['challenger'] == move == '3152'
            assert any(r['move'] == move and r['alpha'] < r['score'] < r['beta'] for r in x['roots'])
    for c in sorted(counts):
        print('replay', *c, dict(counts[c]))


def league(data, args):
    starts, games = data['starts'], data['games']
    wins, reasons, plies, scores, times = Counter(), Counter(), [], [], []
    roots, diffs, workers, colors = {}, [], Counter(), defaultdict(Counter)
    assert games['search'] == dict(depth=32, timeMs=6000, threads=2, rootVerification=True, forwardPruning=True,
                                   singularExtension=True, rootHeuristics=True)
    assert games['maxPlies'] == 1024
    assert len(starts) == len(games['pairs']) == 12
    for r, pair in zip(starts, games['pairs'], strict=True):
        assert r['id'] == pair['id'] and len(pair['records']) == 2
        points = []
        for expected, record in zip(VERSIONS, pair['records'], strict=True):
            g = record['learning']
            assert g['players'][g['red']]['name'] == expected and g['pairId'] == r['id']
            assert (record['setup'], record['initialTurn']) == (r['rootBoard'], r['rootTurn'])
            assert {info['name'] for info in g['players'].values()} == set(VERSIONS)
            assert all(info['engine'] == info['name'] + '.exe' for info in g['players'].values())
            assert 0 < len(g['timeline']) <= games['maxPlies']
            n = g['prefixPlies']
            assert n == len(r['prefixMoves'])
            assert [''.join(map(str, m[1:])) for m in record['moves'][:n]] == r['prefixMoves']
            board, turn = r['board'], r['turn']
            for i, (m, step) in enumerate(zip(record['moves'][n:], g['timeline'], strict=True), n + 1):
                assert (i, board, turn) == (step['ply'], step['board'], step['turn'])
                assert m == [turn, *map(int, step['code'])]
                board, turn, _ = play(board, turn, *m[1:])
                if 'source' in step:
                    assert step['source'] == 'forced'
                    workers['forced'] += 1
                else:
                    assert 0 <= step['threads'] <= 2 and step['ms'] >= 0
                    workers[step['threads']] += 1
                    times.append(step['ms'])
            assert turn == record['turn']
            plies.append(len(g['timeline']))
            reasons[g['reason']] += 1
            red_score = {'1-0': 1, '1/2-1/2': .5, '0-1': 0}[g['result']]
            points.append(red_score if expected == 'final' else 1 - red_score)
            wins[points[-1]] += 1
            colors['red' if expected == 'final' else 'black'][points[-1]] += 1
        scores.append(100 * mean(points))
        decision = first_difference(r, pair)
        if decision:
            root, a, b, ply = decision
            roots[r['id']] = root
            assert set(games['grades'][r['id']]) == {a, b}
            difference = delta(games['grades'][r['id']], a, b)
            if difference is not None:
                diffs.append(difference)
            print('game', r['id'][:7], points, 'first difference', ply, a, b, difference)
    assert set(roots) == set(games['grades'])
    print('colors', dict(colors), 'workers', workers, 'median/max', median(plies), max(plies),
          'above 6100 ms', sum(ms > 6100 for ms in times))
    check_grades(roots, {str(NODES): games['grades']}, args.teacher, args.jobs)
    print('games', dict(wins), 'points %', interval(scores), 'pairs', dict(Counter(scores)))
    print('endings', dict(reasons), 'plies', sum(plies), 'max ms', max(times), 'first cp', len(diffs), interval(diffs) if diffs else None)
    with ZipFile(args.folder / 'games-pgn.zip') as archive:
        assert len(archive.namelist()) == 24 and archive.testzip() is None


def development(folder, args, positions, sources):
    for group in read(folder / 'development.json.gz'):
        roots = {r['id']: r for r in group['suite']}
        for r in roots.values():
            assert r['sourceId'] not in sources
            assert positions.isdisjoint(classes(r['board'], r['turn'], r['legalMoves']))
        check_grades(roots, {str(group['nodes']): group['grades']}, args.teacher, args.jobs)
        by_level = defaultdict(lambda: defaultdict(list))
        for p in group['cases']:
            key = p['id']
            a, b = p['a']['bestMove'], p['b']['bestMove']
            assert {a, b}.issubset(roots[key]['legalMoves'])
            by_level[p['level']][key].append(delta(group['grades'].get(key, {}), a, b))
        for level, shifts in sorted(by_level.items()):
            assert set(shifts) == set(roots)
            values = [mean(xs) for xs in shifts.values() if None not in xs]
            print('development', group['name'], level, len(values), interval(values))


def supplements(data, grades, args):
    extra = read(args.folder / 'supp-grades.json.gz')
    ablation = read(args.folder / 'ablation.json.gz')
    trials = read(args.folder / 'counterfactual.json.gz')
    assert ablation['masks'] == CORES and ablation['binaries']['final'] == data['binaries']['final']
    assert all(trials['binaries'][v] == data['binaries'][v] for v in VERSIONS)
    roots = {r['id']: r for r in data['suite']}
    endings = {k: r for k, r in roots.items() if r['phase'] == 'endgame'}
    assert len(endings) == 84 and len(ablation['pairs']) == 420
    roots.update({r['id']: r for r in data['special']['roots'].values()})
    scores = {**grades, **data['special']['grades']}
    check_grades(roots, {str(NODES): extra}, args.teacher, args.jobs)
    for k, g in extra.items():
        assert set(scores.get(k, {})).isdisjoint(g)
        scores[k] = {**scores.get(k, {}), **g}
    for k, moves in choices(ablation['pairs'], ARMS).items():
        assert moves.issubset(scores[k])
    print('endgame extension only')
    quality(ablation['pairs'], endings, scores, ARMS, ABLATION)
    print('replays on separate cores')
    counts = defaultdict(Counter)
    for p in trials['pairs']:
        k = p['id']
        for v in (p['control'], 'final'):
            verify_pairs(p[v]['pairs'], p['ms'])
            m = p[v]['result']['bestMove']
            counts[k, p['ms'], v][m] += 1
            assert m in roots[k]['legalMoves']
    for (k, ms, v), dist in counts.items():
        print(' control', k[:7], ms, v, dict(dist), {m: scores[k][m].get('value') for m in dist})


def speed(data, folder, name='final'):
    if name != 'final':
        measurements = read(folder / f'{name}-speed.json.gz')
        versions = ['before', name]
        source = {'guard': 'checks', 'release': 'validation', 'capture': 'confirmatory'}[name]
        binaries = read(folder / f'{source}.json.gz')['binaries']
        assert measurements['binaries'] == {v: binaries[v] for v in versions}
        assert measurements['masks'] == [AVAILABLE_MASKS[int(name == 'guard')]]
        configs = [(7, 2, 0, 2), (9, 2, 0, 2), (32, 1, 131072, 1)]
    else:
        measurements = read(folder / 'speed.json.gz')
        assert measurements['binaries'] == data['binaries'] and measurements['masks'] == CORES
        versions, configs = VERSIONS, SPEED
    print('speed comparison', versions)
    for depth, threads, nodes, reps in configs:
        groups = defaultdict(list)
        for p in measurements['pairs']:
            if (p['depth'], p['threads'], p['limit']) == (depth, threads, nodes):
                groups[p['id']].append(p)
        assert set(groups) == {r['id'] for r in data['suite'] if depth != 9 or r['phase'] == 'endgame'}
        samples = []
        for ps in groups.values():
            assert sorted(p['rep'] for p in ps) == list(range(reps))
            for p in ps:
                for v in versions:
                    r = p[v]
                    assert r['proven'] or (r['nodes'] == nodes if nodes else r['completedDepth'] == depth)
            samples.append([[mean(p[v][key] for p in ps) for v in versions] for key in ('elapsedMs', 'nodes')])
        values = np.array(samples)
        ms, visits = values.mean(axis=0)
        nps = 1000 * visits / ms
        indices = np.random.default_rng(SEED).integers(0, len(values), size=(10000, len(values)))
        times, counts = values[indices].sum(axis=1).transpose(1, 2, 0)
        time_ratio = times[1] / times[0]
        rate_ratio = counts[1] / counts[0] / time_ratio
        print('speed', depth, threads, nodes, len(groups) * reps, 'ms', ms, 'nodes', visits, 'nps', nps,
              'time %', 100 * (ms[1] / ms[0] - 1), 100 * (np.quantile(time_ratio, [.025, .975]) - 1),
              'nps %', 100 * (nps[1] / nps[0] - 1), 100 * (np.quantile(rate_ratio, [.025, .975]) - 1))


def checking_lines(data, grades, args, positions, sources):
    checks = read(args.folder / 'checks.json.gz')
    scores = read(args.folder / 'checkgrades.json.gz')
    assert len(checks['pairs']) == 1152 and len(checks['suite']) == 384
    assert (checks['teacher'], checks['network'], checks['nodes']) == (TEACHER_SHA, NETWORK, NODES)
    assert checks['masks'] == CHECK_CORES and all(checks['binaries'][v] == data['binaries'][v] for v in VERSIONS)
    assert all(r['phase'] == 'endgame' for r in checks['suite'])
    frozen(checks['suite'], CHECKS_SHA, positions, sources)
    roots = {r['id']: r for r in checks['suite']}
    assert choices(checks['pairs'], CHECK_ARMS) == {k: set(v) for k, v in scores.items()}
    check_grades(roots, {str(NODES): scores}, args.teacher, args.jobs)
    for control in VERSIONS:
        print('fresh endgames', control, 'to guard')
        quality(checks['pairs'], roots, scores, [control, 'guard'], CHECK_LEVELS)
    marked = set()
    for p in checks['pairs']:
        for x in p['guard']['pairs']:
            if x.get('confirmCheckingLine'):
                assert x['parallel'] and x['checkingIncumbent'] and x['depth'] in (8, 9)
                assert x['status'] == 'completed' and x['mainLead'] < 50
                assert 0 < x['challengerScore'] - x['previousScore'] < 50
                marked.add((p['id'], p['ms'], p['rep']))
    changed = [key[:7] for key, ms, rep in marked for p in checks['pairs']
               if (key, ms, rep) == (p['id'], p['ms'], p['rep']) and
               p['final']['result']['bestMove'] != p['guard']['result']['bestMove']]
    print('confirmation', sorted({k[:7] for k, _, _ in marked}), 'searches', len(marked), 'different', changed)

    fixed_matches(data, args.folder / 'guardfixed.json.gz', checks['binaries'], 'guard')
    roots = {r['id']: r for r in data['suite'] + list(data['special']['roots'].values())}
    deep = read(args.folder / 'deeper.json.gz')
    check_grades(roots, deep, args.teacher, args.jobs)
    for k, group in deep[str(4 * NODES)].items():
        print('deep', k[:7], {m: (s.get('unit'), s.get('value'), s.get('unusable')) for m, s in group.items()})
    reference = defaultdict(dict)
    for level in [grades, data['special']['grades'], read(args.folder / 'supp-grades.json.gz'), deep[str(NODES)]]:
        for k, group in level.items():
            reference[k].update(group)
    named_replays(args.folder / 'guardrun.json.gz', checks['binaries'], 'guard', 148, roots, reference)
    reference.update(scores)
    roots.update({r['id']: r for r in checks['suite']})
    return roots, reference


def fixed_matches(data, path, binaries, name):
    fixed = read(path)
    assert fixed[name] == binaries[name] and fixed['mask'] == AVAILABLE_MASKS[10]
    targets = {(p['id'], p['depth'], p['rep']): p['final'] for p in data['pairs'] if not p['ms'] and p['rep'] < 2}
    for p in fixed['searches']:
        old = targets.pop((p['id'], p['depth'], p['rep']))
        assert bench.signature(old['result']) == bench.signature(p[name]['result'])
        verify_pairs(p[name]['pairs'], 0)
    assert not targets and len(fixed['searches']) == 1416
    print('fixed matches', name, len(fixed['searches']))


def named_replays(path, binaries, name, count, roots, reference):
    timed = read(path)
    assert timed['mask'] == AVAILABLE_MASKS[int(path.name not in ('risk-replay.json.gz', 'cost-replay.json.gz'))]
    assert len(timed['pairs']) == count
    assert timed['binaries'] == {v: binaries[v] for v in ('before', name)}
    frequencies, totals = defaultdict(Counter), defaultdict(Counter)
    seen = set()
    for p in timed['pairs']:
        key = p['id']
        record = (key, p['ms'], p['rep'])
        assert record not in seen
        seen.add(record)
        for v in ('before', name):
            r = p[v]
            move = r['result']['bestMove']
            assert move in reference[key], (name, key, move)
            if 'legalMoves' in roots[key]:
                assert move in roots[key]['legalMoves']
            else:
                assert key.startswith('6201e3c')
            verify_pairs(r['pairs'], p['ms'])
            if v == name and p['depth'] == 7:
                assert r['pairs'][-1]['challenger'] == move == '3152'
            if v == 'capture' and key.startswith('495efe5'):
                check = next(x for x in r['pairs'] if x['depth'] == 9)
                assert check['captureUpperGap'] == 16 and check['challenger'] == '7939'
            frequencies[key[:7], p['ms'], v][move] += 1
            totals[key[:7], v][move] += 1
    for key, c in sorted(frequencies.items()):
        print(name, 'replay', *key, dict(c))
    for key, c in sorted(totals.items()):
        print(name, 'all', *key, dict(c))


def endgame_batches(data, roots, reference, args, positions, sources):
    batches = [('validation', 'valgrades', VALIDATION_ARMS, VALIDATION_SHA, 200),
               ('confirmatory', 'capgrades', CAPTURE_ARMS, CAPTURE_SHA, 160)]
    binaries = {}
    for source, grades_file, arms, digest, size in batches:
        name = arms[1]
        current = read(args.folder / f'{source}.json.gz')
        grades = read(args.folder / f'{grades_file}.json.gz')
        assert len(current['suite']) == size and len(current['pairs']) == 3 * size
        assert current['binaries']['before'] == data['binaries']['before'] and current['masks'] == VALIDATION_CORES
        assert (current['teacher'], current['network'], current['nodes']) == (TEACHER_SHA, NETWORK, NODES)
        frozen(current['suite'], digest, positions, sources)
        by_group = Counter((r['group'], r['turn']) for r in current['suite'])
        assert len(by_group) == 4 and set(by_group.values()) == {size // 4}
        assert all(r['phase'] == 'endgame' for r in current['suite'])
        by_id = {r['id']: r for r in current['suite']}
        assert choices(current['pairs'], arms) == {k: set(v) for k, v in grades.items()}
        check_grades(by_id, {str(NODES): grades}, args.teacher, args.jobs)
        binaries[name] = current['binaries'][name]
        print('fresh endgames', source, current['binaries'])
        quality(current['pairs'], by_id, grades, arms, CHECK_LEVELS)
        for tag in ['confirmCheckingLine', 'captureUpperGap']:
            cases = [p['id'][:7] for p in current['pairs'] for x in p[name]['pairs'] if tag in x]
            print(tag, len(cases), sorted(set(cases)))
        roots.update(by_id)
        reference.update(grades)
        if name == 'release':
            for filename in ['checkdeep', 'waiver-grades', 'release-extra-grades']:
                extra = read(args.folder / f'{filename}.json.gz')
                if filename == 'checkdeep':
                    extra = {str(4 * NODES): extra}
                check_grades(roots, extra, args.teacher, args.jobs)
                for k, group in extra.get(str(NODES), {}).items():
                    reference[k].update(group)
                for k, group in extra[str(4 * NODES)].items():
                    print('deep', k[:7], {m: (s['move'], s['unit'], s['value']) for m, s in group.items()})
            named_replays(args.folder / 'risk-replay.json.gz', current['binaries'], name, 12, roots, reference)
        fixed_matches(data, args.folder / f'{name}-fixed.json.gz', current['binaries'], name)
        named_replays(args.folder / f'{name}-replay.json.gz', current['binaries'], name,
                      160 if name == 'release' else 174, roots, reference)
        speed(data, args.folder, name)
    deep = read(args.folder / 'capture-deep.json.gz')
    check_grades(by_id, deep, args.teacher, args.jobs)
    for key, group in deep[str(4 * NODES)].items():
        assert group['free']['move'] in group and set(grades[key]).issubset(group)
        print('deep', key[:7], {m: (s['move'], s['unit'], s['value']) for m, s in group.items()})
    named_replays(args.folder / 'cost-replay.json.gz', current['binaries'], 'capture', 14, roots, reference)
    capture_effect(args, roots, reference, binaries)


def capture_effect(args, roots, reference, binaries):
    sample = read(args.folder / 'capture-ablation.json.gz')
    assert sample['binaries'] == binaries and sample['masks'] == [AVAILABLE_MASKS[i] for i in [0, 10, 11]]
    ids = [r['id'] for name in ('checks', 'validation', 'confirmatory')
           for r in read(args.folder / f'{name}.json.gz')['suite']]
    assert len(sample['pairs']) == len(set(ids)) == 744
    assert set(ids) == {p['id'] for p in sample['pairs']}
    touched, switches, nodes = [], [], Counter()
    for p in sample['pairs']:
        k = p['id']
        for v in binaries:
            r = p[v]['result']
            assert r['bestMove'] in roots[k]['legalMoves'] and (r['completedDepth'] == 9 or r['proven'])
            verify_pairs(p[v]['pairs'], 0)
            nodes[v] += r['nodes']
        a, b = (p[v]['result'] for v in ('release', 'capture'))
        if any('captureUpperGap' in pair for pair in p['capture']['pairs']):
            touched.append(k[:7])
        else:
            assert bench.signature(a) == bench.signature(b)
        if a['bestMove'] != b['bestMove']:
            switches.append(k[:7])
            print('capture changed', k[:7], [(m, reference[k][m]['unit'], reference[k][m]['value'])
                  for m in (a['bestMove'], b['bestMove'])])
    print('capture effect', touched, switches, dict(nodes), 'nodes %', 100 * (nodes['capture'] / nodes['release'] - 1))


def fixed_replay(engine, data):
    for k, depth, expected in [('5071255', 7, '1031'), ('fc52485', 7, '3152'), ('900f44d', 7, '4132'),
                               ('a6b098f', 9, '4347'), ('495efe5', 9, '7939')]:
        row = next(r for key, r in data.items() if key.startswith(k))
        results = [bench.search(engine, row, threads=2, depth=depth) for _ in range(4)]
        assert len({bench.signature(r) for r in results}) == 1
        assert results[0]['bestMove'] == expected
        print('fixed replay', k, bench.signature(results[0]))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--folder', type=Path, default=HERE)
    parser.add_argument('--teacher', type=Path)
    parser.add_argument('--engine', type=Path)
    parser.add_argument('--jobs', type=int, default=4)
    args = parser.parse_args()
    if not __debug__:
        parser.error('This audit needs Python assertions.')
    data = read(args.folder / 'results.json.gz')
    grades = read(args.folder / 'grades.json.gz')
    assert (data['teacher'], data['network'], data['nodes']) == (TEACHER_SHA, NETWORK, NODES)
    assert data['masks'] == MASKS and len(data['suite']) == 180
    positions, sources = set(), set()
    frozen(data['suite'], SUITE_SHA, positions, sources)
    roots = {r['id']: r for r in data['suite']}
    assert choices(data['pairs']) == {k: set(v) for k, v in grades.items()}
    check_grades(roots, {str(NODES): grades}, args.teacher, args.jobs)
    quality(data['pairs'], roots, grades, VERSIONS, CONFIGS)
    if 'starts' in data:
        frozen(data['starts'], STARTS_SHA, positions, sources)
        replays(data, args)
        league(data, args)
        supplements(data, grades, args)
        speed(data, args.folder)
        roots, reference = checking_lines(data, grades, args, positions, sources)
        speed(data, args.folder, 'guard')
        endgame_batches(data, roots, reference, args, positions, sources)
        development(args.folder, args, positions, sources)
        if args.engine:
            fixed_replay(args.engine, roots)
    print('verified', len(sources), 'distinct games, frozen inputs and search results')


if __name__ == '__main__':
    main()
