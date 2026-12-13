from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
import os
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PREV = HERE.parent / 'continuity-2026-12-13'
sys.path.insert(0, str(PREV))
from run_games import bench, MASKS, positions, read, dump, starts as previous_starts
from teacher import grade_all

SEARCH = dict(depth=32, timeMs=1000, threads=2, rootVerification=True, forwardPruning=True,
              singularExtension=True, rootHeuristics=True, recordPv=True, persistent=True)
ARMS = ('before', 'after')


def starts(release=False):
    slots = defaultdict(list)
    for r in read(HERE.parent / 'paired-endgame-2026-12-13/results.json.gz')['suite']:
        slots[r['phase'], r['group'], r['turn']].append(r)
    new = [slots[key][2 if release else 1] for phase in ('opening', 'middlegame', 'endgame')
           for key in sorted(slots) if key[0] == phase]
    assert len({r['sourceId'] for r in new + previous_starts()}) == 36
    if release:
        assert len({r['sourceId'] for r in new + previous_starts() + starts()}) == 54
    return new


def records(name='fixed'):
    if name == 'solo8':
        return records('fixed') + records('holdout7')
    if name.startswith('dev'):
        return read(PREV / 'match.json.gz')['records']
    pairs = read(HERE.parent / 'decision-quality-2026-12-13/games.json.gz')['pairs']
    offset = 8 if name.startswith('holdout') else 4
    return [pairs[base+j]['records'][0] for base in (0, 24, 48) for j in range(offset, offset+4)]


def query(folder, action, teacher, jobs):
    if action in ('start', 'start-release'):
        rows = {r['id']: r for r in starts(action == 'start-release')}
        return grade_all(teacher, jobs, rows, folder/'start.json.gz', 1048576, {k: {'free'} for k in rows})
    if action == 'trace':
        rows = {r['id']: r for game in read(folder/'match.json.gz')['records'] for r in positions(game)}
        return grade_all(teacher, jobs, rows, folder/'trace.json.gz', 131072, {k: {'free'} for k in rows})
    data = read(folder/(action+'.json.gz'))
    games = records(action)
    rows = {(i, r['ply']): r for i, game in enumerate(games) for r in positions(game)}
    queries = {}
    for p in data['points']:
        moves = {p[arm]['bestMove'] for arm in data['binaries']}
        if len(moves) > 1:
            key = rows[p['game'], p['ply']]['id']
            assert key not in queries
            queries[key] = moves
    grade_all(teacher, jobs, {r['id']: r for r in rows.values()}, folder/(action+'-grades.json.gz'),
              524288 if action.startswith('dev') else 1048576, queries)


FIELDS = ('bestMove', 'pv', 'score', 'nodes', 'elapsedUs', 'completedDepth', 'proven')
FLAGS = dict(opportunity=['--conversion', '0', '--carry-pv', '0'],
             convert=['--carry-pv', '0'], carry=['--opportunities', '0', '--conversion', '0'])


def worker(folder, index, name, arms, depth):
    if not name.startswith('holdout'):
        bench.affinity(MASKS[index % len(MASKS)])
    threads = 1 if name == 'solo8' else 2
    game = records(name)[index]
    rows = list(positions(game))
    points = {r['ply']: dict(game=index, ply=r['ply']) for r in rows}
    moves = [''.join(map(str, coords)) for side, *coords in game['moves']]
    for arm in bench.rotate(arms, index):
        binary = folder / (('after' if arm in FLAGS else arm) + '.exe')
        for color in ('red', 'black'):
            turns = [r for r in rows if r['turn'] == color]
            requests = []
            for r in turns:
                prefix = [item for m in moves[:r['ply']-1] for item in ('--play', m)]
                args = [str(r['ply']), 'search', game['setup'], game['initialTurn'], str(depth), '0', str(threads),
                        '--fixed-depth', '--no-root-graph', '--no-exchange-probe', '--diagnostics', 'lite',
                        *FLAGS.get(arm, []), *prefix]
                requests.append('\t'.join(args)+'\n')
            output = subprocess.check_output([binary, 'serve'], text=True, input=''.join(requests),
                                             env={**os.environ, 'CHESS_CPP_STABLE_ROOT': '1'}, timeout=600)
            for r, line in zip(turns, output.splitlines(), strict=True):
                assert not line.startswith('error'), (arm, index, r['ply'], line)
                d = json.loads(line)
                assert d['position']['board'] == r['board'] and d['position']['sideToMove'] == color
                assert d['config']['ttLifecycle'] == 'shared-process'
                result = d['result']
                assert result['completedDepth'] == depth or result['proven']
                assert result['nodes'] == sum(w['nodes'] for w in d['workers'])
                point = points[r['ply']]
                point[arm] = {k: result[k] for k in FIELDS}
                if 'strategy' in d:
                    point[arm]['strategy'] = d['strategy']
    print(name, index, len(rows), flush=True)
    dump(folder/f'{name}-{index}.json.gz', list(points.values()))


def run(folder, name, arms, depth):
    binaries = {x: bench.sha(folder/(('after' if x in FLAGS else x)+'.exe')) for x in arms}

    def part(i):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', __file__, 'worker', str(folder), str(i), name,
                        str(depth), *arms], check=True)
    n = len(records(name))
    with ThreadPoolExecutor(2 if name.startswith('holdout') else len(MASKS)) as pool:
        list(pool.map(part, range(n)))
    data = dict(depth=depth, threads=1 if name == 'solo8' else 2, binaries=binaries, hardware=bench.hardware(),
                masks=[] if name.startswith('holdout') else MASKS,
                points=[p for i in range(n) for p in read(folder/f'{name}-{i}.json.gz')])
    for a, h in binaries.items():
        assert bench.sha(folder/(('after' if a in FLAGS else a)+'.exe')) == h
    dump(folder/(name+'.json.gz'), data)


def match(folder, index, release):
    for i, r in enumerate(starts(release)):
        if i % len(MASKS) != index:
            continue
        path = folder / f'pair-{i:02}'
        path.mkdir(exist_ok=True)
        opening = dict(id=r['id'], group=r['sourceId'], phase=r['phase'], board=r['rootBoard'],
                       turn=r['rootTurn'], moves=r['prefixMoves'])
        players = {k: dict(name=v, engine=str(folder / (v + '.exe')), weights=None)
                   for k, v in zip('ab', bench.rotate(ARMS, i), strict=True)}
        plan = dict(version=3, engine=players['a']['engine'], output=str(path / 'games'), maxPlies=1024,
                    concurrency=1, resume=True, search=SEARCH, players=players, pairs=[dict(id=r['id'], opening=opening)])
        dump(path / 'plan.json', plan)
        subprocess.run(['node', '--no-warnings', str(ROOT / 'scripts/learning/arena.mjs'), '--plan', str(path / 'plan.json')],
                       check=True, env={**os.environ, 'CHESS_CPP_SKIP_ROOT_GRAPH': '0', 'CHESS_CPP_STABLE_ROOT': '1'})


def tournament(folder, release):
    binaries = {v: bench.sha(folder / (v + '.exe')) for v in ARMS}

    def part(i):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', __file__,
                       'pair-release' if release else 'pair', str(folder), str(i)], check=True)
    with ThreadPoolExecutor(len(MASKS)) as pool:
        list(pool.map(part, range(len(MASKS))))
    assert binaries == {v: bench.sha(folder / (v + '.exe')) for v in ARMS}
    data = dict(binaries=binaries, hardware=bench.hardware(), masks=MASKS,
                search=SEARCH, starts=starts(release), records=[])
    from zipfile import ZipFile, ZIP_DEFLATED
    with ZipFile(folder / 'games-pgn.zip', 'w', ZIP_DEFLATED) as games:
        for i, r in enumerate(data['starts']):
            output = folder / f'pair-{i:02}' / 'games'
            assert read(output / 'summary.json')['complete']
            for seat in 'ab':
                game = read(output / f'pair-00001-red-{seat}.json')
                assert game['learning']['result'] != '*'
                for p in game['learning']['players'].values():
                    p['engine'] = Path(p['engine']).name
                games.write(output / f'pair-00001-red-{seat}.pgn', f'{i+1:02}-{seat.upper()}.pgn')
                data['records'].append(game)
    dump(folder / 'match.json.gz', data)


if __name__ == '__main__':
    action, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    if action == 'grade':
        query(folder, sys.argv[3], Path(sys.argv[4]), int(sys.argv[5]))
    elif action == 'worker':
        worker(folder, int(sys.argv[3]), sys.argv[4], sys.argv[6:], int(sys.argv[5]))
    elif action == 'run':
        run(folder, sys.argv[3], sys.argv[5:] or list(ARMS), int(sys.argv[4]))
    elif action in ('pair', 'pair-release'):
        i = int(sys.argv[3])
        bench.affinity(MASKS[i])
        match(folder, i, action == 'pair-release')
    elif action in ('match', 'match-release'):
        tournament(folder, action == 'match-release')
