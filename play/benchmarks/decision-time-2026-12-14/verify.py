"""Audit every measured pair and summarize differences with one sampling unit per position."""
from collections import Counter, defaultdict
from itertools import product
from pathlib import Path
from random import Random
from statistics import mean
import sys

from experiment import ARMS, ROUNDS, TEACHER_SHA, TIME, bench, positions, read
from nnue_short_positions import classes


def interval(values):
    rng = Random(20261214)
    draws = sorted(sum(rng.choices(values, k=len(values))) / len(values) for _ in range(20000))
    return tuple(round(draws[i], 4) for i in (499, 19500))


def audit_iteration(result, adaptive):
    prior, spent, nodes = None, 0, 0
    for depth, row in enumerate(result['iterations'], 1):
        nodes += row['nodesDelta']
        assert row['depth'] == depth and row['nodes'] == nodes
        rv = row['rootVerification']
        assert rv['nodes'] <= row['nodesDelta'] and not rv['parallel']
        if rv.get('extended'):
            assert adaptive and depth >= 8 and rv['attempts'] == 1
            assert 100000 <= rv['timeLeftUs'] <= 2 * rv['mainIterationUs'] + 1
            assert rv['budgetUs'] <= rv['timeLeftUs'] - 1000
            assert prior and prior['bestMove'] == rv['previous'] != rv['challenger']
        if rv['attempts']:
            # Each completed charge truncates to whole microseconds in the report.
            cap = (400000 if rv.get('extended') else 150000) - 1000
            assert 0 < rv['budgetUs'] <= cap - spent
            spent += rv['elapsedUs']
        if rv['completed']:
            assert row['completed'] and row['publishedDepth'] == depth and not rv['timedOut']
            assert row['bestMove'] == rv['previous' if rv['previousScore'] >= rv['challengerScore'] else 'challenger']
            assert row['score'] == max(rv['previousScore'], rv['challengerScore'])
        if rv['status'] in ('skippedTime', 'skippedBudget', 'partial', 'aborted', 'timeout'):
            assert prior and row['publishedDepth'] < depth
            assert all(row[k] == prior[k] for k in ('bestMove', 'score', 'pv', 'publishedDepth'))
        prior = row
    assert nodes == result['nodes']
    assert prior['publishedDepth'] == result['completedDepth']
    assert all(prior[k] == result[k] for k in ('bestMove', 'score', 'pv'))


def audit(data, rows, dataset, mode):
    pairs = data['pairs']
    assert data['threads'] == 1 and data['timeMs'] == TIME and data['rounds'] == ROUNDS and data['depth'] == 32
    assert (data['dataset'], data['mode']) == (dataset, mode)
    assert Counter((r['id'], r['rep']) for r in pairs) == Counter(product(rows, range(ROUNDS)))
    order = defaultdict(set)
    for pair in pairs:
        order[pair['id']].add((pair['first'], pair['mask']))
        for arm in ARMS:
            r = pair[arm]
            if dataset == 'hold':
                assert r['bestMove'] in rows[pair['id']]['legalMoves']
            if mode == 'lite':
                audit_iteration(r, arm == 'adaptive')
    assert all({k for k,_ in s} == set(ARMS) and len({m for _,m in s}) == 1 for s in order.values())
    changed = [r for r in pairs if r['standard']['bestMove'] != r['adaptive']['bestMove']]
    print(dataset, mode, 'pairs, differences, distinct', len(pairs), len(changed), len({r['id'] for r in changed}))
    for arm in ARMS:
        results = [r[arm] for r in pairs]
        time = [r['elapsedUs']/1000 if mode == 'lite' else r['elapsedMs'] for r in results]
        by_id = defaultdict(set)
        for pair in pairs:
            by_id[pair['id']].add(pair[arm]['bestMove'])
        print(arm, 'ms, p95, max, depth, nodes, self changes', round(mean(time), 3),
              sorted(time)[int(len(time) * 0.95)], max(time), round(mean(r['completedDepth'] for r in results), 4),
              round(mean(r['nodes'] for r in results)), sum(len(v) > 1 for v in by_id.values()))
        if mode != 'lite':
            continue
        iterations = [i for r in results for i in r['iterations']]
        verifications = [i['rootVerification'] for i in iterations if i['rootVerification']['attempts']]
        extras = [v for v in verifications if v.get('extended')]
        blocked = sum(any(i['completed'] and i['depth'] > r['completedDepth'] for i in r['iterations']) for r in results)
        total = sum(r['nodes'] for r in results)
        partial = sum(i['nodesDelta'] for i in iterations if not i['completed'])
        failed = sum(v['nodes'] for v in verifications if not v['completed'])
        print('  main depth, held, verified, extended (complete), verification ms, unfinished main %, incomplete verification %',
              round(sum(i['completed'] for i in iterations)/len(results), 4), blocked, sum(v['completed'] for v in verifications),
              len(extras), sum(v['completed'] for v in extras), round(sum(v['elapsedUs'] for v in verifications)/len(results)/1000, 3),
              round(100*partial/total, 2), round(100*failed/total, 2))


def grades(data, table, rows):
    by_id = defaultdict(list)
    missing, events, changes = set(), Counter(), []
    for r in data['pairs']:
        key = r['id']
        a, b = (r[arm]['bestMove'] for arm in ARMS)
        if a == b:
            by_id[key].append(0)
            continue
        first, second = table[key][a], table[key][b]
        if any(v.get('unusable') or v['unit'] != 'cp' for v in (first, second)):
            missing.add(key)
            events[(first.get('unusable') or first.get('unit'), second.get('unusable') or second.get('unit'))] += 1
            continue
        assert first['move'] == a and second['move'] == b
        delta = second['value'] - first['value']
        by_id[key].append(delta)
        changes.append((delta, key, a, b))
    values = {k:mean(v) for k, v in sorted(by_id.items()) if k not in missing}
    assert len(values) + len(missing) == len(rows) and all(len(by_id[k]) == ROUNDS for k in values)
    print('  comparable changed search pairs, better, worse, equal, excluded pairs', len(changes),
          sum(x[0] > 0 for x in changes), sum(x[0] < 0 for x in changes), sum(x[0] == 0 for x in changes), dict(events))
    print('  positions, mean cp, paired bootstrap 95%, positions up/down by >=50 cp', len(values),
          round(mean(values.values()), 4), interval(list(values.values())), sum(v >= 50 for v in values.values()),
          sum(v <= -50 for v in values.values()))
    print('  phase means', {p:round(mean(v for k,v in values.items() if rows[k]['phase'] == p), 3)
                            for p in ('opening', 'middlegame', 'endgame')})
    print('  largest changes', [(round(v,1), k[:8]) for k,v in sorted(values.items(), key=lambda x:-abs(x[1]))[:5]])


def coverage(root, dataset, records, scores=None):
    report = read(root / f'{dataset}-coverage.json.gz')
    assert report['trace'] == bench.sha(root / f'{dataset}-lite.json.gz')
    differences, joint = defaultdict(list), Counter()
    for r, p in zip(records,report['pairs'],strict=True):
        assert (r['id'],r['rep']) == (p['id'],p['rep'])
        for arm in ARMS:
            t = p[arm]
            assert t and max(t['main'],t['verification']) <= t['distinct'] <= t['main'] + t['verification']
            assert t['distinct'] <= t['nonNull'] <= r[arm]['nodes']
        diff = p['adaptive']['distinct'] - p['standard']['distinct']
        differences[r['id']].append(diff)
        if scores:
            a,b = (r[arm]['bestMove'] for arm in ARMS)
            if a == b:
                continue
            first,second = (scores[r['id']][m] for m in (a,b))
            if all(not v.get('unusable') and v['unit'] == 'cp' for v in (first,second)):
                delta = second['value'] - first['value']
                joint['wider' if diff>0 else 'narrower' if diff<0 else 'same',
                      'better' if delta>0 else 'worse' if delta<0 else 'equal'] += 1
    for arm in ARMS:
        results = [r[arm] for r in report['pairs']]
        print(arm, 'mean distinct boards and visits', {k:round(mean(r[k] for r in results)) for k in results[0]},
              'verification only',round(mean(r['distinct']-r['main'] for r in results)))
    delta = [mean(differences[k]) for k in sorted(differences)]
    print('mean distinct difference / 95% CI', round(mean(delta),2), interval(delta))
    if joint:
        print('  coverage and grade on changed, comparable searches', dict(joint))


def follow_up(root, records, table):
    # Exploratory only. Condition on the pair actually comparing the two played moves.
    groups = defaultdict(list)
    for pair in records:
        old, new = (pair[arm]['bestMove'] for arm in ARMS)
        if old == new:
            continue
        first, second = (table[pair['id']][m] for m in (old,new))
        if any(v.get('unusable') or v['unit']!='cp' for v in (first,second)):
            continue
        for row in reversed(pair['adaptive']['iterations']):
            rv = row['rootVerification']
            if rv.get('extended') and rv['completed'] and (rv['previous'],rv['challenger']) == (old,new):
                gap = rv['challengerScore']-rv['previousScore']
                groups['<25' if gap<25 else '>=25'].append(second['value']-first['value'])
                break
    for band,vals in groups.items():
        print('exploratory verified gap',band,'n, better, worse, equal, range',len(vals),
              sum(v>0 for v in vals),sum(v<0 for v in vals),vals.count(0),min(vals),max(vals))
    if (root / 'horizon.json.gz').exists():
        analysis = read(root / 'horizon.json.gz')
        assert len(analysis['cases']) == 10
        for key in sorted({t['id'] for t in analysis['cases']}):
            print('depth 8..12',key[:8],[(r['depth'],r['best']) for r in analysis['cases'] if r['id']==key])
        print('third candidate',analysis['thirdMove'][:8],analysis['teacher']['8388608']['value'])


def paired_probability(values):
    # Swapping the engines at a start flips both results together.
    margins = [round(4*v-2) for v in values if v != 0.5]
    scores = Counter({0:1})
    for diff in margins:
        result = Counter()
        for value, n in scores.items():
            result[value+diff] += n
            result[value-diff] += n
        scores = result
    return sum(n for v,n in scores.items() if abs(v)>=abs(sum(margins))) / (2**len(margins))


def matches(archive, starts):
    assert archive['search'] == dict(depth=32, timeMs=1000, threads=1, persistent=True, recordPv=True)
    assert {k:v['search'] for k,v in archive['players'].items()} == {
        'a':dict(adaptiveVerification=False), 'b':dict(adaptiveVerification=True)}
    games, points, costs = archive['games'], defaultdict(dict), defaultdict(list)
    outcomes = Counter()
    for g in games:
        red, key = g['red'], g['openingId']
        assert red in ('a','b') and red not in points[key] and starts[key]['sourceId'] == g['group']
        score = {'1-0':1, '0-1':0, '1/2-1/2':0.5, '*':None}[g['result']]
        if score is not None and red == 'a':
            score = 1-score
        points[key][red] = score
        outcomes[{1:'W',0:'L',0.5:'D',None:'unfinished'}[score]] += 1
        for i, (_, ms, nodes, depth) in enumerate(zip(g['moves'],g['ms'],g['nodes'],g['depths'],strict=True)):
            if ms is None:
                assert nodes is None and depth is None
                continue
            active_red = (starts[key]['turn']=='red') == (i%2==0)
            costs['adaptive' if (red=='b')==active_red else 'standard'].append(ms)
    assert set(points) == set(starts) and all(set(v)=={'a','b'} for v in points.values())
    values = [mean(pair.values()) for pair in points.values() if None not in pair.values()]
    print('games',len(games),dict(outcomes),'endings',dict(Counter(g['reason'] for g in games)))
    print('pairs, counts, score, 95% CI, two-sided p',len(values), sorted(Counter(values).items()),
          round(mean(values),5),interval(values),round(paired_probability(values),5))
    print('plies',sum(len(g['moves']) for g in games),'timed moves and mean ms',
          {k:(len(v),round(mean(v),2)) for k,v in costs.items()})
    for phase in ('opening','middlegame','endgame'):
        units = [mean(v.values()) for k,v in points.items() if starts[k]['phase']==phase and None not in v.values()]
        print(phase,len(units),round(mean(units),4) if units else None)


def verify(root):
    hold = positions('hold')
    starts = positions('newgames')
    assert len(hold) == 432 and len(starts) == 108
    assert len({r['sourceId'] for r in hold+starts}) == len(hold)+len(starts)
    seen = set()
    for pool in (hold, starts):
        cells = Counter((r['group'],r['phase'],r['turn']) for r in pool)
        assert len(cells) == 18 and set(cells.values()) == {len(pool)//18}
        for r in pool:
            ids = classes(r['board'], r['turn'], r['legalMoves'])
            assert seen.isdisjoint(ids)
            seen.update(ids)
    binary = set()
    for name, mode in (('hold','off'), ('hold','lite'), ('checks','lite')):
        rows = {r['id']:r for r in positions(name)}
        data = read(root / f'{name}-{mode}.json.gz')
        binary.add(data['engine'])
        audit(data, rows, name, mode)
        if name == 'hold':
            scores = read(root / 'grades.json.gz')
            assert scores['engine'] == TEACHER_SHA
            for limit in ('2097152','8388608'):
                print(' ', limit, 'nodes per candidate')
                grades(data, scores['scores'][limit], rows)
        if mode == 'lite':
            coverage(root, name, data['pairs'], scores['scores']['8388608'] if name=='hold' else None)
            if name == 'hold':
                follow_up(root, data['pairs'], scores['scores']['8388608'])
    pairs = read(root / 'games.json.gz')
    binary.add(pairs['engine'])
    matches(pairs, {r['id']:r for r in starts})
    if (root / 'parity.json.gz').is_file():
        signatures = read(root / 'parity.json.gz')
        binary.add(signatures['candidate'])
        assert Counter((k,n,d) for k,n,d,*_ in signatures['rows']) == Counter(
            [(r['id'],0,8) for r in positions('checks')] + [(r['id'],65536,32) for r in positions('checks')+hold])
        print('matched fixed budgets',len(signatures['rows']))
    else:
        assert root.resolve() != Path(__file__).resolve().parent, 'missing archived regression data'
        print('historical baseline unavailable, skipping optional parity comparison')
    assert len(binary) == 1


if __name__ == '__main__':
    verify(Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).resolve().parent)
