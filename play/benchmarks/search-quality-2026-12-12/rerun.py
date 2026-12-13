"""Repeat a cold-process measurement with local builds and regrade all disagreements."""
import argparse
import json
from pathlib import Path

from verify import BASE, SEARCH, FINAL, load, paired
import b0_benchmark as bench
from nnue_decisions import history_risk


def main(args):
    data = load('measurements')
    reference = data['measurements'][args.test]
    roots = data['suites']['reserved']
    engines = {BASE: args.before.resolve(), FINAL: args.after.resolve()}
    if args.search:
        engines = {BASE: engines[BASE], SEARCH: args.search.resolve(), FINAL: engines[FINAL]}
    teacher = {k: v for k, v in data['teachers'][-1].items() if k != 'scores'}
    if bench.sha(args.teacher) != teacher['teacher']:
        raise ValueError('Use the same Fairy-Stockfish XQ build as the archive.')
    teacher['scores'] = {}
    config = {k: reference[k] for k in ('threads', 'depth', 'ms')}
    config.update(engines=list(engines), rounds=[])
    if args.mask:
        bench.affinity(args.mask)
    with args.output.open('x', encoding='utf8') as out:
        for n in range(len(reference['rounds'])):
            run = []
            for i, row in enumerate(roots):
                result = {'id': row['id']}
                lanes = len(reference['masks'])
                for k in bench.rotate(config['engines'], n + i // lanes + i % lanes):
                    result[k] = bench.search(engines[k], row, depth=config['depth'], ms=config['ms'],
                                             threads=config['threads'])
                run.append(result)
            config['rounds'].append(run)
            print('Completed round', n + 1, flush=True)
        paired.stability(args.test, config)
        for row, group in zip(roots, zip(*config['rounds'], strict=True), strict=True):
            moves = {r[k]['bestMove'] for r in group for k in engines}
            if len(moves) <= 1:
                continue
            row['quietPlies'] = len(row['reversible']['moves'])
            ratings = teacher['scores'][row['id']] = {}
            for move in sorted(moves):
                record = paired.grade(args.teacher.resolve(), teacher, row, move)
                if 'unusable' not in record:
                    risk = history_risk(row, record['pv'])
                    if risk:
                        record['unusable'] = risk
                ratings[move] = record
        json.dump(dict(test=args.test, config=config, teacher=teacher, mask=args.mask,
                       hashes={k: bench.sha(p) for k, p in engines.items()}), out)
    for index, old in enumerate(engines):
        for new in config['engines'][index + 1:]:
            paired.compare(f'{args.test} {old} ->', config, teacher, old, new)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('before', 'after', 'teacher', 'output'):
        parser.add_argument(name, type=Path)
    parser.add_argument('--search', type=Path, help='optional build without the evaluation update')
    parser.add_argument('--test', default='final3d6', choices=['final3d4', 'final3d5', 'final3d6', 'final3d7',
                                                             'final3one6', 'final3one7', 'final3clock'])
    parser.add_argument('--mask', type=lambda x: int(x, 0), default=0, help='optional fixed CPU mask')
    main(parser.parse_args())
