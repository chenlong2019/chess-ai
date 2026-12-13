"""Repeat a paired comparison with two desktop engines and Fairy-Stockfish XQ."""
import argparse
import subprocess
import json
from pathlib import Path

from verify import compare, grade, load, stability
from nnue_decisions import history_risk
import b0_benchmark as bench


def repeat(args):
    data = load('measurements')
    reference = data['measurements'][args.test]
    roots = {row['id']: row for suite in data['suites'].values() for row in suite}
    suite = [roots[row['id']] for row in reference['rounds'][0]]
    teacher = {k: v for k, v in data['teachers'][-1].items() if k != 'scores'}
    uci = subprocess.run([str(args.teacher.resolve())], input='uci\nquit\n', text=True,
                         capture_output=True, timeout=15, check=True)
    if not any(line.startswith('id name Fairy-Stockfish') for line in uci.stdout.splitlines()):
        raise ValueError('Expected Fairy-Stockfish with Xiangqi support')
    teacher['teacher'] = bench.sha(args.teacher)
    teacher['scores'] = {}
    engines = {'before': args.before.resolve(), 'after': args.after.resolve()}
    config = dict(engines=list(engines), threads=2, ms=reference['ms'], depth=reference['depth'],
                  mask=args.mask, rounds=[])
    if args.mask:
        bench.affinity(args.mask)
    with args.output.open('x', encoding='utf8') as stream:
        for run in range(len(reference['rounds'])):
            results = []
            for index, root in enumerate(suite):
                # Alternate which build gets the first trial. Use a cold process every time.
                result = {'id': root['id']}
                for name in bench.rotate(list(engines), run + index):
                    result[name] = bench.search(engines[name], root, depth=config['depth'],
                                                ms=config['ms'], threads=2)
                results.append(result)
            config['rounds'].append(results)
            print('Completed run', run + 1, flush=True)
        stability(args.test, config)
        for group in zip(*config['rounds'], strict=True):
            moves = {r[name]['bestMove'] for r in group for name in engines}
            if len(moves) == 1:
                continue
            key = group[0]['id']
            row = roots[key]
            h = row.setdefault('reversible', dict(origin=row['board'], first=row['turn'], moves=[]))
            row['quietPlies'] = len(h['moves'])
            scores = teacher['scores'][key] = {}
            for move in sorted(moves):
                record = grade(args.teacher.resolve(), teacher, row, move)
                if 'unusable' not in record:
                    reason = history_risk(row, record['pv'])
                    if reason:
                        record['unusable'] = reason
                scores[move] = record
        json.dump(dict(test=args.test, config=config, teacher=teacher,
                       hashes={k: bench.sha(p) for k, p in engines.items()}), stream, ensure_ascii=False)
    compare(args.test, config, teacher, *engines)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    parser.add_argument('teacher', type=Path)
    parser.add_argument('output', type=Path, help='new JSON file, never overwrites a previous run')
    parser.add_argument('--test', default='confirmD6', choices=['confirmD4', 'confirmD5', 'confirmD6',
                        'confirmD7', 'confirm1s', 'repeatD6', 'repeatD7', 'repeat1s'])
    parser.add_argument('--mask', type=lambda x: int(x, 0), default=0, help='optional CPU affinity mask')
    repeat(parser.parse_args())
