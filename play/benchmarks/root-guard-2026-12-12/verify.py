"""Recompute the paired results and check publication invariants. Python 3.10+."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
from itertools import pairwise
import json
import os
import subprocess
from pathlib import Path
import random
from statistics import mean
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / 'scripts/learning'))
import b0_benchmark as bench
from nnue_decision_pairs import new_teacher, position_command, search_lines
from nnue_decisions import history_risk, move_uci, teacher_line
from nnue_teacher_v2 import canonical, play

ENGINES = ('before', 'after')
INCOMPLETE = {'skippedBudget', 'skippedTime', 'aborted', 'timeout', 'partial'}


def check_trace(result, enforce):
    rows = result['trace']
    assert result['completedDepth'] == rows[-1]['publishedDepth']
    assert all(result[k] == rows[-1][k] for k in ('bestMove', 'score', 'pv'))
    for prior, row in pairwise(rows):
        check = row['rootVerification']
        if enforce and (check['status'] in INCOMPLETE or check.get('deferred')):
            assert check['previous'] == prior['bestMove'] != check['challenger']
            assert all(row[k] == prior[k] for k in ('publishedDepth', 'bestMove', 'score', 'pv'))
            if check['status'] in ('skippedTime', 'skippedBudget'):
                assert check['attempts'] == check['nodes'] == 0 and 'previousDepth' not in check
    return max((r['depth'] for r in rows if r['completed']), default=0) - result['completedDepth']


def check_source(data, teacher, jobs):
    roots = {r['id']: r for r in data['suite']}
    assert len(roots) == len({r['sourceId'] for r in roots.values()}) == 180
    cells = Counter((r['phase'], r['turn'], r['group']) for r in roots.values())
    assert len(cells) == 18 and set(cells.values()) == {10}
    supplement = data['supplement']['positions']
    new_sources = {r['sourceId'] for r in supplement}
    assert len(new_sources) == len(supplement) == 108
    assert not new_sources.intersection(r['sourceId'] for r in roots.values())
    assert Counter((r['phase'], r['turn'], r['group']) for r in supplement) == {key: 6 for key in cells}
    roots.update({r['id']: r for r in supplement})
    pilot = data['pilot']['positions']
    assert len({r['sourceId'] for r in pilot + supplement + data['suite']}) == 468
    roots.update({r['id']: r for r in pilot})
    used = set()
    for r in roots.values():
        board, side = r['board'], r['turn']
        family = {canonical(board, side)}
        family.update(canonical(*play(board, side, *map(int, m))[:2]) for m in r['legalMoves'])
        assert used.isdisjoint(family)
        used.update(family)
    for case in data['cases'].values():
        r = case['position']
        assert r['id'] not in roots
        roots[r['id']] = r
    for r in roots.values():
        h = r['reversible']
        board, side = h['origin'], h['first']
        for mv in h['moves']:
            board, side, taken = play(board, side, *map(int, mv))
            assert not taken
        assert (board, side) == (r['board'], r['turn']) and len(h['moves']) == r['quietPlies']
    if teacher:
        assert hashlib.sha256(teacher.read_bytes()).hexdigest() == data['teacher']

    def check_one(task):
        nodes, key, move, record = task
        root = roots[key]
        if teacher:
            forced = move_uci(move)
            cmd = position_command(root) + f'\ngo nodes {nodes} searchmoves {forced}'
            with new_teacher(teacher, 1, data['network']) as proc:
                actual = teacher_line(search_lines(proc, cmd, data['network']), nodes, forced)
            if 'unusable' not in actual and (risk := history_risk(root, actual['pv'])):
                actual['unusable'] = risk
            assert actual == record, (key, move, nodes, actual, record)
        if 'unusable' not in record:
            assert record['pv'][0] == move == record['move'] and 0 < record['nodes'] < nodes
            assert not history_risk(root, record['pv'])
        return record.get('unusable', record.get('unit'))

    with ThreadPoolExecutor(jobs) as pool:
        for n, scores in data['scores'].items():
            tasks = [(int(n), k, m, v) for k, moves in scores.items() for m, v in moves.items()]
            print(n, Counter(pool.map(check_one, tasks)))


def interval(values):
    rng = random.Random(20261212)
    n = len(values)
    samples = sorted(sum(rng.choices(values, k=n)) / n for _ in range(10000))
    return tuple(round(samples[p], 4) for p in (250, 9749))


def delta(scores, key, old, new):
    if old == new:
        return 0
    a, b = scores[key][old], scores[key][new]
    if all('unusable' not in x and x['unit'] == 'cp' for x in (a, b)):
        return b['value'] - a['value']


def compare(data, name, config, engines=ENGINES, positions=None, *, pilot=False):
    if positions is None:
        positions = data['suite']
    old, new = engines
    rounds = config['rounds']
    paired = [r for rnd in rounds for r in rnd]
    print(name, len(paired), 'changed', sum(r[old]['bestMove'] != r[new]['bestMove'] for r in paired))
    for e in engines:
        results = [r[e] for r in paired]
        unstable = sum(len({r[e]['bestMove'] for r in g}) > 1 for g in zip(*rounds, strict=True))
        print(' ', e, 'unstable', unstable, 'depth, nodes, ms',
              *(round(mean(v[k] for v in results), 4) for k in ('completedDepth', 'nodes', 'elapsedMs')))
        if config['mode'] == 'lite':
            gaps = [check_trace(v, e != 'before') for v in results]
            if e in ('after', 'budget') and not pilot:
                no_wait = 0
                for v in results:
                    for it in v['trace']:
                        check = it['rootVerification']
                        if not check.get('completed'):
                            continue
                        gap = check['challengerScore'] - check['previousScore']
                        low = 2 * check['elapsedUs'] >= check['budgetUs']
                        strong = min(check['mainLead'], gap) >= 13
                        if (low and (e == 'budget' or strong) and check['mainLead'] < 25 and 0 < gap < 25):
                            assert not check['deferred'] and it['bestMove'] == check['challenger']
                            no_wait += 1
                print('   verified close wins with low remaining budget', no_wait)
            events = Counter((q['rootVerification']['status'], p['bestMove'] != q['bestMove'])
                             for v in results for p, q in pairwise(v['trace'])
                             if q['rootVerification']['status'] in INCOMPLETE)
            print('   main depth', round(mean(gaps) + mean(r['completedDepth'] for r in results), 4))
            print('   lag', Counter(gaps), 'guards', sum(v['guards'] for v in results), events)
    for n, scores in data['scores'].items():
        if (pilot or 'strict' in engines or 'budget' in engines) and config['ms'] and n != '2097152':
            continue
        values = []
        for position, group in zip(positions, zip(*rounds, strict=True), strict=True):
            gaps = []
            for r in group:
                assert position['id'] == r['id']
                for e in engines:
                    assert r[e]['bestMove'] in position['legalMoves']
                    assert config['ms'] or r[e]['proven'] or r[e]['completedDepth'] == config['depth']
                gaps.append(delta(scores, r['id'], *(r[e]['bestMove'] for e in engines)))
            if None not in gaps:
                values.append(mean(gaps))
            else:
                print('   omitted', position['id'][:7], [(r[old]['bestMove'], r[new]['bestMove']) for r in group])
        print(' ', n, 'positions', len(values), 'better/equal/worse',
              sum(x > 0 for x in values), values.count(0), sum(x < 0 for x in values),
              'mean', round(mean(values), 4), '95%', interval(values))


def repeated_challenges(data, configs, name):
    # Compare the held move with the repeated candidate in the *same* run.
    # This subgroup is diagnostic only, separate from paired engine outcomes.
    choices = set()
    settled = set()
    for config in configs.values():
        if config['mode'] != 'lite':
            continue
        for row in config['rounds'][0]:
            trace = row['after']['trace']
            for a, b in pairwise(trace):
                first, second = a['rootVerification'], b['rootVerification']
                skipped = {'skippedTime', 'skippedBudget'}
                if (name == 'final' and second['completed'] and
                    2 * second['elapsedUs'] >= second['budgetUs'] and
                    13 <= second['mainLead'] < 25 and 13 <= second['challengerScore'] - second['previousScore'] < 25):
                    settled.add((row['id'], second['previous'], second['challenger']))
                if second['status'] in skipped and (first['status'] in skipped or first.get('deferred')):
                    if first['challenger'] == second['challenger']:
                        choices.add((row['id'], second['challenger'], second['previous']))
    for n, scores in data['scores'].items():
        if settled:
            print('close verified wins', n, [(k[:7], delta(scores, k, a, b)) for k, a, b in sorted(settled)])
        values = [delta(scores, *pair) for pair in sorted(choices)]
        cp = [v for v in values if v is not None]
        print(name, 'repeated candidates', n, len(values), 'better/equal/worse',
              sum(x > 0 for x in cp), cp.count(0), sum(x < 0 for x in cp),
              'unscored', values.count(None), 'mean', round(mean(cp), 4) if cp else None)


def replay(data, args):
    if args.case == 'fixed':
        reference = data['configs']['final1_6_0_1_off']['rounds'][0]
        for pos, expected in zip(data['suite'], reference, strict=True):
            result = bench.search(args.engine, pos, depth=6, threads=1)
            assert pos['id'] == expected['id']
            assert bench.signature(result) == bench.signature(expected['after']), pos['id']
        print('Matched final single-thread depth 6 on', len(reference), 'positions')
        return
    case = data['cases'][args.case]
    if args.pin:
        bench.affinity(case['mask'])
    env = {**os.environ, 'CHESS_CPP_STABLE_ROOT': '1', 'CHESS_CPP_SKIP_ROOT_GRAPH': '0'}
    command = [str(args.engine), *case['args']]
    if args.lite:
        command.extend(['--diagnostics', 'lite'])
    for _ in range(args.repeat):
        raw = subprocess.check_output(command, env=env, text=True, timeout=60)
        if not args.lite:
            print(raw.strip())
            continue
        report = json.loads(raw)
        for row in report['iterations']:
            check = row['rootVerification']
            if row['completed']:
                print(row['depth'], check['status'], check.get('challenger', '-'),
                      row['bestMove'], row['score'], row['publishedDepth'])
        print('Final', report['result']['bestMove'])


def main(args):
    if not __debug__:
        raise RuntimeError('Run with Python assertions enabled.')
    data = json.loads(gzip.decompress((HERE / 'measurements.json.gz').read_bytes()))
    if args.engine:
        return replay(data, args)
    check_source(data, args.teacher, args.jobs)
    for name, config in data['configs'].items():
        compare(data, name, config)
    for name, config in data['pilot']['configs'].items():
        if config['ms']:
            compare(data, 'strict pilot ' + name, config, positions=data['pilot']['positions'], pilot=True)
    repeated_challenges(data, data['configs'], 'final')
    repeated_challenges(data, data['pilot']['configs'], 'pilot')
    for stage in ('cases', 'noWait'):
        for key, group in data['pilot'][stage].items():
            print('pilot', stage, key, *(Counter(r[e]['bestMove'] for r in group) for e in data['engines']))
    supplement = data['supplement']
    for c in supplement['configs']:
        for pair in [('before', 'strict'), ('before', 'budget'), ('strict', 'budget')]:
            compare(data, f"additional {c['ms']} {c['mode']} {pair}", c, pair, supplement['positions'])
    for key, case in data['cases'].items():
        print(key, {n: {m: (r.get('unit'), r.get('value')) for m, r in sc.get(case['position']['id'], {}).items()}
                    for n, sc in data['scores'].items()})
        if 'replays' in case:
            for mode in ('off', 'lite'):
                group = [r for r in case['replays'] if r['mode'] == mode]
                assert len(group) == 6
                if mode == 'lite':
                    for r in group:
                        check_trace(r['after'], True)
                print(' ', mode, *(Counter(r[e]['bestMove'] for r in group) for e in ENGINES))
        if 'isolation' in case:
            assert len(case['isolation']) == 12
            print('  isolated', *(Counter(r[e]['bestMove'] for r in case['isolation']) for e in data['engines']))
            scores = data['scores']['8388608'][case['position']['id']]
            if all(scores[r[e]['bestMove']]['unit'] == 'cp' for r in case['isolation'] for e in data['engines']):
                print('  mean cp', *(round(mean(scores[r[e]['bestMove']]['value'] for r in case['isolation']), 2)
                                     for e in data['engines']))
        for e in ENGINES:
            sample = [r for r in data['symmetry'] if r['k'] == key and r['e'] == e]
            if sample:
                assert len({(r['d'], r['t'], r['s']) for r in sample}) == len(sample) == 32
                print('  symmetry', e, sum(r['count'] for r in sample), Counter(r['move'] for r in sample))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', type=Path, help='Re-run each score with the archived Fairy-Stockfish build')
    parser.add_argument('--jobs', type=int, default=1)
    parser.add_argument('--engine', type=Path, help='Run a local engine instead of computing the archived results')
    parser.add_argument('--case', default='6201e3c', choices=['fixed', '6201e3c', '3ecb6d7', '0e64ed8',
                                                              '7769f75', 'fa12c59', '237df43', '6bb9035'])
    parser.add_argument('--pin', action='store_true', help='Reuse the recorded hardware affinity for a match case')
    parser.add_argument('--lite', action='store_true', help='Show per-depth decisions during a timed replay')
    parser.add_argument('--repeat', type=int, default=1, help='Number of timed replays')
    main(parser.parse_args())
