"""Verify the saved searches, teacher decisions and paired games. Python 3.10+, NumPy."""
import argparse
from pathlib import Path
from collections import Counter, defaultdict
from hashlib import sha256
from math import comb
import json
from statistics import mean, median

import numpy as np

from measure import (CONFIGS, HERE, MASKS, SPEED, NETWORK, TEACHER_SHA, VERSIONS, bench,
                     candidates, difficult, grade, history_risk, read)
from nnue_short_positions import classes
from nnue_teacher_v2 import play

PHASES = ('opening', 'middlegame', 'endgame')
SEED = 20261213


def interval(xs):
    rng = np.random.default_rng(SEED)
    values = np.array(xs, dtype=float)
    samples = rng.choice(values, size=(10000, len(xs))).mean(axis=1)
    return tuple(round(float(n), 4) for n in (values.mean(), *np.quantile(samples, [.025, .975])))


def frozen(rows, digest, seen, sources):
    text = (json.dumps(rows, ensure_ascii=False, indent=2) + '\n').replace('\n', '\r\n')
    assert sha256(text.encode()).hexdigest() == digest
    counts = Counter((r['phase'], r['turn'], r['group']) for r in rows)
    assert len(counts) == 18 and set(counts.values()) == {len(rows) // 18}
    for r in rows:
        assert r['sourceId'] not in sources
        sources.add(r['sourceId'])
        assert len(set(r['legalMoves'])) == len(r['legalMoves'])
        keys = classes(r['board'], r['turn'], r['legalMoves'])
        assert seen.isdisjoint(keys)
        seen.update(keys)
        board, turn = r['rootBoard'], r['rootTurn']
        h = dict(origin=board, first=turn, moves=[])
        for m in r['prefixMoves']:
            board, turn, capture = play(board, turn, *map(int, m))
            if capture:
                h = dict(origin=board, first=turn, moves=[])
            else:
                h['moves'].append(m)
        assert (board, turn, h) == (r['board'], r['turn'], r['reversible'])
        assert len(h['moves']) == r['quietPlies']
        assert r['phase'] == ('endgame' if sum(c in '12689d' for c in board) < 6 else
                              'opening' if len(r['prefixMoves']) <= 14 else 'middlegame')


def cp(r):
    return r.get('unit') == 'cp' and 'unusable' not in r


def latest(grades, key):
    return next(grades[k][key] for k in sorted(grades, key=int, reverse=True) if key in grades[k])


def delta(g, a, b):
    if a == b:
        return 0
    if cp(g[a]) and cp(g[b]):
        return g[b]['value'] - g[a]['value']
    return None


def check_grades(roots, grades, teacher, jobs):
    queries = []
    for budget, level in grades.items():
        for key, group in level.items():
            r = roots[key]
            for move, item in group.items():
                if 'unusable' not in item:
                    assert item['move'] == item['pv'][0] and 0 <= item['nodes'] < int(budget)
                    assert move == 'free' or item['move'] == move
                    assert item['unit'] in ('cp', 'mate') and not history_risk(r, item['pv'])
                queries.append((r, int(budget), move, item))
    if teacher:
        assert bench.sha(teacher) == TEACHER_SHA
        def check(task):
            r, budget, m, item = task
            actual = grade(teacher, r, budget, None if m == 'free' else m)
            assert actual == item, (r['id'], budget, m, actual, item)
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(jobs) as pool:
            list(pool.map(check, queries))
    print('teacher queries', len(queries), [(k, len(g), sum(map(len, g.values()))) for k, g in grades.items()])


def check_pair(p, r, v):
    item = p[v]
    assert item['result']['bestMove'] in r['legalMoves']
    used, ceiling = 0, None
    for x in item['pairs']:
        a, b = x['previous'], x['challenger']
        assert a != b and {a, b}.issubset(r['legalMoves'])
        if x.get('parallel'):
            assert p['ms'] and v == 'after' and x['forcing'] and x['depth'] >= 8
        if x['attempts'] and p['ms']:
            if ceiling is None:
                ceiling = min(p['ms'] * 150, 600000 if x.get('forcing') else 150000)
            assert 0 < x['budgetUs'] <= ceiling - used
            assert x.get('forcing') or x['budgetUs'] <= 150000
            used += x['elapsedUs']
        else:
            assert x['budgetUs'] is None
        if x['status'] != 'completed':
            assert 'challengerScore' not in x and x['best'] == a and x['published'] < x['depth']
        else:
            assert not x['timedOut'] and x['completed']
            expected = a if x['previousScore'] >= x['challengerScore'] or x['deferred'] else b
            assert x['best'] == expected


def quality(pairs, roots, grades):
    for depth, ms, reps in CONFIGS:
        groups = defaultdict(list)
        for p in pairs:
            if (p['depth'], p['ms']) == (depth, ms):
                groups[p['id']].append(p)
        assert set(groups) == set(roots)
        shift, volatility, match = {}, Counter(), Counter()
        losses, excluded, changes = [], Counter(), 0
        switches = Counter()
        for key, group in groups.items():
            assert sorted(p['rep'] for p in group) == list(range(reps))
            g = latest(grades, key)
            moves = [[p[v]['result']['bestMove'] for p in group] for v in VERSIONS]
            switches[tuple(len(set(ms)) > 1 for ms in moves)] += 1
            for v, side in zip(VERSIONS, moves):
                volatility[v] += len(set(side)) > 1
                if 'unusable' not in g['free']:
                    match[v] += side.count(g['free']['move'])
            changes += sum(a != b for a, b in zip(*moves))
            diffs = [delta(g, a, b) for a, b in zip(*moves)]
            if None not in diffs:
                shift[key] = mean(diffs)
            else:
                print('  excluded divergence', key[:7], [(m, g[m].get('unit'), g[m].get('value'),
                      g[m].get('unusable')) for m in sorted(set(moves[0] + moves[1]))])
            ref = g.get(g['free'].get('move'), {})
            results = [ref] + [g[m] for side in moves for m in side]
            if not ref or 'unusable' in g['free'] or any('unusable' in x for x in results):
                excluded['invalid'] += 1
            elif not all(map(cp, results)):
                excluded['mate'] += 1
            else:
                losses.append([mean(max(0, ref['value'] - g[m]['value']) for m in side) for side in moves])
        print('config', ms or depth, 'changes', changes, 'unstable', dict(volatility), 'match', dict(match),
              'out of', reps * sum('unusable' not in latest(grades, k)['free'] for k in roots))
        a, b = switches[True, False], switches[False, True]
        p_value = min(1, 2 * sum(comb(a + b, j) for j in range(min(a, b) + 1)) / 2 ** (a + b))
        print('  unstable only before, only after, exact McNemar p', a, b, round(p_value, 5))
        print('  ref loss', len(losses), excluded, *[(round(mean(x), 4), sum(m >= 150 for m in x))
                                                      for x in zip(*losses)],
              'loss reduction', interval([a - b for a, b in losses]))
        print('  pair delta', len(shift), interval(list(shift.values())),
              'better/equal/worse', [sum(np.sign(x) == sign for x in shift.values()) for sign in (1, 0, -1)])
        print('  phases', [round(mean(s for k, s in shift.items() if roots[k]['phase'] == phase), 3)
                            for phase in PHASES], 'largest', [(k[:7], round(shift[k], 2)) for k in
                            sorted(shift, key=lambda n: -abs(shift[n]))[:4]])
        for v in VERSIONS:
            rows = [p[v] for group in groups.values() for p in group]
            checks = [(key, x) for key, group in groups.items() for p in group for x in p[v]['pairs']]
            rejected = Counter()
            for key, x in checks:
                if x['status'] != 'completed' or x['previousScore'] < x['challengerScore']:
                    continue
                diff = delta(latest(grades, key), x['previous'], x['challenger'])
                category = 'ungraded' if diff is None else 'worse' if diff < 0 else 'better' if diff > 0 else 'equal'
                rejected[category] += 1
            print(' ', v, 'avg depth, nodes, ms', [round(mean(z['result'][k] for z in rows), 3)
                  for k in ('completedDepth', 'nodes', 'elapsedMs')], 'pawn', sum(z['pawn'] for z in rows),
                  'parallel', sum(bool(x.get('parallel')) for _, x in checks), 'status',
                  dict(Counter(x['status'] for _, x in checks)), 'deferred', sum(bool(x.get('deferred')) for _, x in checks),
                  'rejected challenger', dict(rejected))


def check_searches(data, args):
    roots = {r['id']: r for r in data['suite']}
    assert len(roots) == 144 and len(data['pairs']) == len(roots) * sum(c[-1] for c in CONFIGS)
    for p in data['pairs']:
        for v in VERSIONS:
            check_pair(p, roots[p['id']], v)
    moves = candidates(data)
    for nodes in ('524288', '2097152', '8388608'):
        level = data['grades'][nodes]
        assert set(level) == set(moves)
        for k, g in level.items():
            required = moves[k] | {'free'}
            m = g['free'].get('move')
            if m in roots[k]['legalMoves']:
                required.add(m)
            assert set(g) == required
        moves = {k: set(g) - {'free'} for k, g in level.items() if difficult(g)}
    check_grades(roots, data['grades'], args.teacher, args.jobs)
    quality(data['pairs'], roots, data['grades'])


def changed(pairs):
    out = defaultdict(set)
    for p in pairs:
        old, new = (p[k]['result']['bestMove'] for k in VERSIONS)
        if old != new:
            out[p['id']].update([old, new])
    return out


def compare_high(data, args):
    roots = {r['id']: r for r in data['suite']}
    high = data['high']
    assert {k: set(g) for k, g in high.items()} == changed(data['pairs'])
    check_grades(roots, {'8388608': high}, args.teacher, args.jobs)
    for depth, ms, reps in CONFIGS:
        by_id = defaultdict(list)
        for p in data['pairs']:
            if p['depth'] != depth or p['ms'] != ms:
                continue
            k = p['id']
            a, b = (p[v]['result']['bestMove'] for v in VERSIONS)
            by_id[k].append(delta(high.get(k), a, b))
        diff = {k: mean(vals) for k, vals in by_id.items() if None not in vals}
        print('8M', ms or depth, len(diff), interval(list(diff.values())),
              'phase means', [round(mean(s for k, s in diff.items() if roots[k]['phase'] == stage), 3)
                              for stage in PHASES],
              'largest', [(k[:7], round(diff[k], 3)) for k in sorted(diff, key=lambda x: -abs(diff[x]))[:4]])


def development_checks(data):
    import sys
    sys.path.insert(0, str(HERE.parent / 'search-quality-2026-12-12'))
    from calibrate import eligible, fit
    from measure import development
    old, decisions = development()
    pilot = data['development']
    baseline, grades = pilot['baseline'], pilot['scores']
    assert old['engines']['after'] == data['binaries']['before']
    for k, ms in decisions.items():
        assert ms.issubset(baseline['524288'][k])
    for config in old['configs'].values():
        if config['threads'] != 2 or config['depth'] < 5:
            continue
        loss = []
        for group in zip(*config['rounds'], strict=True):
            g = latest(baseline, group[0]['id'])
            ref = g.get(g['free'].get('move'), {})
            options = [g[t['after']['bestMove']] for t in group]
            if 'unusable' not in g['free'] and all(map(cp, [ref, *options])):
                loss.append(mean(max(0, ref['value'] - x['value']) for x in options))
        print('dev baseline', config['ms'] or config['depth'], len(loss), round(mean(loss), 3),
              '150+', sum(x >= 150 for x in loss))
    for version in ('attack28', 'shield28', 'search2'):
        for d in (5, 6, 7, 1000):
            subset = [row for row in pilot['pilot'] if row['d'] == d]
            assert {row['id'] for row in subset} == set(decisions) and len(subset) == 180
            values = [delta(latest(grades, row['id']), row['before']['bestMove'], row[version]['bestMove'])
                      for row in subset]
            print('dev', version, d, len(values) - values.count(None),
                  round(mean(v for v in values if v is not None), 4))
    rows = read(HERE.parent / 'search-quality-2026-12-12/calibration.json.gz')['rows']
    rows = [r for r in rows if eligible(r) and r['set'] in ('train', 'development')]
    train = np.array([r['set'] == 'train' for r in rows])
    mid = np.array([r['phase'] == 'middlegame' for r in rows])
    side = np.array([1 if r['turn'] == 'red' else -1 for r in rows])
    y = side * np.array([r['grade']['value'] for r in rows])
    score, weight, blocked = np.array(pilot['static']).T
    assert train.sum() == 1849 and len(score) == len(rows) == 2753
    plain = np.column_stack([score, side])
    enriched = np.column_stack([plain, blocked * weight / 16])
    a = fit(plain[train], y[train], 12)
    b = fit(enriched[train], y[train], 12)
    err = abs(enriched @ b - y) - abs(plain @ a - y)
    print('palace feature coefficient and held out MAE delta', round(b[2] / b[0], 3),
          round(err[~train].mean(), 4), round(err[~train & mid].mean(), 4))


def check_special(data, args):
    s = data['special']
    assert len(s['core']) == len(s['trial']) == 48 and len(s['stress']) == 146
    for group in ('core', 'trial', 'stress'):
        for item in s[group]:
            for pair in item['steps']:
                if 'challenger' not in pair:
                    continue
                if not pair['completed']:
                    assert pair['best'] == pair['previous'] and 'challengerScore' not in pair
                    assert pair['published'] < pair['depth']
        print(group, dict(Counter((x['v'], x['k'], x['ms'], x['result']['bestMove']) for x in s[group]
                                  if x['ms'] and x['k'] in ('3da9e94', '6201e3c', '7cb9e42'))))
    for version, expected in zip(VERSIONS, ['3041', '7671']):
        item, = [x for x in s['stress'] if x['v'] == version and x['k'] == '3da9e94' and x['t'] == 1]
        assert item['result']['bestMove'] == expected and item['d'] == 9
        check = item['steps'][-1]
        print('3da9e94', version, check['previousScore'], check['challengerScore'], 'nodes', check['nodes'])
        if args.engine and version == 'after':
            r = bench.search(args.engine, s['roots']['3da9e94'], depth=9, mode='lite')
            assert r['result']['bestMove'] == expected and r['counters']['pawnReplyProtections'] > 0
    if 'scores' in s:
        check_grades({r['id']: r for r in s['roots'].values()}, s['scores'], args.teacher, args.jobs)
        for n, group in s['scores'].items():
            for k, choices in group.items():
                print('special', n, k[:7], [(m, x.get('unit'), x.get('value'), x.get('unusable'))
                                           for m, x in choices.items()])


def first_difference(r, pair):
    old_red, new_red = [record['learning']['timeline'] for record in pair['records']]
    h = dict(r['reversible'], moves=r['reversible']['moves'].copy())
    board, turn = r['board'], r['turn']
    for ply, (a, b) in enumerate(zip(old_red, new_red, strict=True)):
        assert (a['board'], a['turn']) == (b['board'], b['turn']) == (board, turn)
        if a['code'] != b['code']:
            before, after = (a, b) if turn == 'red' else (b, a)
            return (dict(id=r['id'], board=board, turn=turn, reversible=h, quietPlies=len(h['moves'])),
                    before['code'], after['code'], ply)
        board, turn, captured = play(board, turn, *map(int, a['code']))
        if captured:
            h = dict(origin=board, first=turn, moves=[])
        else:
            h['moves'].append(a['code'])
    return None


def check_games(data, games, args):
    assert games['binaries'] == data['binaries']
    assert games['search'] == dict(depth=32, timeMs=5000, threads=2, rootVerification=True, forwardPruning=True,
                                   singularExtension=True, rootHeuristics=True)
    assert games['maxPlies'] == 1024 and len(games['pairs']) == len(data['games']) == 72
    wins, colors, phases, outcomes = Counter(), defaultdict(Counter), defaultdict(Counter), Counter()
    pts, lengths, times, threads = [], [], [], Counter()
    turns = defaultdict(list)
    margins, starts, gaps, shared = Counter(), {}, [], []
    clean, slow = [], []
    for r, pair in zip(data['games'], games['pairs'], strict=True):
        assert pair['id'] == r['id'] and pair['mask'] in MASKS
        assert [q['learning']['red'] for q in pair['records']] == ['a', 'b']
        result, elapsed = [], []
        for game in pair['records']:
            info = game['learning']
            red = info['red']
            assert (game['setup'], game['initialTurn']) == (r['rootBoard'], r['rootTurn'])
            assert (info['pairId'], info['group'], info['phase']) == (r['id'], r['sourceId'], r['phase'])
            n = info['prefixPlies']
            assert n == len(r['prefixMoves'])
            assert all(info['players'][seat]['name'] == name and
                       info['players'][seat]['engine'] == name + '.exe'
                       for seat, name in zip(('a', 'b'), VERSIONS))
            assert [''.join(map(str, m[1:])) for m in game['moves'][:n]] == r['prefixMoves']
            board, turn = r['board'], r['turn']
            assert 0 < len(info['timeline']) <= games['maxPlies']
            lengths.append(len(info['timeline']))
            for i, (move, step) in enumerate(zip(game['moves'][n:], info['timeline'], strict=True), n + 1):
                assert (step['ply'], step['board'], step['turn']) == (i, board, turn)
                assert move == [turn, *map(int, step['code'])]
                player = red if turn == 'red' else ('b' if red == 'a' else 'a')
                board, turn, _ = play(board, turn, *move[1:])
                if 'source' in step:
                    assert step['source'] == 'forced'
                    threads['forced'] += 1
                else:
                    assert 0 <= step['threads'] <= 2 and step['ms'] >= 0
                    threads[step['threads']] += 1
                    elapsed.append(step['ms'])
                    if step['threads']:
                        turns[player].append(step)
            assert turn == game['turn']
            point = {'1-0': 1, '0-1': 0, '1/2-1/2': .5}[info['result']]
            point = point if red == 'b' else 1 - point
            result.append(point)
            wins[point] += 1
            colors['red' if red == 'b' else 'black'][point] += 1
            phases[r['phase']][point] += 1
            outcomes[info['reason']] += 1
        times.extend(elapsed)
        pts.append(mean(result))
        margins[round(2 * sum(result) - 2)] += 1
        if max(elapsed, default=0) > 5100:
            slow.append((r['id'][:7], max(elapsed)))
        else:
            clean.append(pts[-1])
        decision = first_difference(r, pair)
        if decision is None:
            continue
        board, a, b, ply = decision
        k = r['id']
        starts[k] = board
        shared.append(ply)
        low = games['grades']['2097152'][k]
        assert set(low) == {a, b}
        if difficult(low):
            assert set(games['grades']['8388608'][k]) == {a, b}
        g = latest(games['grades'], k)
        value = delta(g, a, b)
        if value is not None:
            gaps.append(value)
        if value is None or difficult(low) or abs(value) >= 100:
            print('first difference', k[:7], ply, a, b, delta(low, a, b), value,
                  [(m, x.get('unit'), x.get('value'), x.get('unusable')) for m, x in g.items()])
    assert set(games['grades']['2097152']) == set(starts)
    assert set(games['grades']['8388608']) == {k for k, g in games['grades']['2097152'].items() if difficult(g)}
    check_grades(starts, games['grades'], args.teacher, args.jobs)
    print('games, paired score, margins', wins, interval(pts), dict(margins))
    for stage in PHASES:
        print('paired', stage, interval([q for q, r in zip(pts, data['games']) if r['phase'] == stage]))
    print('by color', dict(colors), 'phase', dict(phases), 'reasons', dict(outcomes))
    print('plies', sum(lengths), mean(lengths), median(lengths), max(lengths), 'workers', threads)
    print('max ms', max(times), 'over 5100', sum(t > 5100 for t in times), slow,
          'remaining pairs', len(clean), interval(clean) if clean else None)
    for v in ('a', 'b'):
        print('avg search', v, len(turns[v]), {k: round(mean(s[k] for s in turns[v]), 3)
                                             for k in ('depth', 'nodes', 'ms')})
    print('first difference', len(shared), 'median shared plies', median(shared), 'comparable', len(gaps),
          'better/equal/worse', [sum(np.sign(x) == sign for x in gaps) for sign in (1, 0, -1)], interval(gaps))


def check_speed(data):
    speed = read(HERE / 'speed.json.gz')
    assert speed['binaries'] == data['binaries']
    for depth, threads, limit, reps in SPEED:
        groups = defaultdict(list)
        for p in speed['pairs']:
            if (p['depth'], p['threads'], p['limit']) == (depth, threads, limit):
                groups[p['id']].append(p)
        assert set(groups) == {r['id'] for r in data['suite']}
        rows, elapsed, nodes = [], [], []
        for group in groups.values():
            assert sorted(p['rep'] for p in group) == list(range(reps))
            for p in group:
                rows.append(p)
                for v in VERSIONS:
                    r = p[v]
                    assert r['proven'] or (r['nodes'] == limit if limit else r['completedDepth'] == depth)
            elapsed.append([mean(p[v]['elapsedMs'] for p in group) for v in VERSIONS])
            nodes.append([mean(p[v]['nodes'] for p in group) for v in VERSIONS])
        ms, visits = np.array(elapsed, dtype=float), np.array(nodes, dtype=float)
        samples = np.random.default_rng(SEED).integers(0, len(ms), (10000, len(ms)))

        def ratio(arr):
            return arr[..., 1] / arr[..., 0]
        time_ratio = ratio(ms[samples].sum(axis=1))
        nps_ratio = ratio(visits[samples].sum(axis=1)) / time_ratio
        nps = 1000 * visits.sum(axis=0) / ms.sum(axis=0)
        expected = [1000 * sum(p[v]['nodes'] for p in rows) / sum(p[v]['elapsedMs'] for p in rows)
                    for v in VERSIONS]
        assert np.allclose(nps, expected)
        print('speed', depth, threads, limit, len(rows), 'changed',
              sum(p['before']['bestMove'] != p['after']['bestMove'] for p in rows),
              'mean ms', ms.mean(axis=0), 'nodes', visits.mean(axis=0),
              'nps', nps, 'nps ratio', ratio(nps),
              'time ratio CI', np.quantile(time_ratio, [.025, .975]),
              'nps ratio CI', np.quantile(nps_ratio, [.025, .975]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', type=Path)
    parser.add_argument('--teacher', type=Path)
    parser.add_argument('--jobs', type=int, default=8)
    parser.add_argument('--positions-only', action='store_true')
    args = parser.parse_args()
    if not __debug__:
        parser.error('Enable Python assertions before running this check.')
    data = read(HERE / 'measurements.json.gz')
    assert data['teacher'] == TEACHER_SHA and data['network'] == NETWORK and data['masks'] == MASKS
    seen, sources = set(), set()
    frozen(data['suite'], '3695748c060acbde24b2842a72b050aa8771181abf47a19c384de2316efca752', seen, sources)
    frozen(data['games'], '9eb458cff60e8cdd14c0d9bf1b663dc2fff81e5b033174e2d2364b788e684cef', seen, sources)
    from measure import development
    prior, _ = development()
    for cohort in (prior, prior['pilot'], prior['second']):
        for r in cohort['suite']:
            assert r['sourceId'] not in sources
            assert seen.isdisjoint(classes(r['board'], r['turn'], r['legalMoves']))
    development_checks(data)
    check_searches(data, args)
    check_special(data, args)
    compare_high(data, args)
    if not args.positions_only:
        check_speed(data)
        check_games(data, read(HERE / 'games.json.gz'), args)


if __name__ == '__main__':
    main()
