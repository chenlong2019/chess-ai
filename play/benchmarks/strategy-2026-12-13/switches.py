"""Re-run selected D8 decisions with the same preceding searches in each seat."""
from concurrent.futures import ThreadPoolExecutor
import csv
import json
import os
from pathlib import Path
import subprocess
import sys

from compare import HERE, MASKS, FLAGS, bench, dump, positions, read, records
from results import table

MODES = ['opportunity', 'convert', 'carry']


def sample():
    with (HERE/'extremes.csv').open(encoding='utf-8-sig') as f:
        return {(int(r['game'])-1, int(r['ply'])): r for r in csv.DictReader(f)}


def cross_turn(folder):
    """Change only the final request, retaining the previous turns' transposition table."""
    original = records('solo8')[18]
    turns = [r for r in positions(original) if r['turn'] == 'black' and r['ply'] <= 72]
    assert turns[-1]['ply'] == 72
    moves = [''.join(map(str, coords)) for _, *coords in original['moves']]
    variants = {'off': ['--opportunities', '0', '--conversion', '0', '--carry-pv', '0'],
                'opportunity': FLAGS['opportunity'], 'all': []}

    def trial(pair):
        warm, current = pair
        commands = []
        for r in turns:
            args = [str(r['ply']), 'search', original['setup'], original['initialTurn'], '8', '0', '1',
                    '--fixed-depth', '--no-root-graph', '--no-exchange-probe', '--diagnostics', 'lite',
                    *variants[current if r['ply'] == 72 else warm]]
            for move in moves[:r['ply']-1]:
                args.extend(['--play', move])
            commands.append('\t'.join(args)+'\n')
        lines = subprocess.check_output([folder/'after.exe', 'serve'], input=''.join(commands), text=True,
                                        env={**os.environ, 'CHESS_CPP_STABLE_ROOT': '1'}, timeout=300).splitlines()
        assert len(lines) == len(turns)
        report = json.loads(lines[-1])
        assert report['position']['board'] == turns[-1]['board'] and report['result']['completedDepth'] == 8
        s = report.get('strategy', {})
        return dict(warm=warm, current=current, move=report['result']['bestMove'], nodes=report['result']['nodes'],
                    plan=s.get('previousPv'), focus=s.get('focus'), promoted=s.get('pvPriority'))

    with ThreadPoolExecutor(6) as workers:
        tests = list(workers.map(trial, [(a, b) for a in variants for b in variants]))
    table(folder, 'history', tests)


def run(folder):
    selection = sample()
    indices = sorted({i for i, _ in selection})
    engine = folder/'after.exe'
    digest = bench.sha(engine)

    def part(i):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', str(HERE/'compare.py'), 'worker', str(folder), str(i),
                        'solo8', '8', *MODES], check=True)
    with ThreadPoolExecutor(len(MASKS)) as pool:
        list(pool.map(part, indices))
    assert digest == bench.sha(engine)
    points = [p for i in indices for p in read(folder/f'solo8-{i}.json.gz') if (i, p['ply']) in selection]
    dump(folder/'switches.json.gz', dict(binary=digest, modes=MODES, points=points))


def summarize(folder):
    test = read(folder/'switches.json.gz')
    full = read(HERE/'solo8.json.gz')
    assert test['binary'] == full['binaries']['after'] and test['modes'] == MODES
    selection = sample()
    reference = {(p['game'], p['ply']): p for p in full['points']}
    comparisons = []
    for p in test['points']:
        key = p['game'], p['ply']
        row = selection.pop(key)
        for k in ('before', 'after'):
            assert reference[key][k]['bestMove'] == row[k]
        for mode in MODES:
            assert p[mode]['completedDepth'] == 8 or p[mode]['proven']
            assert p[mode]['pv'][0] == p[mode]['bestMove']
            s = p[mode]['strategy']
            assert s['carryPvEnabled'] == (mode == 'carry')
            assert s['opportunitiesEnabled'] == (mode != 'carry')
            assert s['conversionEnabled'] == (mode == 'convert')
        comparisons.append(dict(game=p['game']+1, ply=p['ply'], before=row['before'],
                                **{m: p[m]['bestMove'] for m in MODES}, after=row['after'],
                                prior=row['prior'], focus=row['focus'], delta8M=row['delta8M'],
                                category=row['category8M']))
    assert not selection
    table(folder, 'switches', comparisons)
    with (folder/'history.csv').open(encoding='utf-8-sig') as f:
        history = list(csv.DictReader(f))
    variants = ['off', 'opportunity', 'all']
    assert [(r['warm'], r['current']) for r in history] == [(a, b) for a in variants for b in variants]
    for row in history:
        reference_arm = 'before' if row['warm'] == 'off' else 'after'
        assert row['move'] == reference[18, 72][reference_arm]['bestMove']
        if row['warm'] != row['current']:
            assert row['plan'] == 'none'
    for mode in MODES:
        print(mode, 'matches before', sum(x[mode] == x['before'] for x in comparisons),
              'matches after', sum(x[mode] == x['after'] for x in comparisons))


if __name__ == '__main__':
    target = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE
    if target != HERE:
        if len(sys.argv) == 2:
            run(target)
        cross_turn(target)
    summarize(target)
