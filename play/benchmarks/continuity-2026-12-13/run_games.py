"""Run two-thread comparisons on full recorded games or start fresh colour-swapped games."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
import os
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE.parent / 'decision-quality-2026-12-13'))
from measure import bench, MASKS, dump, read
from arena_continuity import positions

ARMS = ('control', 'after')
FIELDS = ('bestMove', 'score', 'pv', 'nodes', 'completedDepth', 'proven')
SEARCH = dict(depth=32, timeMs=1000, threads=2, rootVerification=True, forwardPruning=True,
              singularExtension=True, rootHeuristics=True, recordPv=True)


def frozen_games():
    archive = read(HERE.parent / 'decision-quality-2026-12-13/games.json.gz')
    for i in (0, 1, 2, 3, 24, 25, 26, 27, 48, 49, 50, 51):
        yield archive['pairs'][i]['records'][0]


def paired_rows(data):
    fixed = {(p['game'], p['ply']): p for p in data['points']}
    for index, record in enumerate(frozen_games()):
        for row in positions(record):
            p = fixed.pop((index, row['ply']))
            yield index, row, p
    assert not fixed


def starts():
    suite = read(HERE.parent / 'paired-endgame-2026-12-13/results.json.gz')['suite']
    slots = {}
    for r in suite:
        slots.setdefault((r['phase'], r['group'], r['turn']), r)
    assert len(slots) == len({r['sourceId'] for r in slots.values()}) == 18
    return [slots[key] for phase in ('opening', 'middlegame', 'endgame')
            for key in sorted(slots) if key[0] == phase]


def fixed(folder, index):
    rows = []
    for i, game in enumerate(frozen_games()):
        if i % len(MASKS) != index:
            continue
        for j, r in enumerate(positions(game)):
            point = dict(game=i, ply=r['ply'])
            for name in bench.rotate(ARMS, i + j):
                result = bench.search(folder / (name + '.exe'), r, depth=7, threads=2, mode='lite')['result']
                assert result['completedDepth'] == 7 or result['proven']
                point[name] = {k: result[k] for k in (*FIELDS, 'elapsedUs')}
            rows.append(point)
    print('fixed', index, len(rows), flush=True)
    dump(folder / f'fixed-{index}.json.gz', rows)


def persistent(folder, index):
    # One long-lived process per colour, version and recorded game. Opponent
    # moves follow the frozen game, even if the suggestions differ from play.
    game = list(frozen_games())[index]
    rows = list(positions(game))
    output = {r['ply']: dict(game=index, ply=r['ply']) for r in rows}
    for arm in bench.rotate(ARMS, index):
        for color in ('red', 'black'):
            requests = []
            turns = [r for r in rows if r['turn'] == color]
            for r in turns:
                h = r['reversible']
                suffix = ','.join((h['origin'], h['first'], ''.join(h['moves']) or '-'))
                requests.append('\t'.join([str(r['ply']), 'search', r['board'], color, '7', '0', '2', '--fixed-depth',
                                           '--no-root-graph', '--no-exchange-probe', '--reversible', suffix,
                                           '--diagnostics', 'lite']) + '\n')
            result = subprocess.check_output([folder / (arm + '.exe'), 'serve'], text=True, input=''.join(requests),
                                             env={**os.environ, 'CHESS_CPP_STABLE_ROOT': '1'}, timeout=300)
            for r, line in zip(turns, result.splitlines(), strict=True):
                report = json.loads(line)
                assert report['position']['board'] == r['board'] and report['position']['sideToMove'] == color
                assert report['config']['ttLifecycle'] == 'shared-process'
                info = report['result']
                assert info['completedDepth'] == 7 or info['proven']
                output[r['ply']][arm] = {k: info[k] for k in FIELDS}
    print('persistent', index, len(rows), flush=True)
    dump(folder / f'persistent-{index}.json.gz', list(output.values()))


def match(folder, index):
    for i, r in enumerate(starts()):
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
                       check=True, env={**os.environ, 'CHESS_CPP_SKIP_ROOT_GRAPH': '0'})


def run(folder, action):
    binaries = {v: bench.sha(folder / (v + '.exe')) for v in ARMS}

    def one(i):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', __file__,
                       action + '-worker', str(folder), str(i)], check=True)
    partitions = len(list(frozen_games())) if action == 'persistent' else len(MASKS)
    with ThreadPoolExecutor(len(MASKS)) as workers:
        list(workers.map(one, range(partitions)))
    assert binaries == {v: bench.sha(folder / (v + '.exe')) for v in ARMS}
    data = dict(binaries=binaries, hardware=bench.hardware(), masks=MASKS)
    if action in ('fixed', 'persistent'):
        data['points'] = [p for i in range(partitions) for p in read(folder / f'{action}-{i}.json.gz')]
    else:
        data.update(search=SEARCH, starts=starts(), records=[])
        for i, r in enumerate(data['starts']):
            output = folder / f'pair-{i:02}' / 'games'
            assert read(output / 'summary.json')['complete']
            for seat in 'ab':
                game = read(output / f'pair-00001-red-{seat}.json')
                for p in game['learning']['players'].values():
                    p['engine'] = Path(p['engine']).name
                data['records'].append(game)
    dump(folder / (action + '.json.gz'), data)


if __name__ == '__main__':
    action, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    if action == 'verify-control':
        baseline = folder / 'before.exe'

        def compare(item):
            _, r, p = item
            result = bench.search(baseline, r, depth=7, threads=2, mode='lite')['result']
            assert all(result[k] == p['control'][k]
                       for k in ('bestMove', 'score', 'nodes', 'completedDepth', 'proven'))
            return result['pv'] != p['control']['pv']
        with ThreadPoolExecutor(11) as workers:
            changed = list(workers.map(compare, paired_rows(read(folder / 'fixed.json.gz'))))
        print(len(changed), sum(changed), bench.sha(baseline))
    elif action.endswith('-worker'):
        idx = int(sys.argv[3])
        bench.affinity(MASKS[idx % len(MASKS)])
        {'fixed-worker': fixed, 'match-worker': match, 'persistent-worker': persistent}[action](folder, idx)
    elif action in ('fixed', 'persistent', 'match'):
        run(folder, action)
    else:
        raise SystemExit('run_games.py fixed|persistent|match|verify-control DIR')
