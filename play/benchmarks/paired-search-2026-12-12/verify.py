"""Recompute paired search, teacher and game statistics. Requires Python 3.10+."""
import argparse
from collections import Counter
import gzip
import hashlib
import json
from itertools import combinations
from pathlib import Path
from random import Random
from statistics import mean, median, pstdev
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / 'scripts/learning'))
from nnue_teacher_v2 import play
from nnue_decisions import history_risk, move_uci, teacher_line
from nnue_decision_pairs import new_teacher, position_command, search_lines


def load(name):
    return json.loads(gzip.decompress((HERE / (name + '.json.gz')).read_bytes()))


def interval(values):
    values = list(values)
    n = len(values)
    rng = Random(20261212)
    samples = sorted(sum(rng.choices(values, k=n)) / n for _ in range(10000))
    return round(samples[250], 4), round(samples[9749], 4)


def disagreement(values):
    n = len(values)
    return 100 * (1 - sum(k * (k - 1) for k in Counter(values).values()) / (n * (n - 1)))


def grade(engine, teacher, root, move):
    forced = move_uci(move)
    nodes = teacher['nodes']
    with new_teacher(engine, 1, teacher['network']) as proc:
        lines = search_lines(proc, position_command(root) + f'\ngo nodes {nodes} searchmoves {forced}',
                             teacher['network'])
    return teacher_line(lines, nodes, forced)


def check_teacher(teacher, positions, engine):
    if engine:
        assert hashlib.sha256(engine.read_bytes()).hexdigest() == teacher['teacher']
    counts = Counter()
    for key, choices in teacher['scores'].items():
        row = positions[key]
        for move, record in choices.items():
            if engine:
                result = grade(engine, teacher, row, move)
                assert result == {k: v for k, v in record.items() if k != 'unusable'}, (key, move, result, record)
            if 'pv' in record:
                assert record['pv'][0] == move == record['move']
                assert 0 < record['nodes'] < teacher['nodes']
                assert history_risk(row, record['pv']) == record.get('unusable')
            counts[record.get('unusable') or record['unit']] += 1
    print('Fairy-Stockfish', teacher['nodes'], dict(counts))


def compare(label, config, teacher, before, after, ci=True):
    changed = excluded = 0
    gaps, averages = [], []
    spreads = {before: [], after: []}
    for group in zip(*config['rounds'], strict=True):
        if ci:
            for engine in spreads:
                moves = [r[engine]['bestMove'] for r in group]
                if len(set(moves)) == 1:
                    spreads[engine].append(0)
                else:
                    scores = teacher['scores'][group[0]['id']]
                    if not all('unusable' not in scores[m] and scores[m]['unit'] == 'cp' for m in moves):
                        continue
                    spreads[engine].append(mean(abs(scores[u]['value'] - scores[v]['value'])
                                                for u, v in combinations(moves, 2)))
        per_root = []
        for row in group:
            a, b = row[before]['bestMove'], row[after]['bestMove']
            if a == b:
                per_root.append(0)
                continue
            changed += 1
            scores = teacher['scores'][row['id']]
            if all('unusable' not in scores[m] and scores[m]['unit'] == 'cp' for m in (a, b)):
                per_root.append(scores[b]['value'] - scores[a]['value'])
            else:
                excluded += 1
        if per_root:
            averages.append(mean(per_root))
            gaps.extend(per_root)
    if not averages:
        print(label, 'no comparable scores')
        return
    if ci and all(len(x) == len(averages) for x in spreads.values()):
        print('  mean absolute cp difference between runs', *(round(mean(v), 3) for v in spreads.values()))
    print(label, after, teacher['nodes'], 'changed, excluded', changed, excluded,
          'better/equal/worse', sum(g > 0 for g in gaps), gaps.count(0), sum(g < 0 for g in gaps),
          'cp', round(mean(averages), 4), interval(averages) if ci else '')


def stability(label, config):
    runs = config['rounds']
    by_engine = []
    for engine in config['engines']:
        groups = [[r[engine] for r in roots] for roots in zip(*runs, strict=True)]
        risks = [disagreement([r['bestMove'] for r in group]) for group in groups]
        by_engine.append(risks)
        ms = median(sum(r[engine]['elapsedMs'] for r in run) for run in runs)
        nodes = median(sum(r[engine]['nodes'] for r in run) for run in runs)
        print(label, engine, 'unstable', sum(r > 0 for r in risks), 'disagreement %', round(mean(risks), 3),
              'mean score SD', round(mean(pstdev(r['score'] for r in group) for group in groups), 3),
              'mean depth', round(mean(r['completedDepth'] for group in groups for r in group), 3),
              'median ms, nodes', ms, nodes)
    if len(by_engine) == 2:
        print('  paired difference in percentage points, 95% CI', interval(y - x for x, y in zip(*by_engine)))


def check_runs(data, pilots, engine=None):
    suites = data['suites']
    assert [len(suites[k]) for k in ['B0', 'archive', 'selection', 'reserved']] == [48, 36, 240, 120]
    regular = suites['B0'] + suites['archive']
    roots = {r['id']: r for r in regular + suites['selection'] + suites['reserved']}
    assert len(roots) == 444
    for r in roots.values():
        h = r.setdefault('reversible', dict(origin=r['board'], first=r['turn'], moves=[]))
        r['quietPlies'] = len(h['moves'])
    reserved = {r['sourceId'] for r in suites['reserved']}
    assert len(reserved) == 120 and not reserved & {r['id'].split('-p')[0] for r in regular + suites['selection']}
    assert set(Counter((r['category'], r['turn']) for r in suites['reserved']).values()) == {20}
    for key, traces in data['traces'].items():
        assert key in roots
        for probe in traces.values():
            assert probe['iterations'][-1]['completed'] and probe['iterations'][-1]['depth'] == probe['depth']
            assert [r['rank'] for r in probe['roots']] == list(range(1, len(probe['roots']) + 1))
            assert all(r['completed'] for r in probe['roots'])
    for t in data['teachers']:
        assert all('unusable' not in c and c['unit'] == 'cp' for r in t['scores'].values() for c in r.values())
        check_teacher(t, roots, engine)
    spot = data['spot']
    assert spot['nodes'] == 8388608 and spot['teacher'] == data['teachers'][0]['teacher']
    check_teacher(spot, roots, engine)
    for label, config in data['measurements'].items():
        runs = config['rounds']
        ids = [r['id'] for r in runs[0]]
        assert set(ids) <= roots.keys() and len(ids) == len(set(ids))
        assert all([r['id'] for r in run] == ids for run in runs)
        if label.startswith('singleD'):
            assert len(ids) == 204 and config['threads'] == 1 and len(runs) == 2
            for group in zip(*runs, strict=True):
                assert len({tuple(r[e][k] for k in ('bestMove', 'score', 'completedDepth', 'nodes', 'proven'))
                            for r in group for e in config['engines']}) == 1
            print(label, 'identical signatures', len(ids))
        elif label.startswith(('confirm', 'repeat')):
            expected = suites['reserved'] if label.startswith('confirm') else regular
            assert ids == [r['id'] for r in expected] and len(runs) == 6
            assert config['engines'] == data['order'] and config['threads'] == 2
            assert config['ms'] == (1000 if label.endswith('1s') else 0)
            if not config['ms']:
                for run in runs:
                    for row in run:
                        a, b = (row[e] for e in data['order'])
                        assert a['completedDepth'] == b['completedDepth'] and a['proven'] == b['proven']
                        if a['proven']:
                            assert a['score'] == b['score']
            stability(label, config)
            for t in data['teachers']:
                compare(label, config, t, *data['order'])
        elif pilots:
            if len(runs) > 1:
                stability(label, config)
            for engine in config['engines'][1:]:
                compare(label, config, data['teachers'][0], config['engines'][0], engine, ci=False)


def first_difference(pair):
    """Return a common parent position and both choices in engine order."""
    opening = pair['opening']
    records = {item['learning']['red']: item['moves'] for item in pair['records']}
    board, turn = opening['board'], opening['turn']
    history = dict(origin=board, first=turn, moves=[])
    for ply, (a, b) in enumerate(zip(records['a'], records['b'], strict=True)):
        assert a[0] == b[0] == turn
        if a != b:
            assert ply >= len(opening['moves'])
            row = dict(board=board, turn=turn, reversible=history, quietPlies=len(history['moves']))
            old, new = (a, b) if turn == 'red' else (b, a)
            return row, ''.join(map(str, old[1:])), ''.join(map(str, new[1:])), ply - len(opening['moves'])
        board, turn, capture = play(board, turn, *a[1:])
        if capture:
            history = dict(origin=board, first=turn, moves=[])
        else:
            history['moves'].append(''.join(map(str, a[1:])))
    return None


def game_choices(games, engine):
    teacher = games['teacher']
    roots, gaps, same, before = {}, [], 0, []
    outliers = {}
    high = games['spot']
    assert high['teacher'] == teacher['teacher'] and high['nodes'] == 8388608
    for pair in games['pairs']:
        key = pair['opening']['id']
        decision = first_difference(pair)
        if decision is None:
            same += 1
            continue
        row, old, new, ply = decision
        roots[key] = row
        before.append(ply)
        scores = teacher['scores'][key]
        assert set(scores) == {old, new}
        if all('unusable' not in scores[m] and scores[m]['unit'] == 'cp' for m in (old, new)):
            delta = scores[new]['value'] - scores[old]['value']
            gaps.append(delta)
            if abs(delta) >= 100:
                outliers[key] = row
                check = high['scores'][key]
                assert set(check) == {old, new}
                if all('unusable' not in check[m] and check[m]['unit'] == 'cp' for m in (old, new)):
                    print('  spot', key[:7], old, new, delta, '->', check[new]['value'] - check[old]['value'])
    assert set(roots) == set(teacher['scores'])
    check_teacher(teacher, roots, engine)
    assert set(outliers) == set(high['scores'])
    check_teacher(high, outliers, engine)
    print('First difference, median shared plies, identical games, ungraded', median(before), same,
          len(before) - len(gaps), 'better/equal/worse', sum(d > 0 for d in gaps), gaps.count(0),
          sum(d < 0 for d in gaps), 'median cp', median(gaps), 'mean cp', round(mean(gaps), 4), interval(gaps))


def check_games(data, games, *, time_ms=1000):
    assert games['teacher']['teacher'] == data['teachers'][-1]['teacher']
    assert games['teacher']['network'] == data['teachers'][-1]['network']
    assert games['teacher']['nodes'] == 2097152
    assert games['hashes'] == {k: data['hashes'][k] for k in data['order']}
    limits = games['search']
    assert limits['threads'] == 2 and limits['timeMs'] == time_ms and limits['depth'] == 32
    assert all(limits[k] for k in ('rootVerification', 'rootHeuristics', 'forwardPruning', 'singularExtension'))
    seen, positions = set(), set()
    summary, phases, reasons = [], Counter(), Counter()
    steps = forced = graphs = 0
    engines = {'a': [], 'b': []}
    for pair in games['pairs']:
        opening = pair['opening']
        assert opening['group'] not in seen and len(pair['records']) == 2
        seen.add(opening['group'])
        board, turn = opening['board'], opening['turn']
        prefix = []
        for move in opening['moves']:
            prefix.append([turn, *map(int, move)])
            board, turn, _ = play(board, turn, *map(int, move))
        assert (board, turn) not in positions
        positions.add((board, turn))
        phases[opening['phase'], turn] += 1
        results = {}
        for record in pair['records']:
            info = record['learning']
            assert info['pairId'] == opening['id'] and info['group'] == opening['group']
            assert info['prefixPlies'] == len(prefix) and prefix == record['moves'][:len(prefix)]
            assert (record['setup'], record['initialTurn']) == (opening['board'], opening['turn'])
            current, side = board, turn
            red = info['red']
            for ply, (step, move) in enumerate(zip(info['timeline'], record['moves'][len(prefix):], strict=True),
                                               len(prefix) + 1):
                assert (step['board'], step['turn'], step['ply']) == (current, side, ply)
                assert move == [side, *map(int, step['code'])]
                current, side, _ = play(current, side, *move[1:])
                steps += 1
                if step.get('source') == 'forced':
                    forced += 1
                else:
                    assert 'source' not in step and 0 <= step['threads'] <= 2
                    graphs += step['threads'] == 0
                    if step['threads']:
                        owner = red if step['turn'] == 'red' else ('b' if red == 'a' else 'a')
                        engines[owner].append(step)
            assert record['turn'] == side
            points = {'1-0': 1, '1/2-1/2': .5, '0-1': 0}[info['result']]
            results[red] = points if red == 'b' else 1 - points
            reasons[info['reason']] += 1
        assert set(results) == {'a', 'b'}
        summary.append((opening['phase'], results))
    assert len(seen) == 60 and len(phases) == 6 and set(phases.values()) == {10}
    print('Games, plies, forced, graph', len(summary) * 2, steps, forced, graphs, dict(reasons))
    for seat, measured in engines.items():
        print(seat, 'searched moves, mean ms, max ms, mean depth', len(measured),
              round(mean(step['ms'] for step in measured), 2), max(step['ms'] for step in measured),
              round(mean(step['depth'] for step in measured), 2))
    for phase in ('opening', 'middlegame', 'endgame', 'all'):
        pairs = [scores for stage, scores in summary if stage == phase or phase == 'all']
        scores = [mean(pair.values()) for pair in pairs]
        totals = Counter(value for pair in pairs for value in pair.values())
        print(phase, 'W/D/L', [totals[k] for k in (1, .5, 0)], 'score', round(mean(scores), 5), interval(scores))
    for seat in ('a', 'b'):
        totals = Counter(pair[seat] for _, pair in summary)
        print('new as', 'black' if seat == 'a' else 'red', [totals[k] for k in (1, .5, 0)])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pilots', action='store_true', help='include exploratory variants')
    parser.add_argument('--teacher', type=Path, help='also rerun every archived Fairy-Stockfish query')
    args = parser.parse_args()
    if not __debug__:
        parser.error('verification requires Python assertions')
    data = load('measurements')
    check_runs(data, args.pilots, args.teacher)
    games = load('games')
    check_games(data, games)
    game_choices(games, args.teacher)
