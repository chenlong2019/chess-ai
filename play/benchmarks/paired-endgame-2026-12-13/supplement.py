"""Isolate the extension through depth nine, then benchmark without diagnostics."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys

from compare import MASKS, SUITE_SHA, VERSIONS, bench, dump, read, search

CORES = MASKS[2:4]
ABLATION = [(9, 0, 2), (32, 1000, 2), (32, 3000, 1)]
ARMS = ['pairedOnly', 'final']
SPEED = [(7, 1, 0, 1), (7, 2, 0, 3), (9, 2, 0, 2), (32, 1, 131072, 2)]


def part(folder, idx, mode):
    bench.affinity(CORES[idx])
    rows = read(folder / 'hold.json')
    output = []
    for config in (ABLATION if mode == 'ablation' else SPEED):
        depth, repeats = config[0], config[-1]
        group = [r for r in rows if (mode == 'speed' and depth != 9) or r['phase'] == 'endgame']
        for rep in range(repeats):
            for pos in range(idx, len(group), len(CORES)):
                row = group[pos]
                p = dict(id=row['id'], depth=depth, rep=rep, core=idx)
                order = idx + rep + pos // len(CORES)
                if mode == 'ablation':
                    p['ms'] = config[1]
                    for arm in bench.rotate(ARMS, order):
                        p[arm] = search(folder / (arm + '.exe'), row, depth, p['ms'])
                else:
                    p['threads'], p['limit'] = config[1:3]
                    for arm in bench.rotate(VERSIONS, order):
                        p[arm] = bench.search(folder / (arm + '.exe'), row, depth=depth,
                                              threads=p['threads'], nodes=p['limit'])
                output.append(p)
            dump(folder / f'{mode}{idx}.json.gz', output)
            print(idx, config, rep, len(output), flush=True)


def run(folder, mode):
    assert mode in ('ablation', 'speed') and bench.sha(folder / 'hold.json') == SUITE_SHA
    versions = ARMS if mode == 'ablation' else VERSIONS
    binaries = {v: bench.sha(folder / (v + '.exe')) for v in versions}

    def worker(idx):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', __file__, mode, str(folder), str(idx)], check=True)

    with ThreadPoolExecutor(len(CORES)) as pool:
        list(pool.map(worker, range(len(CORES))))
    assert binaries == {v: bench.sha(folder / (v + '.exe')) for v in versions}
    pairs = [item for i in range(len(CORES)) for item in read(folder / f'{mode}{i}.json.gz')]
    dump(folder / (mode + '.json.gz'), dict(binaries=binaries, masks=CORES, pairs=pairs))


if __name__ == '__main__':
    action, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    if len(sys.argv) == 4:
        part(folder, int(sys.argv[3]), action)
    else:
        run(folder, action)
