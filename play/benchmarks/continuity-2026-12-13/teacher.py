"""Teacher measurements for games, with matched forced searches for changes of plan."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import sys

from run_games import ARMS, bench, paired_rows, positions, dump, read
from measure import grade, NETWORK, TEACHER_SHA
from arena_continuity import continuation, game_summary, history_digest

PAIRED = 1048576
SCREEN = 131072
DEEP = 8388608


def grade_all(teacher, jobs, rows, path, nodes, choices):
    if bench.sha(teacher) != TEACHER_SHA:
        raise ValueError('Unexpected Fairy-Stockfish executable')
    data = dict(teacher=TEACHER_SHA, network=NETWORK, nodes=nodes, scores={})
    if path.exists():
        old = read(path)
        assert all(old[k] == data[k] for k in ('teacher', 'network', 'nodes'))
        data = old
    cache = data['scores']
    digests = data.setdefault('histories', {})
    if not cache.keys() <= digests.keys():
        raise ValueError('Cached scores lack history hashes')
    for key in choices:
        digest = history_digest(rows[key])
        if digests.setdefault(key, digest) != digest:
            raise ValueError('Cannot reuse grades from a different game')
    with ThreadPoolExecutor(jobs) as workers:
        work = {workers.submit(grade, teacher, rows[key], nodes, None if m == 'free' else m): (key, m)
                for key, ms in choices.items() for m in sorted(ms) if m not in cache.get(key, {})}
        print(path, 'pending', len(work), flush=True)
        for i, f in enumerate(as_completed(work), 1):
            key, m = work[f]
            cache.setdefault(key, {})[m] = f.result()
            if i % 250 == 0 or i == len(work):
                print(path.name, i, len(work), flush=True)
                dump(path, data)
    dump(path, data)


def fixed(folder, teacher, jobs, mode="fixed"):
    rows, choices = {}, {}
    for _, r, p in paired_rows(read(folder / (mode + '.json.gz'))):
        moves = {p[k]['bestMove'] for k in ARMS}
        if len(moves) > 1:
            rows[r['id']] = r
            choices[r['id']] = moves
    name = 'paired' if mode == 'fixed' else 'warm'
    if mode == 'persistent' and not (folder / 'warm.json.gz').exists():
        # A grade depends on the reversible history and forced move, not the
        # way the candidate was found. Reuse those exact teacher queries.
        old = read(folder / 'paired.json.gz')
        retained = {}
        for key, moves in choices.items():
            available = old['scores'].get(key, {})
            if moves.intersection(available):
                retained[key] = {m: v for m, v in available.items() if m in moves}
        old['scores'] = retained
        old['histories'] = {key: old['histories'][key] for key in retained}
        dump(folder / 'warm.json.gz', old)
    grade_all(teacher, jobs, rows, folder / (name + '.json.gz'), PAIRED, choices)


def persistent(folder, teacher, jobs):
    fixed(folder, teacher, jobs, 'persistent')


def match_requests(records):
    rows, choices = {}, defaultdict(set)
    for game in records:
        steps = game['learning']['timeline']
        for i, r in enumerate(positions(game)):
            key = r['id']
            assert key not in rows
            rows[key] = r
            choices[key].add('free')
            event, planned = continuation(steps, i)
            if event == 'changed':
                choices[key].update((r['code'], planned))
    return rows, choices


def match(folder, teacher, jobs):
    rows, _ = match_requests(read(folder / 'match.json.gz')['records'])
    grade_all(teacher, jobs, rows, folder / 'trace.json.gz', SCREEN, {k: {'free'} for k in rows})


def changes(folder, teacher, jobs):
    rows, choices = match_requests(read(folder / 'match.json.gz')['records'])
    pairs = {key: ms - {'free'} for key, ms in choices.items() if len(ms) > 1}
    grade_all(teacher, jobs, rows, folder / 'changes.json.gz', PAIRED, pairs)


def conversion_rows(records, trace):
    """All decisions by a side with a sustained lead, from confirmation through game end."""
    for index, record in enumerate(records):
        steps = record['learning']['timeline']
        for side in game_summary(record, trace['scores'], trace['histories']):
            if side['leadAt'] is None:
                continue
            for i, row in enumerate(positions(record)):
                if row['ply'] < side['leadAt'] or row['turn'] != side['color']:
                    continue
                if steps[i].get('source') or not steps[i]['depth']:
                    continue
                event, _ = continuation(steps, i)
                yield index, side, row, event


def conversion_choices(rows, scores):
    # Re-search both candidates under the same constraint, even the teacher's.
    choices = {key: {'free'} for key in rows}
    for key, row in rows.items():
        reference = scores[key]['free']
        if 'unusable' not in reference and row['code'] != reference['move']:
            choices[key].update((row['code'], reference['move']))
    return choices


def conversion(folder, teacher, jobs):
    records = read(folder / 'match.json.gz')['records']
    trace = read(folder / 'trace.json.gz')
    rows = {r['id']: r for _, _, r, _ in conversion_rows(records, trace)}
    path = folder / 'conversion.json.gz'
    grade_all(teacher, jobs, rows, path, PAIRED, {key: {'free'} for key in rows})
    queries = conversion_choices(rows, read(path)['scores'])
    grade_all(teacher, jobs, rows, path, PAIRED, queries)


def repeated_choices(sequence, scores):
    """Same teacher move still available and unplayed on at least three consecutive turns."""
    runs = []
    previous = None
    for index, side, row, _ in sequence:
        ref = scores[row['id']]['free']
        if 'unusable' in ref or ref['move'] == row['code']:
            previous = None
            continue
        identity = (index, side['color'], ref['move'])
        if previous != (identity, row['ply'] - 2):
            runs.append([])
        runs[-1].append(row)
        previous = (identity, row['ply'])
    return [run for run in runs if len(run) >= 3]


def repeated_requests(runs, scores):
    rows = {r['id']: r for run in runs for r in run}
    choices = {k: {'free', scores[k]['free']['move'], r['code']} for k, r in rows.items()}
    return rows, choices


def repeated(folder, teacher, jobs):
    records = read(folder / 'match.json.gz')['records']
    trace = read(folder / 'trace.json.gz')
    archive = read(folder / 'conversion.json.gz')
    scores = archive['scores']
    sequence = list(conversion_rows(records, trace))
    rows = {r['id']: r for _, _, r, _ in sequence}
    cache = archive['histories']
    assert all(cache[key] == history_digest(row) for key, row in rows.items())
    runs = repeated_choices(sequence, scores)
    rows, choices = repeated_requests(runs, scores)
    grade_all(teacher, jobs, rows, folder / 'repeated.json.gz', DEEP, choices)


def deep_requests(records):
    # Post-hoc checks, reported separately from the full sample. Revisit all
    # draws with sustained leads and a sequence with two apparent missed mates.
    rows, choices = {}, {}
    for index, plies in [(10, (27, 41, 57)), (15, (61, 129, 177)), (23, (57, 76, 104)), (8, (102, 106))]:
        record = records[index]
        steps = record['learning']['timeline']
        for i, r in enumerate(positions(record)):
            if r['ply'] not in plies:
                continue
            key = r['id']
            rows[key] = r
            choices[key] = {'free'}
            if index == 8:
                event, planned = continuation(steps, i)
                assert event == 'changed'
                choices[key].update((planned, r['code']))
    prior = Path(__file__).resolve().parent.parent / 'paired-endgame-2026-12-13' / 'checks.json.gz'
    r, = [r for r in read(prior)['suite'] if r['id'].startswith('495efe5')]
    rows[r['id']] = r
    choices[r['id']] = {'2634', '7939', '8384'}
    return rows, choices


def deep(folder, teacher, jobs):
    rows, choices = deep_requests(read(folder / 'match.json.gz')['records'])
    grade_all(teacher, jobs, rows, folder / 'deep.json.gz', DEEP, choices)


if __name__ == '__main__':
    cmd, folder, teacher, jobs = sys.argv[1:]
    actions = dict(fixed=fixed, persistent=persistent, match=match, changes=changes,
                   conversion=conversion, repeated=repeated, deep=deep)
    actions[cmd](Path(folder), Path(teacher), int(jobs))
