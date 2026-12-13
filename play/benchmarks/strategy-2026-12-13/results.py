"""Verify the archives and rebuild the game-level comparison and offline viewer."""
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
from statistics import mean, median
import sys

from compare import ARMS, HERE, SEARCH, starts, records, read, positions, grade_all
from arena_continuity import continuation, game_summary
from review import grades, grade_type, points, value
from verify import delta, interval


def table(folder, name, rows):
    if not rows:
        return
    with (folder/(name+'.csv')).open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)


def fixed(folder, name, hashes, changes, release):
    data = read(folder/(name+'.json.gz'))
    source = records(name)
    assert data['depth'] == dict(shallow=5, fixed=7, holdout5=5, holdout7=7, solo8=8)[name]
    assert data.get('threads', 2) == (1 if name == 'solo8' else 2)
    rows = {(i, r['ply']): r for i, game in enumerate(source) for r in positions(game)}
    assert len(rows) == len(data['points'])
    arms = data['binaries']
    assert all(hashes['before' if a == 'before' else 'after'] == h for a, h in arms.items())
    expected, roots, seen = {}, {}, {}
    for p in data['points']:
        index = p['game'], p['ply']
        assert index not in seen
        seen[index] = p
        r = rows[index]
        roots[r['id']] = r
        moves = {p[a]['bestMove'] for a in arms}
        if len(moves) > 1:
            expected[r['id']] = moves
        for a in arms:
            item = p[a]
            assert item['completedDepth'] == data['depth'] or item['proven']
            assert item['pv'][0] == item['bestMove']
            hint = item.get('strategy', {}).get('previousPv', 'none')
            if hint != 'none':
                i, n = index
                assert a == 'after' and seen[i, n-2][a]['pv'][:3] == [rows[i, n-2]['code'], rows[i, n-1]['code'], hint]
    if release and name != 'solo8':
        assert not expected
    if expected:
        scores = grades(folder, name+'-grades.json.gz', 1048576, roots, expected)
    else:
        scores = {}
    if release and name != 'solo8':
        for p in seen.values():
            for k in ('bestMove', 'pv', 'score', 'nodes', 'completedDepth', 'proven'):
                assert p['before'][k] == p['after'][k]
    for arm in arms:
        group, moves, stats = defaultdict(list), Counter(), Counter()
        for index, p in seen.items():
            r, result = rows[index], p[arm]
            a, b = p['before']['bestMove'], result['bestMove']
            q = scores.get(r['id'], {})
            diff = delta(q, a, b)
            if diff is not None:
                group[p['game']].append(diff)
            if a != b:
                kind = grade_type(q[a], q[b])
                moves[kind] += 1
                if arm == 'after':
                    changes.append(dict(sample=name, game=index[0]+1, ply=index[1], side=r['turn'], before=a, after=b,
                                        beforeGrade=value(q[a]), afterGrade=value(q[b]), delta=diff, category=kind,
                                        prior=result['strategy']['previousPv'], focus=result['strategy']['focus'],
                                        id=r['id']))
            for k, v in result.get('strategy', {}).items():
                if v and v != 'none':
                    stats[k] += 1
                    if k == 'pvPriority':
                        stats['priorityKept'] += result['bestMove'] == result['strategy']['previousPv']
                    if k == 'focus':
                        stats['focusKept'] += result['bestMove'] == v
        assert len(group) == len(source)
        print(name, arm, len(seen), 'different', sum(moves.values()), dict(moves),
              interval([mean(v) for v in group.values()]), 'nodes', sum(p[arm]['nodes'] for p in seen.values()),
              'us', sum(p[arm]['elapsedUs'] for p in seen.values()), dict(stats))


def audit_candidates(game):
    # Probe build: review every declined voluntary comparison. Release build:
    # review every focused opportunity that disappeared before the next turn,
    # plus the first declined conversion and changed priority PV in each game.
    steps = game['learning']['timeline']
    seen = set()
    for i, step in enumerate(steps):
        s = step.get('strategy')
        if not s:
            continue
        actual = step['code']
        if 'compared' in s:
            proposal = s['compared']
            if proposal not in ('none', actual):
                yield i, proposal, 'pv' if proposal == s['previousPv'] else 'strategy'
            continue
        focus = s['focus']
        if focus not in ('none', actual):
            later = steps[i+2].get('strategy', {}) if i+2 < len(steps) else {}
            if later.get('linked') and focus in s['opportunities'] and focus in later['lost']:
                yield i, focus, 'lost'
                continue
            if 'conversion' not in seen and any(focus in s[k] for k in ('exchanges', 'advances', 'restrictions')):
                yield i, focus, 'conversion'
                seen.add('conversion')
                continue
        if 'pv' not in seen and s['pvPriority'] and s['previousPv'] not in ('none', actual):
            yield i, s['previousPv'], 'pv'
            seen.add('pv')


def audit_choices(games):
    rows, choices = {}, {}
    for game in games:
        sequence = list(positions(game))
        for i, proposal, _ in audit_candidates(game):
            r = sequence[i]
            rows[r['id']] = r
            choices[r['id']] = {proposal, r['code']}
    return rows, choices


def score_proposals(folder, teacher, jobs):
    rows, choices = audit_choices(read(folder/'match.json.gz')['records'])
    grade_all(teacher, jobs, rows, folder/'audit.json.gz', 1048576, choices)


def defence(folder):
    early = read(folder/'defence-replay.json.gz')
    point = early['points'][-1]
    assert [p['ply'] for p in early['points']] == list(range(108, 119, 2))
    assert point['game'] == 1 and early['depth'] == 5
    r = next(r for r in positions(records('fixed')[point['game']]) if r['ply'] == 118)
    assert point['after']['bestMove'] == '6164' and point['before']['bestMove'] == '4344'
    original = next(p for p in read(folder/'shallow.json.gz')['points'] if p['game'] == 1 and p['ply'] == 118)
    assert original['after']['bestMove'] == '4344' and original['after']['strategy']['previousPv'] == '6164'
    for name, nodes, choices in [('defence-1m', 1048576, {'4344', '6164'}), ('deep', 8388608, {'4344', '6164', 'free'})]:
        scores = grades(folder, name+'.json.gz', nodes, {r['id']: r}, {r['id']: choices})[r['id']]
        assert value(scores['6164']) == '-M11'
        print(name, {k: value(v) for k, v in scores.items()})


def trajectories(label, steps):
    # Each opportunity is observed again on the same side's next real turn.
    # A quiet move becoming a capture also ends the quiet window.
    for i, step in enumerate(steps):
        s = step.get('strategy', {})
        if not s.get('opportunities'):
            continue
        next_step = steps[i+2] if i+2 < len(steps) else {}
        later = next_step.get('strategy', {})
        for move in s['opportunities']:
            k = int(step['board'].replace('/', '')[int(move[1])*9 + int(move[0])], 16)
            kind = {1: 'rook', 2: 'horse', 7: 'pawn'}[(k-1) % 7+1]
            result = 'taken' if step['code'] == move else 'unknown'
            if later.get('linked') and result != 'taken':
                retained = move in later['retained']
                assert retained != (move in later['lost'])
                assert retained == (move in later['opportunities'])
                result = 'retained' if retained else 'lost'
            yield dict(game=label, ply=step['ply'], side=step['turn'], kind=kind, move=move,
                       atRisk=move in s['atRisk'], focused=move == s['focus'], actual=step['code'],
                       samePiece=move[:2] == step['code'][:2], outcome=result,
                       nextPlayed=next_step.get('code'), nextSame=next_step.get('code') == move)


def extremes(folder, changes, teacher=None, jobs=1):
    rows = {r['id']: r for game in records('solo8') for r in positions(game)}
    selected = [x for x in changes if x['sample'] == 'solo8' and (
        abs(int(x['delta'] or 0)) >= 100 or x['category'] in ('mateBetter', 'mateWorse'))]
    queries = {x['id']: {x['before'], x['after']} for x in selected}
    if teacher:
        grade_all(teacher, jobs, rows, folder/'extremes.json.gz', 8388608, queries)
    checked = grades(folder, 'extremes.json.gz', 8388608, rows, queries)
    result = []
    for x in selected:
        values = checked[x['id']]
        a, b = x['before'], x['after']
        result.append(dict(**x, before8M=value(values[a]), after8M=value(values[b]),
                           delta8M=delta(values, a, b), category8M=grade_type(values[a], values[b])))
    print('extended fixed', Counter((x['category'], x['category8M']) for x in result))
    table(folder, 'extremes', result)


def deep_samples(folder, games, teacher=None, jobs=1):
    """Post-game checks of specific trajectories in the archived release games."""
    rows = {r['id']: r for game in games for r in positions(game)}
    samples = {}
    _, choices = audit_choices([games[13]])
    samples['sequence'] = {k: v | {'free'} for k, v in choices.items() if rows[k]['ply'] in (73, 75, 77)}
    assert len(samples['sequence']) == 3
    samples['conversion-deep'] = {}
    selected = {2: (53, 55, 57), 7: (52, 149), 8: (220, 226), 16: (56, 83), 19: (86, 116, 142), 25: (147, 149)}
    for index, plies in selected.items():
        for r in positions(games[index]):
            if r['ply'] not in plies:
                continue
            choices = {'free'}
            if index == 2 or (index == 8 and r['ply'] == 220):
                choices.add(r['code'])
            if index == 2 and r['ply'] == 53:
                choices.update(['6463', '4544'])
            samples['conversion-deep'][r['id']] = choices
    assert len(samples['conversion-deep']) == 14
    samples['finish'] = {}
    for r, t in zip(positions(games[8]), games[8]['learning']['timeline'], strict=True):
        if r['turn'] != 'black' or not 222 <= r['ply'] <= 254:
            continue
        choices = {r['code'], 'free'}
        prior = t['strategy']['previousPv']
        if prior != 'none':
            choices.add(prior)
        if r['ply'] == 226:
            choices.add('3846')
        samples['finish'][r['id']] = choices
    assert len(samples['finish']) == 17
    result = defaultdict(dict)
    for group, choices in samples.items():
        name = group+'.json.gz'
        if teacher:
            grade_all(teacher, jobs, rows, folder/name, 8388608, choices)
        for key, values in grades(folder, name, 8388608, rows, choices).items():
            for move, score in values.items():
                assert result[key].get(move, score) == score
                result[key][move] = score
    return result


def compare_games(folder, data):
    games = data['records']
    release = data['starts'] == starts(True)
    assert len(games) == len(data['starts'])*2 and data['starts'] == starts(release) and data['search'] == SEARCH
    roots = {r['id']: r for game in games for r in positions(game)}
    assert len(roots) == sum(len(g['learning']['timeline']) for g in games)
    trace = grades(folder, 'trace.json.gz', 131072, roots, {k: {'free'} for k in roots})
    initial = {r['id']: r for r in data['starts']}
    baseline = grades(folder, 'start.json.gz', 1048576, initial, {k: {'free'} for k in initial})
    refs, expected = audit_choices(games)
    audit = grades(folder, 'audit.json.gz', 1048576, refs, expected)
    deep = deep_samples(folder, games) if release and (folder/'sequence.json.gz').exists() else {}
    extra, conversion = [], Counter()
    counts, leads, advantages = defaultdict(Counter), defaultdict(Counter), defaultdict(Counter)
    pairs, reasons, stats = defaultdict(list), Counter(), Counter()
    events, wins, durations, depths = defaultdict(Counter), defaultdict(Counter), defaultdict(list), defaultdict(list)
    views, summaries, comparison, paths = [], [], [], []
    for i, game in enumerate(games):
        start = data['starts'][i//2]
        meta = game['learning']
        label = f"{i//2+1:02}-{meta['red']}"
        red = meta['players'][meta['red']]['name']
        assert red == ARMS[(i//2+i % 2) % 2]
        assert start['id'] == meta['pairId'] and meta['phase'] == start['phase']
        assert meta['prefixPlies'] == len(start['prefixMoves'])
        assert [''.join(map(str, m[1:])) for m in game['moves'][:meta['prefixPlies']]] == start['prefixMoves']
        steps = meta['timeline']
        assert steps[0]['board'] == start['board'] and steps[0]['turn'] == start['turn']
        reasons[meta['reason']] += 1
        if release:
            paths.extend(trajectories(label, steps))
        cp = value(baseline[start['id']]['free'], 1 if start['turn'] == 'red' else -1)
        info = game_summary(game, trace)
        players = {s['color']: s['player'] for s in info}
        assert set(players.values()) == set(ARMS)
        summary = dict(game=label, phase=meta['phase'], red=red, result=meta['result'], reason=meta['reason'],
                       prefixPlies=meta['prefixPlies'], played=len(steps), initialRed=cp, source=start['sourceId'])
        view = dict(game=label, phase=meta['phase'], red=red, result=meta['result'], reason=meta['reason'],
                    first=steps[0]['turn'], board=steps[0]['board'], ply=steps[0]['ply'], steps=[])
        for side in info:
            arm = side['player']
            counts[arm].update(side['counts'])
            score = points(meta['result'], side['color'])
            if arm == 'after':
                for k in (meta['phase'], side['color'], 'all'):
                    wins[k][score] += 1
                pairs[i//2].append(score)
            if isinstance(cp, int) and cp*(1 if side['color'] == 'red' else -1) >= 150:
                advantages[arm][score] += 1
            if side['leadAt'] is not None:
                leads[arm][score] += 1
                leads[arm]['lost'] += side['lostAt'] is not None
            for k in ('leadAt', 'lostAt'):
                summary[f'{arm}_{k}'] = side[k]
            for k in ('2_kept', '2_changed', '4_kept', '4_changed', '6_kept', '6_changed', 'revisited', 'returned'):
                summary[f'{arm}_{k}'] = side['counts'].get(k, 0)
        lead = next(side['leadAt'] for side in info if side['player'] == 'after')
        selected = {idx: (proposal, source) for idx, proposal, source in audit_candidates(game)}
        for j, r in enumerate(positions(game)):
            step = steps[j]
            arm = players[r['turn']]
            if 'source' in step:
                assert step['source'] == 'forced' and 'pv' not in step
            else:
                assert step['pv'][0] == r['code'] and 0 <= step['threads'] <= 2
                durations[arm].append(step['ms'])
                depths[arm].append(step['depth'])
                stats['workers'+str(step['threads'])] += 1
            event, plan = continuation(steps, j)
            s = step.get('strategy', {})
            if s:
                assert arm == 'after'
                if lead is not None and r['ply'] >= lead:
                    conversion['searches'] += 1
                    conversion['ahead'] += s['ahead']
                    for tag in ('exchanges', 'advances', 'restrictions'):
                        conversion[tag] += bool(s[tag])
                        conversion['used_'+tag] += r['code'] in s[tag]
                for k, v in s.items():
                    if v and v != 'none':
                        stats[k] += 1
                        if k != 'lost' and isinstance(v, list) and r['code'] in v:
                            stats['used_'+k] += 1
                if s['previousPv'] != 'none':
                    assert s['linked'] and plan == s['previousPv']
                    stats['kept'] += r['code'] == plan
                if s.get('pvPriority'):
                    stats['priorityKept'] += r['code'] == s['previousPv']
                if s.get('focus') == r['code']:
                    stats['focusKept'] += 1
                if s.get('switched'):
                    assert s['verified']
                    stats['stillChosen'] += s['compared'] == r['code']
            compact = {k: v for k, v in s.items() if v and v != 'none' and not k.endswith('Enabled')}
            q = trace[r['id']]['free']
            probe = None
            if r['id'] in audit:
                proposed, source = selected[j]
                actual = r['code']
                values = audit[r['id']]
                probe = [value(values[proposed]), value(values[actual]), proposed, source]
                classification = grade_type(values[proposed], values[actual])
                difference = delta(values, proposed, actual)
                for category in ('all', source):
                    events[category][classification] += 1
                    if difference is not None:
                        events[category]['gain100'] += difference >= 100
                        events[category]['loss100'] += difference <= -100
                comparison.append(dict(game=label, ply=r['ply'], turn=r['turn'], source=source, proposed=proposed,
                                       chosen=actual, proposedCpOrMate=probe[0], chosenCpOrMate=probe[1],
                                       delta=difference, category=classification, verified=s.get('verified'),
                                       switched=s.get('switched'), id=r['id']))
            analysis = []
            for key, score in sorted(deep.get(r['id'], {}).items(), key=lambda kv: kv[0] != 'free'):
                number = value(score)
                move = score.get('move') if key == 'free' else key
                analysis.append([key == 'free', move, number])
                extra.append(dict(game=label, ply=r['ply'], turn=r['turn'], actual=r['code'],
                                  query=key, move=move, cpOrMate=number, excluded=score.get('unusable'),
                                  quietPlies=r['quietPlies']))
            view['steps'].append([r['code'], value(q, 1 if r['turn'] == 'red' else -1), event, plan, step.get('depth'),
                                  r['quietPlies'], int(r['repeat']), q.get('unusable'), compact, probe, analysis])
        summaries.append(summary)
        views.append(view)
    print('wins', dict(wins), interval([100*mean(pair) for pair in pairs.values()]), reasons)
    print('lead', dict(leads), 'initial', dict(advantages))
    print('used', stats, 'audit', dict(events), 'continuations', dict(counts))
    print('trace', len(trace), Counter(t['free'].get('unusable', t['free'].get('unit')) for t in trace.values()))
    for arm in ARMS:
        print(arm, 'searches', len(durations[arm]), 'median ms', median(durations[arm]), 'max', max(durations[arm]),
              'depth mean', mean(depths[arm]), 'median', median(depths[arm]))
    if release:
        print('after lead', conversion)
        table(folder, 'deep', extra)
        table(folder, 'opportunities', paths)
        print('opportunities', Counter((row['kind'], row['outcome']) for row in paths))
        print('warning', Counter((row['atRisk'], row['outcome']) for row in paths if not row['samePiece']))
        print('focused', Counter((row['outcome'], row['nextSame']) for row in paths if row['focused']))
    table(folder, 'games', summaries)
    table(folder, 'proposals', comparison)
    template = (HERE/'viewer.template.html').read_text(encoding='utf-8-sig')
    template = template.replace('__BUILD__', '最终版' if release else '已撤回的实验版')
    template = template.replace('__LABEL__', '新版' if release else '实验版')
    content = json.dumps(views, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    (folder/'review.html').write_bytes(template.replace('__MATCHES__', content).encode())


if __name__ == '__main__':
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE
    if len(sys.argv) > 2 and sys.argv[2] == 'audit':
        score_proposals(folder, Path(sys.argv[3]), int(sys.argv[4]))
    elif len(sys.argv) > 2 and sys.argv[2] == 'extremes':
        with (folder/'fixed-changes.csv').open(encoding='utf-8-sig') as f:
            extremes(folder, list(csv.DictReader(f)), Path(sys.argv[3]), int(sys.argv[4]))
    elif len(sys.argv) > 2 and sys.argv[2] == 'deep':
        deep_samples(folder, read(folder/'match.json.gz')['records'], Path(sys.argv[3]), int(sys.argv[4]))
    else:
        data = read(folder/'match.json.gz')
        changes = []
        release = data['starts'] == starts(True)
        names = ['shallow', 'fixed', 'holdout5', 'holdout7']
        if release:
            if (folder/'defence-replay.json.gz').exists():
                defence(folder)
            if (folder/'solo8.json.gz').exists():
                names.append('solo8')
        for name in names:
            fixed(folder, name, data['binaries'], changes, release)
        table(folder, 'fixed-changes', changes)
        if release and (folder/'extremes.json.gz').exists():
            extremes(folder, changes)
        compare_games(folder, data)
