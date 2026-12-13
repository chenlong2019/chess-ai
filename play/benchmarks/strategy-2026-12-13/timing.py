"""Paired non-diagnostic runs on the first 12 plies of each frozen game."""
from collections import defaultdict
import os
from pathlib import Path
import subprocess
import sys
from time import perf_counter_ns

from compare import ARMS, HERE, MASKS, bench, dump, positions, read, records
from verify import interval


def measure(folder, output):
    bench.affinity(MASKS[0])
    rows = []
    hashes = {arm: bench.sha(folder/(arm+'.exe')) for arm in ARMS}
    for depth in (5, 7):
        for i, game in enumerate(records('solo8')):
            sample = list(positions(game))[:12]
            commands = {'red': [], 'black': []}
            moves = [''.join(map(str, v)) for _, *v in game['moves']]
            for r in sample:
                prefix = [x for m in moves[:r['ply']-1] for x in ('--play', m)]
                args = [str(r['ply']), 'search', game['setup'], game['initialTurn'], str(depth), '0', '2',
                        '--fixed-depth', '--no-root-graph', '--no-exchange-probe', *prefix]
                commands[r['turn']].append('\t'.join(args)+'\n')
            order = bench.rotate(ARMS, i)
            for j, arm in enumerate([*order, *reversed(order)]):
                report = {}
                wall = 0
                for cmd in commands.values():
                    start = perf_counter_ns()
                    lines = subprocess.check_output([folder/(arm+'.exe'), 'serve'], input=''.join(cmd), text=True,
                                                    env={**os.environ, 'CHESS_CPP_STABLE_ROOT': '1'}, timeout=300)
                    wall += perf_counter_ns()-start
                    for request, response in zip(cmd, lines.splitlines(), strict=True):
                        tokens = response.split()
                        item = dict(zip(tokens[::2], tokens[1::2], strict=True))
                        assert item['depth'] == str(depth) or item['proven'] == '1'
                        report[request.split('\t')[0]] = item
                rows.append(dict(game=i, depth=depth, order=j, arm=arm, wallNs=wall, results=report))
            print(depth, i, len(sample), flush=True)
    assert hashes == {arm: bench.sha(folder/(arm+'.exe')) for arm in ARMS}
    dump(output, dict(binaries=hashes, mask=MASKS[0], hardware=bench.hardware(), runs=rows))


def verify(folder):
    data = read(folder/'timing.json.gz')
    assert data['binaries'] == read(folder/'match.json.gz')['binaries']
    samples = {i: [str(r['ply']) for r in list(positions(game))[:12]] for i, game in enumerate(records('solo8'))}
    assert len(data['runs']) == len(samples)*8
    for depth in (5, 7):
        times, wall, order = defaultdict(int), defaultdict(int), defaultdict(list)
        checks = {}
        for name, offset in (('shallow' if depth == 5 else 'fixed', 0), ('holdout'+str(depth), 12)):
            for p in read(folder/(name+'.json.gz'))['points']:
                checks[p['game']+offset, str(p['ply'])] = p['before']
        for row in data['runs']:
            if row['depth'] != depth:
                continue
            game, arm = row['game'], row['arm']
            assert row['order'] == len(order[game])
            order[game].append(arm)
            assert row['results'].keys() == set(samples[game])
            wall[game, arm] += row['wallNs'] / 1e6
            for ply, result in row['results'].items():
                expected = checks[game, ply]
                assert result['bestmove'] == expected['bestMove']
                assert int(result['score']) == expected['score'] and int(result['nodes']) == expected['nodes']
                assert int(result['depth']) == expected['completedDepth'] and int(result['proven']) == expected['proven']
                times[game, arm] += int(result['ms'])
        for game in samples:
            arms = bench.rotate(ARMS, game)
            assert order[game] == [*arms, *reversed(arms)]
        for label, vals in [('internal', times), ('wall', wall)]:
            a, b = [sum(vals[i, v] for i in samples) for v in ARMS]
            print(depth, sum(map(len, samples.values())), label, 'ms', round(a, 2), round(b, 2),
                  'overall %', round(100*(b/a-1), 2), 'per game %',
                  interval([100*(vals[i, 'after']/vals[i, 'before']-1) for i in samples]))


if __name__ == '__main__':
    if len(sys.argv) > 1:
        folder = Path(sys.argv[1]).resolve()
        measure(folder, folder/'timing.json.gz')
        if (folder/'match.json.gz').exists():
            verify(folder)
    else:
        verify(HERE)
