"""Check the archived tactical searches and the paired three-second match (Python 3.10+)."""
import argparse
from collections import Counter
import gzip
import importlib.util
import json
from pathlib import Path
from statistics import mean, median

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('paired_search', HERE.parent / 'paired-search-2026-12-12/verify.py')
paired = importlib.util.module_from_spec(spec)
spec.loader.exec_module(paired)
from b0_benchmark import signature
from nnue_teacher_v2 import canonical, play

BASE, FINAL = ENGINES = ('final3', 'final4')
PHASES = ('opening', 'middlegame', 'endgame')


def load(name):
    return json.loads(gzip.decompress((HERE / (name + '.json.gz')).read_bytes()))


def check_positions(data):
    suites = data['suites']
    used, sources, roots = set(), set(), {}
    for name, size in [('cases', 6), ('pilot', 120), ('games', 60), ('reserved', 120)]:
        rows = suites[name]
        assert len(rows) == size
        if name != 'cases':
            assert Counter((r['phase'], r['turn']) for r in rows) == {
                (phase, side): size // 6 for phase in PHASES for side in ('red', 'black')}
            assert sorted(Counter(r['group'] for r in rows).values()) == [size // 3] * 3
        for row in rows:
            key = row['id']
            assert row['sourceId'] not in sources and key not in roots
            sources.add(row['sourceId'])
            roots[key] = row
            board, turn = row['board'], row['turn']
            prior = row['reversible']
            pos, side = prior['origin'], prior['first']
            for move in prior['moves']:
                pos, side, capture = play(pos, side, *map(int, move))
                assert not capture
            assert (pos, side) == (board, turn) and len(prior['moves']) == row['quietPlies']
            assert canonical(board, turn) not in used
            space = {canonical(board, turn)}
            if name != 'cases':
                space.update(canonical(*play(board, turn, *map(int, m))[:2]) for m in row['legalMoves'])
                assert used.isdisjoint(space)
            used.update(space)
    return roots


def gap(scores, a, b):
    if a == b:
        return 0
    if all('unusable' not in scores[m] and scores[m]['unit'] == 'cp' for m in (a, b)):
        return scores[b]['value'] - scores[a]['value']


def stats(label, config, teacher, roots, high=None):
    paired.stability(label, config)
    paired.compare(label, config, teacher, *ENGINES)
    for metric in ['elapsedMs', 'nodes']:
        old, new = (median(sum(row[e][metric] for row in run) for run in config['rounds']) for e in ENGINES)
        print(' ', metric, 'median change %', round(100 * (new / old - 1), 3))
    shifts, deltas, others = [], [], []
    for group in zip(*config['rounds'], strict=True):
        key = group[0]['id']
        shifts.append(mean(row[FINAL]['completedDepth'] - row[BASE]['completedDepth'] for row in group))
        moves = {row[e]['bestMove'] for row in group for e in ENGINES}
        assert moves <= set(roots[key]['legalMoves'])
        if len(moves) == 1:
            if not key.startswith('237df43'):
                others.append(0)
            continue
        scores = teacher['scores'][key]
        assert moves <= scores.keys()
        diffs = [gap(scores, row[BASE]['bestMove'], row[FINAL]['bestMove']) for row in group]
        if None not in diffs:
            deltas.append((round(mean(diffs), 3), key[:7]))
            if not key.startswith('237df43'):
                others.append(mean(diffs))
        spread = [gap(scores, a, b) for a in moves for b in moves]
        if high is not None and (not config['ms'] or any(d is None or abs(d) >= 100 for d in spread)):
            assert moves <= high['scores'][key].keys()
    print('  positions with variation', len(deltas), 'extremes', sorted(deltas)[:3], sorted(deltas)[-3:])
    if config['ms']:
        print('  paired mean depth change', round(mean(shifts), 4), paired.interval(shifts))
        print('  mean cp excluding 237df43', round(mean(others), 4), paired.interval(others))


def check_diagnostics(data, ms):
    records = data['timedDiagnostics' if ms == 1000 else 'longDiagnostics']
    print('diagnostic budget ms', ms)
    lag_by_version = []
    assert [r['id'] for r in records] == [r['id'] for r in data['suites']['reserved']]
    for e in ENGINES:
        counts, lags, total_us = Counter(), [], []
        for z in records:
            trace = z[e]
            assert 0 < trace['result']['elapsedMs'] <= ms + 100
            done = [i for i in trace['iterations'] if i['completed']]
            assert trace['result']['completedDepth'] == done[-1]['publishedDepth']
            lags.append(done[-1]['depth'] - done[-1]['publishedDepth'])
            used = 0
            for i in trace['iterations']:
                v = i['rootVerification']
                counts[v['status']] += 1
                assert v['attempts'] in (0, 1)
                if not v['attempts']:
                    continue
                assert 0 < v['budgetUs'] <= 150000 - used
                used += v['elapsedUs']
                if not v['completed']:
                    assert i['publishedDepth'] < i['depth'] and 'challengerScore' not in v
                    continue
                assert v['status'] == 'completed' and not v['timedOut']
                lead = v['challengerScore'] - v['previousScore']
                deferred = i['publishedDepth'] < i['depth']
                counts['deferred'] += deferred
                counts['near'] += 0 < lead < 25
                if deferred:
                    assert 0 < lead < 25
                else:
                    assert i['bestMove'] == v['challenger' if lead > 0 else 'previous']
                if e == FINAL:
                    assert v['deferred'] == deferred
                    if 0 < lead < 25 and v['mainLead'] >= 25:
                        assert not deferred
                        key = z['id']
                        scores = [gap(t['scores'][key], v['previous'], v['challenger'])
                                  for t in (data['teachers'][0], data['spot'])]
                        print('  narrow confirmation', key[:7], i['depth'], v['previous'], v['challenger'],
                              v['mainLead'], lead, scores)
            total_us.append(used)
        lag_by_version.append(lags)
        print(e, 'verification counts', dict(counts), 'mean ms', round(mean(total_us) / 1000, 2),
              'unpublished main plies', dict(Counter(lags)), 'mean', round(mean(lags), 3))
    delta = [new - old for old, new in zip(*lag_by_version, strict=True)]
    print('paired change in unpublished depth', round(mean(delta), 4), paired.interval(delta))


def check_wait_study(data, roots):
    study = data['waitStudy']
    names = ('oldWait4', FINAL)
    assert set(study['hashes']) == set(names) and study['hashes'][FINAL] == data['hashes'][FINAL]
    assert study['before'].replace('row.mainLead', '0') == study['after']
    grouped = {}
    for row in study['runs']:
        grouped.setdefault((row['ms'], row['id']), []).append(row)
    keys = {key for _, key in grouped}
    assert {k[:7] for k in keys} == {'6bb9035', '237df43', 'd4fbe0d', 'ea33ffb'}
    assert set(grouped) == {(time, key) for time in (1000, 3000) for key in keys}
    for (ms, key), samples in grouped.items():
        assert [r['rep'] for r in samples] == list(range(6))
        assert len({r['mask'] for r in samples}) == 1 and samples[0]['mask'].bit_count() == 2
        for name in names:
            votes = waits = lag = 0
            choices = Counter()
            for sample in samples:
                trace = sample[name]
                done = [it for it in trace['iterations'] if it['completed']]
                last = done[-1]
                assert last['publishedDepth'] == trace['result']['completedDepth']
                lag += last['depth'] - last['publishedDepth']
                move = trace['result']['bestMove']
                assert move == last['bestMove'] and move in roots[key]['legalMoves']
                record = data['teachers'][0]['scores'][key][move]
                assert 'unusable' not in record and record['unit'] == 'cp'
                choices[move, record['value']] += 1
                for it in done:
                    v = it['rootVerification']
                    if not v['completed']:
                        if v['attempts']:
                            assert it['publishedDepth'] < it['depth']
                        continue
                    lead = v['challengerScore'] - v['previousScore']
                    assert v['deferred'] == (it['publishedDepth'] < it['depth'])
                    if v['mainLead'] >= 25 and 0 < lead < 25:
                        votes += 1
                        waits += v['deferred']
                        if name == FINAL:
                            assert not v['deferred'] and it['bestMove'] == v['challenger']
            print('wait study', ms, key[:7], name, 'confirmations, deferred, total depth lag',
                  votes, waits, lag, 'moves and cp', dict(choices))


def check_cannon_study(data, engine):
    study = data['cannonStudy']
    control = 'noCannon4'
    assert study['hashes'][FINAL] == data['hashes'][FINAL]
    assert study['before'].replace('reduce', 'false && reduce') == study['after']
    assert len(study['runs']) == 42
    for key in sorted({r['root'] for r in study['runs']}):
        subset = [r for r in study['runs'] if r['root'] == key]
        assert len(subset) == (24 if key.startswith('6bb9035') else 6)
        assert all(not r[control]['counters']['cannonReplyProtections'] for r in subset)
        for e in (control, FINAL):
            print('cannon rule', key[:7], e, dict(Counter(r[e]['choice'] for r in subset)))
    sample = study['expanded']
    roots = {r['id']: r for r in sample['positions']}
    assert len(roots) == 678
    assert not set(roots).intersection(r['id'] for group in ('games', 'reserved', 'cases') for r in data['suites'][group])
    teacher = sample['teacher']
    assert all(teacher[k] == data['teachers'][0][k] for k in ('nodes', 'teacher', 'network'))
    paired.check_teacher(teacher, roots, engine)
    for group in sample['measurements']:
        rows = group['runs']
        assert [r['id'] for r in rows] == list(roots)
        active, inactive = [], []
        for row in rows:
            for e in (control, FINAL):
                assert row[e]['completedDepth'] == group['depth'] or row[e]['proven']
            assert not row[control]['protections']
            scores = teacher['scores'].get(row['id'], {})
            delta = gap(scores, row[control]['bestMove'], row[FINAL]['bestMove'])
            (active if row[FINAL]['protections'] else inactive).append(delta)
        print('cannon rule, threads, depth', group['threads'], group['depth'], 'protected positions', len(active),
              'nodes off/on', *(sum(r[e]['nodes'] for r in rows) for e in (control, FINAL)))
        for label, values in [('all', active + inactive), ('protected', active)]:
            cp = [x for x in values if x is not None]
            print(' ', label, 'excluded', len(values) - len(cp), 'better/equal/worse', sum(x > 0 for x in cp),
                  cp.count(0), sum(x < 0 for x in cp), 'mean cp', round(mean(cp), 4))


def check_cases(data, roots):
    assert len(data['forced']) == 10
    for r in data['forced']:
        assert r['result']['bestMove'] == r['only'] and r['result']['completedDepth'] == 6
        assert all(z['bestMove'] == r['only'] and not z['rootVerification']['attempts'] for z in r['iterations'])
        print('forced', r['id'][:7], r['engine'], r['only'], [(z['score'], z['pv']) for z in r['iterations'][3:]])
    traces = data['caseTraces']
    assert len(traces) == 6 * 2 * 2 * 4
    for z in traces:
        assert z['depth'] == z['result']['completedDepth'] == z['iterations'][-1]['publishedDepth']
        assert z['counters']['mainNodes'] + z['counters']['qNodes'] == z['result']['nodes']
        if z['engine'] == FINAL and z['depth'] <= 6:
            if z['id'].startswith('6bb9035'):
                assert z['result']['bestMove'] in {'6162', '6165', '2565'}
                assert all(z['counters'][key] > 0 for key in ('forcedEscapeExtensions', 'rookFollowupProtections',
                                                             'cannonReplyProtections'))
            if z['id'].startswith('c8c5f52'):
                assert z['result']['bestMove'] == '1656' and z['counters']['rookGuardExtensions'] > 0
    for row in (data['suites']['cases'][i] for i in (0, 3)):
        key = row['id']
        for t in [data['teachers'][0], data['spot']]:
            print(key[:7], t['nodes'], {m: d.get('value') for m, d in t['scores'][key].items()})
        for e in ENGINES:
            syms = [s for s in data['symmetry'] if s['root'] == key]
            assert len(syms) == len({(s['k'], s['th'], s['d']) for s in syms}) == 24
            for s in syms:
                position = s['pos']
                assert canonical(position['board'], position['turn']) == canonical(row['board'], row['turn'])
                x, y, u, v = map(int, s[e]['bestMove'])
                if s['k'] & 1:
                    x, u = 8 - x, 8 - u
                if s['k'] & 2:
                    x, y, u, v = 8 - x, 9 - y, 8 - u, 9 - v
                assert f'{x}{y}{u}{v}' == s[e]['mapped'] and s[e]['mapped'] in roots[key]['legalMoves']
            print('  symmetry', e, Counter(s[e]['mapped'] for s in syms))
        for label, c in data['measurements'].items():
            if label.startswith('case'):
                print(' ', label, *(dict(Counter(z[e]['bestMove'] for r in c['rounds'] for z in r if z['id'] == key))
                                   for e in ENGINES))


def check_runs(data, roots, engine, pilot):
    teacher, high = data['teachers'][0], data['spot']
    assert (teacher['nodes'], high['nodes']) == (2097152, 8388608)
    assert high['teacher'] == teacher['teacher'] and high['network'] == teacher['network']
    for t in (teacher, high):
        paired.check_teacher(t, roots, engine)
    check_cases(data, roots)
    for budget in (1000, 3000):
        check_diagnostics(data, budget)
    check_wait_study(data, roots)
    check_cannon_study(data, engine)
    for label, c in data['measurements'].items():
        cases = label.startswith('case')
        ids = [r['id'] for r in data['suites']['cases' if cases else 'reserved']]
        assert c['engines'] == list(ENGINES) and c['mode'] == 'off'
        assert all([r['id'] for r in run] == ids for run in c['rounds'])
        assert c['threads'] == (1 if 'one' in label else 2)
        assert c['ms'] == (3000 if label.endswith('long') else 1000 if label.endswith('clock') else 0)
        assert c['depth'] == (32 if c['ms'] else int(label[-1]))
        if not c['ms']:
            for run in c['rounds']:
                for z in run:
                    for e in ENGINES:
                        assert z[e]['completedDepth'] == c['depth'] or z[e]['proven']
        if c['ms'] == 3000:
            expected = 4 if cases else 3
        elif cases or c['ms']:
            expected = 6
        else:
            expected = 2 if c['threads'] == 1 else 4
        assert len(c['rounds']) == expected
        if c['threads'] == 1:
            for g in zip(*c['rounds'], strict=True):
                for e in ENGINES:
                    assert len({signature(r[e]) for r in g}) == 1
        if not cases:
            stats(label, c, teacher, roots, high)
            if not c['ms']:
                paired.compare(label, c, high, *ENGINES)
    if pilot:
        for label, c in data['pilot']['measurements'].items():
            paired.compare('pilot ' + label, c, teacher, *ENGINES)


def check_replays(data, games, engine):
    pairs = {item['opening']['id']: item for item in games['pairs']}
    repeats = games['replays']
    factor = games['factor']
    assert {r['id'] for r in repeats} == set(games['spot']['scores']) | set(games['mateCheck']['scores'])
    assert len(repeats) == 5 and factor['id'].startswith('3ecb6d7')
    assert factor['hashes'][FINAL] == games['hashes'][FINAL]
    assert factor['hashes']['oldWait4'] == data['waitStudy']['hashes']['oldWait4']
    assert factor['hashes']['noCannon4'] == data['cannonStudy']['hashes']['noCannon4']
    for replay in repeats + [factor]:
        key = replay['id']
        pair = pairs[key]
        parent, _, _, ply = paired.first_difference(pair)
        assert ply == replay['ply'] and replay['mask'] == pair['mask']
        line = parent['reversible']
        opts = replay['opts']
        assert opts[:6] == ['search', parent['board'], parent['turn'], '32', '3000', '2']
        assert opts[6:14] == ['--root-verification', '1', '--forward-pruning', '1',
                              '--singular-extension', '1', '--root-heuristics', '1']
        assert opts[14:18] == ['--quiet-plies', str(parent['quietPlies']), '--reversible',
                               ','.join((line['origin'], line['first'], ''.join(line['moves']) or '-'))]
        assert opts.count('--history') == min(len(pair['opening']['moves']) + ply, 128)
        if replay is factor:
            assert len(replay['runs']) == 8
            names = ['neither4', 'noCannon4', 'oldWait4', FINAL]
            teacher = factor['teacher']
            assert all(teacher[k] == games['teacher'][k] for k in ('teacher', 'nodes', 'network'))
            paired.check_teacher(teacher, {key: parent}, engine)
            scores = teacher['scores'][key]
            for m in scores.keys() & games['teacher']['scores'][key].keys():
                assert scores[m] == games['teacher']['scores'][key][m]
        else:
            assert len(replay['runs']) == 6
            names = [BASE, 'oldWait4', FINAL]
        for e in names:
            moves, publications, confirmations = Counter(), Counter(), 0
            for run in replay['runs']:
                assert set(run) == set(names)
                z = run[e]
                result = z['result']
                done = [step for step in z['iterations'] if step['completed']]
                assert 0 < result['elapsedMs'] <= 3100 and result['workers'] == 2
                assert done[-1]['publishedDepth'] == result['completedDepth']
                move = result['bestMove']
                moves[move] += 1
                published = done[result['completedDepth'] - 1]
                assert published['bestMove'] == move and published['depth'] == result['completedDepth']
                publications[move, published['rootVerification']['status']] += 1
                for it in done:
                    v = it['rootVerification']
                    if v['completed'] and v.get('mainLead', 0) >= 25 and 0 < v['challengerScore'] - v['previousScore'] < 25:
                        confirmations += 1
                    if v['attempts'] and not v['completed']:
                        assert it['publishedDepth'] < it['depth']
            print('replay', key[:7], e, 'choices', dict(moves), 'published', dict(publications),
                  'narrow confirmations', confirmations if e != BASE else 'n/a')
            if replay is factor:
                assert all('unusable' not in scores[m] and scores[m]['unit'] == 'cp' for m in moves)
                print('  mean cp', mean(scores[m]['value'] for m in moves.elements()))


def check_match(data, games, engine):
    paired.check_games(data, games, time_ms=3000)
    assert games['spot']['network'] == games['teacher']['network']
    paired.game_choices(games, engine)
    check_replays(data, games, engine)
    starts = {r['id']: r for r in data['suites']['games']}
    margins, lengths = Counter(), []
    resumes, outliers, removed = [], 0, 0
    clean_scores, clean_results, workers = [], Counter(), Counter()
    mate_roots = {}
    mate_check = games['mateCheck']
    assert all(mate_check[k] == games['spot'][k] for k in ('teacher', 'network', 'nodes'))
    assert len(games['pairs']) == len(starts) and games['maxPlies'] == 1024
    assert {p['opening']['id'] for p in games['pairs']} == set(starts)
    for pair in games['pairs']:
        opening = pair['opening']
        key = opening['id']
        start = starts[key]
        decision = paired.first_difference(pair)
        if decision is not None:
            parent, before, after, _ = decision
            choices = games['teacher']['scores'][key]
            if any('unusable' in r for r in choices.values()):
                print('excluded', key[:7], [(m, choices[m].get('unusable')) for m in (before, after)])
            elif any(r['unit'] == 'mate' for r in choices.values()):
                mate_roots[key] = parent
                for t in [games['teacher'], mate_check]:
                    scores = t['scores'][key]
                    assert set(scores) == {before, after}
                    print('mate check', key[:7], t['nodes'], parent['turn'],
                          [(m, scores[m]['unit'], scores[m]['value']) for m in (before, after)])
        assert start['prefixMoves'] == opening['moves'] and start['sourceId'] == opening['group']
        assert start['phase'] == opening['phase'] and pair['mask'].bit_count() == 2
        if pair.get('recovery'):
            for seat, item in pair['recovery'].items():
                if 'prefix' in item:
                    resumes.append((opening['id'][:7], seat, item['prefix']))
                    outliers += len(item['outliers'])
                    removed += item['original'] - item['prefix']
                    assert 0 <= item['prefix'] <= item['original']
                    assert all(ms > 3100 and index < item['original'] for index, ms in item['outliers'])
                    if item['outliers']:
                        assert item['prefix'] == item['outliers'][0][0]
        net = 0
        for r in pair['records']:
            meta = r['learning']
            assert all(step.get('ms', 0) <= 3100 for step in meta['timeline'])
            assert 0 < len(meta['timeline']) < games['maxPlies']
            first = meta['timeline'][0]
            assert (first['board'], first['turn']) == (start['board'], start['turn'])
            lengths.append(len(meta['timeline']))
            workers.update(step.get('threads', 'forced') for step in meta['timeline'])
            result = (1 if meta['red'] == 'b' else -1) * {'1-0': 1, '0-1': -1, '1/2-1/2': 0}[meta['result']]
            net += result
            if not pair.get('recovery'):
                clean_results[result] += 1
        if not pair.get('recovery'):
            clean_scores.append(0.5 + net / 4)
        margins[net] += 1
    assert set(mate_roots) == set(mate_check['scores'])
    paired.check_teacher(mate_check, mate_roots, engine)
    print('actual workers', dict(workers))
    print('timing recovery', len(resumes), 'rejected slow searches', outliers, resumes)
    print('kept plies', sum(n for _, _, n in resumes), 'discarded plies', removed)
    assert len(resumes) == 15 and len(clean_scores) == 45 and outliers == 24
    print('uninterrupted pairs', len(clean_scores), 'W/D/L', [clean_results[k] for k in (1, 0, -1)],
          'score', round(mean(clean_scores), 5), paired.interval(clean_scores))
    print('net wins per pair', dict(margins), 'longest', max(lengths))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', type=Path, help='also run all archived Fairy-Stockfish queries')
    parser.add_argument('--pilot', action='store_true', help='include pre-release measurements')
    parser.add_argument('--positions-only', action='store_true')
    args = parser.parse_args()
    if not __debug__:
        parser.error('verification requires Python assertions')
    data = load('measurements')
    check_runs(data, check_positions(data), args.teacher, args.pilot)
    if not args.positions_only:
        check_match(data, load('games'), args.teacher)
