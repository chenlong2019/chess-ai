"""Paired one-second searches, independent candidate grading, and color-reversed games."""
import argparse
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE.parent / 'decision-quality-2026-12-13'))
from measure import TEACHER_SHA, bench, dump, grade, read

ARMS = ('standard', 'adaptive')
TIME = 1000
ROUNDS = 2


def positions(dataset):
    if dataset != 'checks':
        return read(HERE / 'positions.json.gz')[dataset]
    rows = []
    for case in read(HERE.parent / 'check-loops-2026-12-14/checks.json.gz')['cases']:
        board = [list(rank) for rank in case['origin'].split('/')]
        turn = case['first']
        for move in case['moves']:
            x, y, u, v = map(int, move)
            board[v][u], board[y][x] = board[y][x], '0'
            turn = 'black' if turn == 'red' else 'red'
        rows.append(dict(id=f"check-{case['id']}", sourceId=str(case['game']), phase='check',
                         board='/'.join(''.join(row) for row in board), turn=turn, old=case['old'],
                         reversible={k:case[k] for k in ('origin', 'first', 'moves')}))
    return rows


def run_arm(engine, row, arm, mode):
    bench.SWITCHES[arm] = ['--adaptive-verification', str(ARMS.index(arm))]
    data = bench.search(engine, row, depth=32, ms=TIME, threads=1, arm=arm, mode=mode)
    if mode == 'off':
        return data
    config = data['config']
    assert config['rootVerification'] and config['adaptiveVerification'] == (arm == 'adaptive')
    assert config['evaluator'] == 'classical' and config['limitMode'] == 'time'
    assert not config['rootGraph'] and not config['exchangeProbe']
    return {**data['result'], 'iterations':data['iterations']}


def lines(args):
    rows = {r['id']:r for r in positions('checks')}
    choices = {'check-130':['6353','7170'], 'check-460':['3839','3130','2826','3832']}
    tasks = [(k,m,b) for b in (4194304,16777216) for k in choices for m in choices[k]]

    def inspect(task):
        key, move, budget = task
        row = rows[key]
        legal = subprocess.check_output([args.engine, 'legal', row['board'], row['turn']], text=True).split()
        assert move in legal
        data = bench.search(args.engine, row, depth=32, nodes=budget, mode='lite', bans=sorted(set(legal)-{move}))
        r = data['result']
        assert r['bestMove'] == move and r['nodes'] <= budget
        return dict(id=key, move=move, limit=budget, nodes=r['nodes'], depth=r['completedDepth'],
                    score=r['score'], pv=r['pv'])

    with ThreadPoolExecutor(args.jobs) as pool:
        dump(args.output, list(pool.map(inspect, tasks)))


def parity(args):
    bench.SWITCHES['adaptive'] = ['--adaptive-verification','1']
    triples = [(args.baseline,'both'), (args.engine,'both'), (args.engine,'adaptive')]
    cases = positions('checks')
    tasks = [(r,8,0) for r in cases] + [(r,32,65536) for r in cases+positions('hold')]

    def compare(task):
        row, depth, nodes = task
        found = []
        for exe, arm in triples:
            r = bench.search(exe, row, depth=depth, nodes=nodes, mode='lite', arm=arm)['result']
            found.append([r[k] for k in ('bestMove','nodes','completedDepth','score','pv','seldepth','proven')])
        assert found[0] == found[1] == found[2], (row['id'],found)
        return [row['id'],nodes,depth,*found[0]]

    with ThreadPoolExecutor(args.jobs) as pool:
        dump(args.output, dict(baseline=bench.sha(args.baseline), candidate=bench.sha(args.engine),
                               rows=list(pool.map(compare,tasks))))


def worker(task):
    args, index, mask = task
    bench.affinity(mask)
    rows = positions(args.dataset)
    results = []
    for rep in range(ROUNDS):
        for i in range(index, len(rows), args.jobs):
            row = rows[i]
            order = bench.rotate(ARMS, index + i // args.jobs + rep)
            pair = dict(id=row['id'], rep=rep, mask=mask, first=order[0])
            for arm in order:
                pair[arm] = run_arm(args.engine, row, arm, args.mode)
            results.append(pair)
    return results


def search(args):
    masks = [int(mask, 0) for mask in args.masks.split(',')] if args.masks else [0] * args.jobs
    assert len(masks) == args.jobs
    meta = dict(engine=bench.sha(args.engine), machine=bench.hardware(), dataset=args.dataset,
                mode=args.mode, threads=1, timeMs=TIME, depth=32, jobs=args.jobs, rounds=ROUNDS)
    print(meta, flush=True)
    with ProcessPoolExecutor(args.jobs) as pool:
        parts = pool.map(worker, [(args, i, mask) for i, mask in enumerate(masks)])
        pairs = [r for batch in parts for r in batch]
    assert bench.sha(args.engine) == meta['engine']
    print('pairs', len(pairs), 'different', sum(r['standard']['bestMove'] != r['adaptive']['bestMove'] for r in pairs))
    dump(args.output, dict(**meta, pairs=pairs))


def score(args):
    assert bench.sha(args.engine) == TEACHER_SHA
    rows = {r['id']:r for r in positions('hold')}
    needed = defaultdict(set)
    for file in args.files:
        data = read(file)
        assert data['dataset'] == 'hold'
        for pair in data['pairs']:
            moves = {pair[arm]['bestMove'] for arm in ARMS}
            if len(moves) > 1:
                needed[pair['id']].update(moves)
    tasks = sorted((key, move) for key in needed for move in needed[key])
    result = dict(engine=TEACHER_SHA, scores={})
    for budget in (2097152, 8388608):
        scores = result['scores'][str(budget)] = {}
        def evaluate(task):
            key, move = task
            return key, move, grade(args.engine, rows[key], budget, move)
        with ThreadPoolExecutor(args.jobs) as pool:
            for i, (key, move, value) in enumerate(pool.map(evaluate, tasks), 1):
                scores.setdefault(key, {})[move] = value
                if i % 20 == 0 or i == len(tasks):
                    print(budget, i, '/', len(tasks), flush=True)
                    dump(args.output, result)


def play(args):
    pairs = []
    for i, row in enumerate(positions('newgames')):
        h = row['reversible']
        opening = dict(id=row['id'], group=row['sourceId'], phase=row['phase'],
                       board=h['origin'], turn=h['first'], moves=h['moves'])
        pairs.append(dict(id=f'pair-{i+1}', opening=opening))
    players = {k:dict(name=arm, weights=None, search=dict(adaptiveVerification=arm == 'adaptive'))
               for k, arm in zip(('a', 'b'), ARMS)}
    plan = dict(version=3, engine=str(args.engine.resolve()), output=str(args.output.resolve()),
                players=players, pairs=pairs, resume=True, maxPlies=1024, concurrency=args.jobs,
                search=dict(depth=32, timeMs=TIME, threads=1, persistent=True, recordPv=True))
    path = args.output.with_name(args.output.name + '-plan.json')
    dump(path, plan)
    env = {**os.environ, 'CHESS_CPP_STABLE_ROOT':'1', 'CHESS_CPP_SKIP_ROOT_GRAPH':'0'}
    subprocess.run(['node', str(ROOT / 'scripts/learning/arena.mjs'), '--plan', str(path)], env=env, check=True)
    archive(args.output, args.engine)


def archive(directory, engine):
    manifest = read(directory.with_name(directory.name + '-plan.json'))
    summary = read(directory / 'summary.json')
    assert summary['complete'] and len(summary['games']) == 2*len(manifest['pairs'])
    assert summary['players'] == manifest['players'] and summary['search'] == manifest['search']
    assert Path(manifest['engine']).resolve() == engine.resolve()
    games = []
    for entry in summary['games']:
        details = read(directory / entry['file'])['learning']
        assert all(entry[k] == details[k] for k in entry) and details['players'] == summary['players']
        steps = details['timeline']
        assert all(s.get('source') in (None,'forced') for s in steps)
        games.append(dict(**entry, moves=[s['code'] for s in steps], ms=[s.get('ms') for s in steps],
                          nodes=[s.get('nodes') for s in steps], depths=[s.get('depth') for s in steps]))
    dump(directory.parent / 'games.json.gz', dict(engine=bench.sha(engine), search=summary['search'],
         players=summary['players'], maxPlies=manifest['maxPlies'], concurrency=manifest['concurrency'], games=games))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    tasks = {'search':search, 'score':score, 'play':play, 'lines':lines, 'parity':parity}
    parser.add_argument('task', choices=tasks)
    parser.add_argument('engine', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--jobs', type=int, default=1)
    parser.add_argument('--masks', help='Optional CPU affinity mask for each search worker, comma separated')
    parser.add_argument('--dataset', choices=['hold', 'checks'], default='hold')
    parser.add_argument('--mode', choices=['lite', 'off'], default='off')
    parser.add_argument('--files', type=Path, nargs='+', help='Search results to grade')
    parser.add_argument('--baseline', type=Path, help='Previous binary for the fixed-budget regression check')
    args = parser.parse_args()
    if args.task == 'score' and not args.files:
        parser.error('score needs --files')
    if args.task == 'parity' and not args.baseline:
        parser.error('parity needs --baseline')
    tasks[args.task](args)
