"""Recompute the game-level results and the offline viewer. Python 3.10+, NumPy."""
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
from statistics import mean, median
import sys

import numpy as np

from run_games import ARMS, HERE, SEARCH, frozen_games, paired_rows, positions, read, starts
from teacher import (DEEP, NETWORK, PAIRED, SCREEN, TEACHER_SHA, conversion_choices, conversion_rows,
                     deep_requests, match_requests, repeated_choices, repeated_requests)
from verify import check_grades, delta, interval
from arena_continuity import continuation, game_summary, history_digest


def grades(folder, filename, nodes, roots, expected):
    data = read(folder / filename)
    assert (data['nodes'], data['teacher'], data['network']) == (nodes, TEACHER_SHA, NETWORK)
    scores = data['scores']
    assert {k: set(v) for k, v in scores.items()} == expected
    for key in scores:
        assert data['histories'][key] == history_digest(roots[key])
    check_grades(roots, {str(nodes): scores}, None, 0)
    return scores


def grade_type(first, second):
    if 'unusable' in first or 'unusable' in second:
        return 'unusable'
    if first['unit'] == second['unit'] == 'cp':
        diff = second['value']-first['value']
        return 'better' if diff > 0 else 'worse' if diff < 0 else 'equal'

    def mate(r):
        return 0 if r['unit'] != 'mate' else (1 if r['value'] > 0 else -1)
    shift = mate(second) - mate(first)
    return 'mateBetter' if shift > 0 else 'mateWorse' if shift < 0 else 'sameMateSign'


def value(result, sign=1):
    if 'unusable' in result:
        return None
    n = result['value']*sign
    return n if result['unit'] == 'cp' else ('+' if n > 0 else '-')+'M'+str(abs(n))


def fixed(folder, match, mode='fixed'):
    data = read(folder/(mode+'.json.gz'))
    assert data['binaries'] == match['binaries']
    rows = list(paired_rows(data))
    roots = {r['id']: r for _, r, p in rows}
    expected = {r['id']: {p[k]['bestMove'] for k in ARMS}
                for _, r, p in rows if p['control']['bestMove'] != p['after']['bestMove']}
    scores = grades(folder, 'paired.json.gz' if mode == 'fixed' else 'warm.json.gz', PAIRED, roots, expected)
    types = Counter()
    by_game = defaultdict(list)
    plans = Counter()
    seen = {}
    for i, r, p in rows:
        a, b = (p[k]['bestMove'] for k in ARMS)
        ply = r['ply']
        seen[i, ply] = r, p
        for lag in (2, 4, 6):
            if (i, ply-lag) not in seen:
                continue
            old = seen[i, ply-lag][1]
            left, right = (old[arm]['pv'][:lag+1] for arm in ARMS)
            actual = [seen[i, n][0]['code'] for n in range(ply-lag, ply)]
            if len(left) == lag+1 and left == right and left[:-1] == actual:
                plans[lag, a == left[-1], b == left[-1]] += 1
        g = scores.get(r['id'], {})
        diff = delta(g, a, b)
        if diff is not None:
            by_game[i].append(diff)
        if a != b:
            types[grade_type(g[a], g[b])] += 1
    assert len(by_game) == len(list(frozen_games()))
    print('shared predictions', plans)
    assert len(rows) == len(data['points'])
    print(mode, len(rows), 'different', len(scores), types,
          'game means', interval([mean(x) for x in by_game.values()]))
    print('per game', [(len(x), sum(x)) for x in by_game.values()])
    for k in ARMS:
        print(k, 'nodes', sum(p[k]['nodes'] for _, _, p in rows), 'us',
              sum(p[k].get('elapsedUs', 0) for _, _, p in rows) or None)


def points(result, color):
    score = {'1-0': 1, '1/2-1/2': .5, '0-1': 0}[result]
    return score if color == 'red' else 1-score


def bootstrap_ratio(group, lag):
    # Resample colour-swapped pairs, keeping all correlated decisions together.
    raw = np.array([[[c[arm][f'{lag}_{key}'] for key in ('kept', 'changed')] for arm in ARMS] for c in group])

    def diff(x):
        rate = x[..., 0]/x.sum(axis=-1)
        return 100*(rate[..., 1]-rate[..., 0])
    rng = np.random.default_rng(20261213)
    sampled = raw[rng.integers(len(group), size=(10000, len(group)))].sum(axis=1)
    return [round(float(x), 3) for x in (diff(raw.sum(axis=0)), *np.quantile(diff(sampled), [.025, .975]))]


def conversion(folder, records):
    path = folder / 'conversion.json.gz'
    if not path.exists():
        return {}
    sequence = list(conversion_rows(records, read(folder / 'trace.json.gz')))
    roots = {row['id']: row for _, _, row, _ in sequence}
    assert len(roots) == len(sequence)
    requests = conversion_choices(roots, read(path)['scores'])
    scores = grades(folder, path.name, PAIRED, roots, requests)
    runs = repeated_choices(sequence, scores)
    print('unplayed runs', Counter(map(len, runs)))
    lengths = {row['id']: len(run) for run in runs for row in run}
    repeated = {}
    if (folder / 'repeated.json.gz').exists():
        selected, queries = repeated_requests(runs, scores)
        repeated = grades(folder, 'repeated.json.gz', DEEP, selected, queries)
    counts = defaultdict(Counter)
    decisions = {}
    for index, side, row, event in sequence:
        key = row['id']
        ref = scores[key]['free']
        move = ref.get('move')
        actual = row['code']
        preferred = played = diff = None
        if 'unusable' in ref:
            category = 'unusable'
            move = None
        elif actual == move:
            category = 'sameMove'
        else:
            preferred, played = scores[key][move], scores[key][actual]
            category = grade_type(preferred, played)
            diff = delta(scores[key], move, actual)
            preferred, played = value(preferred), value(played)
        revisit = repeated.get(key, {})
        deeper = revisit.get('free', {})
        best = None if 'unusable' in deeper else deeper.get('move')
        arm = side['player']
        label = f"{index // 2 + 1:02}-{side['red']}"
        decisions[key] = dict(game=label, leadAt=side['leadAt'], ply=row['ply'], turn=side['color'],
                              arm=arm, outcome=side['outcome'], event=event, actual=actual, reference=move,
                              freeScore=value(ref), referenceForced=preferred, actualForced=played,
                              deltaCp=diff, category=category, runLength=lengths.get(key),
                              deepBest=best, deepReference=value(revisit[move]) if revisit else None,
                              deepActual=value(revisit[actual]) if revisit else None, historyKey=key)
        for group in ('all', arm, event, (arm, event)):
            counts[group][category] += 1
            counts[group]['total'] += 1
            if diff is not None and diff <= -100:
                counts[group]['loss100'] += 1
    for group, counts_for_group in counts.items():
        print('conversion', group, counts_for_group)
    return decisions


def export(folder, data, trace, changes, deep, decisions):
    counts = {k: Counter() for k in ARMS}
    qualities = {k: Counter() for k in ARMS}
    leads = {k: Counter() for k in ARMS}
    wins = defaultdict(Counter)
    epochs = defaultdict(list)
    pair_counts = defaultdict(lambda: {k: Counter() for k in ARMS})
    reasons = Counter()
    games, views, switches, elapsed = [], [], [], []
    assert len(data['records']) == 2 * len(data['starts'])
    assert data['starts'] == starts() and data['search'] == SEARCH
    for index, record in enumerate(data['records']):
        number = index//2+1
        start = data['starts'][number-1]
        meta = record['learning']
        red = meta['players'][meta['red']]['name']
        assert red == ARMS[(index // 2 + index % 2) % 2]
        assert start['id'] == meta['pairId'] and meta['phase'] == start['phase']
        assert meta['prefixPlies'] == len(start['prefixMoves'])
        assert [''.join(map(str, m[1:])) for m in record['moves'][:meta['prefixPlies']]] == start['prefixMoves']
        assert {p['engine'] for p in meta['players'].values()} == {k+'.exe' for k in ARMS}
        steps = meta['timeline']
        assert steps[0]['board'] == start['board'] and steps[0]['turn'] == start['turn']
        info = game_summary(record, trace)
        sides = {s['color']: s['player'] for s in info}
        assert set(sides.values()) == set(ARMS)
        reasons[meta['reason']] += 1
        label = f"{number:02}-{meta['red']}"
        game = dict(game=label, id=start['id'], phase=meta['phase'], red=red, result=meta['result'], reason=meta['reason'],
                    prefixPlies=meta['prefixPlies'], played=len(steps))
        view = dict(game=label, phase=meta['phase'], red=red, result=meta['result'], reason=meta['reason'],
                    first=steps[0]['turn'], board=steps[0]['board'], ply=steps[0]['ply'], steps=[])
        for side in info:
            arm = side['player']
            stats = Counter(side['counts'])
            counts[arm].update(stats)
            pair_counts[number][arm].update(stats)
            score = points(meta['result'], side['color'])
            if arm == 'after':
                wins[meta['phase']][score] += 1
                wins[side['color']][score] += 1
                wins['all'][score] += 1
                epochs[number].append(score)
            if side['leadAt']:
                leads[arm][score] += 1
                leads[arm]['lost'] += side['lostAt'] is not None
            for kind in ('leadAt', 'lostAt'):
                game[f'{arm}_{kind}'] = side[kind]
            for key in ('plies', '2_kept', '2_changed', '2_deviation', '4_kept',
                        '4_changed', '6_kept', '6_changed', 'returned', 'revisited'):
                game[f'{arm}_{key}'] = stats[key]
        for i, r in enumerate(positions(record)):
            step = steps[i]
            if 'source' not in step:
                assert step['pv'][0] == step['code'] and 0 <= step['threads'] <= 2
                elapsed.append(step['ms'])
            else:
                assert step['source'] == 'forced' and 'pv' not in step
            arm = sides[r['turn']]
            event, planned = continuation(steps, i)
            query = trace[r['id']]['free']
            prior = actual = None
            if event == 'changed':
                pair = changes[r['id']]
                old, new = pair[planned], pair[r['code']]
                prior, actual = value(old), value(new)
                kind = grade_type(old, new)
                shift = delta(pair, planned, r['code'])
                qualities[arm][kind] += 1
                if shift is not None:
                    qualities[arm]['gain100'] += shift >= 100
                    qualities[arm]['loss100'] += shift <= -100
                switches.append(dict(game=label, ply=r['ply'], turn=r['turn'], arm=arm, formerPV=' '.join(steps[i-2]['pv']),
                                     actual=r['code'], planned=planned, plannedTeacher=prior, actualTeacher=actual,
                                     deltaCp=shift, category=kind, historyKey=r['id']))
            high = deep.get(r['id'], {})
            extra = None
            if high:
                extra = [value(high['free'], 1 if r['turn'] == 'red' else -1), value(high[planned]) if planned in high else None,
                         value(high[r['code']]) if r['code'] in high else None]
            follow = decisions.get(r['id'])
            audit = None
            if follow:
                audit = [follow[k] for k in ('leadAt', 'reference', 'referenceForced', 'actualForced')]
                if follow['runLength'] and follow['deepBest']:
                    audit.extend(follow[k] for k in ('runLength', 'deepBest', 'deepReference', 'deepActual'))
            view['steps'].append([r['code'], value(query, 1 if r['turn'] == 'red' else -1), event, planned, prior, actual,
                                  step.get('depth'), r['quietPlies'], int(r['repeat']), query.get('unusable'), extra, audit])
        games.append(game)
        views.append(view)
    assert all(len(p) == 2 for p in epochs.values())
    print('results', dict(wins), interval([100*mean(p) for p in epochs.values()]), reasons)
    print('plies', sum(g['played'] for g in games), 'search', len(elapsed), 'ms', median(elapsed), max(elapsed))
    print('free', Counter(t['free'].get('unusable', t['free'].get('unit')) for t in trace.values()))
    print('continuation', counts)
    print('paired differences', [(lag, bootstrap_ratio(list(pair_counts.values()), lag)) for lag in (2, 4, 6)])
    print('sustained lead', leads, 'changed choices', qualities)
    for name, rows in [('games', games), ('changes', switches), ('conversion', list(decisions.values()))]:
        if not rows:
            continue
        with (folder/(name+'.csv')).open('w', newline='', encoding='utf-8-sig') as f:
            writer = csv.DictWriter(f, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
    dump_view = json.dumps(views, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    template = (HERE/'viewer.template.html').read_text(encoding='utf-8-sig')
    (folder/'review.html').write_bytes(template.replace('__MATCHES__', dump_view).encode())


def main(folder):
    data = read(folder/'match.json.gz')
    fixed(folder, data)
    fixed(folder, data, 'persistent')
    rows, requests = match_requests(data['records'])
    trace = grades(folder, 'trace.json.gz', SCREEN, rows, {k: {'free'} for k in rows})
    forced = {key: ms-{'free'} for key, ms in requests.items() if len(ms) > 1}
    changes = grades(folder, 'changes.json.gz', PAIRED, rows, forced)
    deep = {}
    if (folder/'deep.json.gz').exists():
        roots, requests = deep_requests(data['records'])
        deep = grades(folder, 'deep.json.gz', DEEP, roots, requests)
    for key, group in deep.items():
        print('deep', key[:7], key.split(':')[-1], roots[key]['turn'], {k: value(g) for k, g in group.items()})
    decisions = conversion(folder, data['records'])
    export(folder, data, trace, changes, deep, decisions)


if __name__ == '__main__':
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else HERE)
