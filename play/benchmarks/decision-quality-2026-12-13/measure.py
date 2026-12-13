"""Cold, history-preserving searches and matched Fairy-Stockfish candidate grades."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import subprocess
from pathlib import Path
import gzip
import json
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / 'scripts/learning'))
import b0_benchmark as bench
from nnue_decision_pairs import new_teacher, position_command, search_lines
from nnue_decisions import history_risk, move_uci, teacher_line

TEACHER_SHA = '3e95f29fc5ce4d8f7fb3df433bc8323f4ff0386cfa1bd8195316e7db35d3d503'
NETWORK = 'xiangqi-83f16c17fe26.nnue'


def read(path):
    return json.loads(gzip.decompress(path.read_bytes()) if path.suffix == '.gz' else path.read_bytes())


def dump(path, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
    path.write_bytes(gzip.compress(raw, mtime=0) if path.suffix == '.gz' else raw)


def grade(engine, row, nodes, candidate=None):
    forced = move_uci(candidate) if candidate else None
    cmd = position_command(row) + f'\ngo nodes {nodes}'
    if forced:
        cmd += ' searchmoves ' + forced
    with new_teacher(engine, 1, NETWORK, timeout=300) as proc:
        result = teacher_line(search_lines(proc, cmd, NETWORK), nodes, forced)
    if 'unusable' not in result:
        risk = history_risk(row, result['pv'])
        if risk:
            result['unusable'] = risk
    return result


def collect(engine, rows, moves, nodes, cache, jobs, *, checkpoint=None):
    """Include a fresh free-search choice, then re-search it under the same constraints as every rival."""
    assert bench.sha(engine) == TEACHER_SHA
    by_id = {r['id']: r for r in rows}
    scores = cache.setdefault(str(nodes), {})

    def query(tasks):
        tasks = [(k, m) for k, m in tasks if m not in scores.setdefault(k, {})]
        if not tasks:
            return
        with ThreadPoolExecutor(jobs) as pool:
            futures = {pool.submit(grade, engine, by_id[k], nodes, m if m != 'free' else None): (k, m)
                       for k, m in tasks}
            for n, f in enumerate(as_completed(futures), 1):
                k, m = futures[f]
                scores[k][m] = f.result()
                if n % 100 == 0 or n == len(tasks):
                    print(nodes, n, '/', len(tasks), flush=True)
                    if checkpoint:
                        dump(checkpoint, cache)

    query((k, 'free') for k in moves)
    candidates = []
    for k, choices in moves.items():
        reference = scores.get(k, {}).get('free', {})
        choices = set(choices)
        if reference.get('move') in by_id[k]['legalMoves']:
            choices.add(reference['move'])
        for m in sorted(choices):
            assert m in by_id[k]['legalMoves']
            candidates.append((k, m))
    query(candidates)
    return scores


def development():
    previous = read(HERE.parent / 'phase-eval-2026-12-13/measurements.json.gz')
    suite = previous['suite']
    choices = {r['id']: set() for r in suite}
    for name, config in previous['configs'].items():
        if config['threads'] != 2 or config['depth'] < 5:
            continue
        for group in config['rounds']:
            for item in group:
                choices[item['id']].add(item['after']['bestMove'])
    return previous, choices


# Each pair of engines runs sequentially on the same two physical cores.
MASKS = [5 << (4 * n) for n in range(4)] + [3 << (2 * n) for n in range(8, 16)]
CONFIGS = [(5, 0, 2), (6, 0, 2), (7, 0, 2), (32, 1000, 3), (32, 3000, 2)]
VERSIONS = ['before', 'after']


def search(engine, row, depth, ms):
    report = bench.search(engine, row, depth=depth, threads=2, ms=ms, mode='lite')
    result, workers = report['result'], report['workers']
    assert result['nodes'] == sum(w['nodes'] for w in workers)
    assert result['nodes'] == sum(i['nodesDelta'] for i in report['iterations'])
    for w in workers:
        assert w['nodes'] == w['counters']['mainNodes'] + w['counters']['qNodes']
    assert result['bestMove'] in row['legalMoves']
    pairs = []
    for i in report['iterations']:
        v = i['rootVerification']
        if 'challenger' in v:
            pairs.append(dict(depth=i['depth'], best=i['bestMove'], published=i['publishedDepth'], **v))
    return dict(result=result, pairs=pairs, pawn=report['counters'].get('pawnReplyProtections', 0))


SPEED = [(7, 1, 0, 1), (7, 2, 0, 3), (32, 1, 131072, 2)]


def speed(folder, idx):
    bench.affinity(MASKS[idx])
    suite = read(folder / 'blind.json')
    output = []
    for depth, threads, limit, reps in SPEED:
        for rep in range(reps):
            for pos in range(idx, len(suite), len(MASKS)):
                r = suite[pos]
                pair = dict(id=r['id'], depth=depth, threads=threads, limit=limit, rep=rep)
                for key in bench.rotate(VERSIONS, rep + pos // len(MASKS) + idx):
                    pair[key] = bench.search(folder / (key + '.exe'), r, depth=depth, threads=threads, nodes=limit)
                output.append(pair)
            dump(folder / f'speed{idx}.json', output)


def part(folder, idx):
    bench.affinity(MASKS[idx])
    suite = read(folder / 'blind.json')
    output = []
    for depth, ms, reps in CONFIGS:
        for rep in range(reps):
            for pos in range(idx, len(suite), len(MASKS)):
                r = suite[pos]
                pair = dict(id=r['id'], depth=depth, ms=ms, rep=rep)
                for key in bench.rotate(VERSIONS, rep + pos // len(MASKS) + idx):
                    pair[key] = search(folder / (key + '.exe'), r, depth, ms)
                output.append(pair)
            dump(folder / f'part{idx}.json', output)
        if idx == 0:
            print('finished mask 0', depth, ms, flush=True)


def run(folder, mode):
    assert bench.sha(folder / 'blind.json') == '3695748c060acbde24b2842a72b050aa8771181abf47a19c384de2316efca752'
    binaries = {v: bench.sha(folder / (v + '.exe')) for v in VERSIONS}

    def one(i):
        subprocess.run([sys.executable, '-B', '-X', 'utf8', __file__, mode + '-part', str(folder), str(i)], check=True)
    with ThreadPoolExecutor(len(MASKS)) as pool:
        list(pool.map(one, range(len(MASKS))))
    if mode == 'speed':
        rows = [r for i in range(len(MASKS)) for r in read(folder / f'speed{i}.json')]
        assert len(rows) == 144 * sum(n for _, _, _, n in SPEED)
        dump(folder / 'speed.json.gz', dict(binaries=binaries, pairs=rows))
        return
    pairs = [item for i in range(len(MASKS)) for item in read(folder / f'part{i}.json')]
    assert len(pairs) == 144 * sum(reps for _, _, reps in CONFIGS)
    dump(folder / 'searches.json', dict(suite=read(folder / 'blind.json'), binaries=binaries, pairs=pairs))


def candidates(data):
    moves = {r['id']: set() for r in data['suite']}
    for p in data['pairs']:
        choices = moves[p['id']]
        for v in VERSIONS:
            choices.add(p[v]['result']['bestMove'])
            for pair in p[v]['pairs']:
                choices.update([pair['previous'], pair['challenger']])
    return moves


def difficult(group):
    scores = [x['value'] for x in group.values() if x.get('unit') == 'cp' and 'unusable' not in x]
    return len(scores) != len(group) or max(scores) - min(scores) >= 100


def rate(folder, teacher, jobs):
    data = read(folder / 'searches.json')
    moves = candidates(data)
    target = folder / 'grades.json'
    cache = read(target) if target.exists() else {}
    for budget in [524288, 2097152, 8388608]:
        print('positions', len(moves), 'candidates', sum(map(len, moves.values())), flush=True)
        groups = collect(teacher, data['suite'], moves, budget, cache, jobs, checkpoint=target)
        moves = {k: set(g) - {'free'} for k, g in groups.items() if difficult(g)}
    dump(target, cache)


if __name__ == '__main__':
    mode, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    if mode == 'search-part':
        part(folder, int(sys.argv[3]))
    elif mode == 'speed-part':
        speed(folder, int(sys.argv[3]))
    elif mode in ('search', 'speed'):
        run(folder, mode)
    elif mode == 'rate':
        rate(folder, Path(sys.argv[3]), int(sys.argv[4]))
    else:
        raise SystemExit('Expected search DIR, speed DIR or rate DIR TEACHER JOBS')
