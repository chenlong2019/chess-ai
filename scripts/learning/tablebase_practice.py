"""Estimate only the unproved first moves of five-piece practice questions."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import re

from tablebase_teacher import ROOT, configuration, decision, key, play, read_json, score_move, write


def candidates(source):
    if source.get('version') != 1 or not re.fullmatch('[a-f0-9]{64}', source['sha256']):
        raise ValueError('Invalid practice source')
    seen = set()
    for item in source['positions']:
        ident = item['id']
        board, turn = ident[1:], {'r': 'red', 'b': 'black'}[ident[0]]
        row = dict(board=board, turn=turn, quietPlies=0, reversible=dict(origin=board, first=turn, moves=[]))
        key(row)
        for code in item['moves']:
            if not re.fullmatch('[0-8][0-9][0-8][0-9]', code) or (ident, code) in seen:
                raise ValueError('Invalid or duplicate practice move')
            play(board, turn, *map(int, code))
            seen.add((ident, code))
            yield ident, code, row


def assess(teacher, config, directory, ident, code, row):
    # The candidate is fixed in both searches. Never evaluate from a different
    # side, reset the child's clock, or compare with an unrestricted root score.
    context = dict(config=config, id=ident, code=code)
    digest = hashlib.sha256(json.dumps(context, sort_keys=True).encode()).hexdigest()
    file = directory / (digest + '.json')
    if file.exists():
        stored = read_json(file)
        if stored['context'] != context or len(stored['scores']) != 2:
            raise ValueError('Incompatible practice cache')
        scores = stored['scores']
    else:
        scores = [score_move(teacher, row, n, code) for n in config['budgets']]
        write(file, dict(context=context, scores=scores))
    for score in scores:
        if 'unusable' not in score and (score['move'] != code or score['pv'][0] != code):
            raise ValueError('Teacher did not evaluate the requested move')
    return dict(id=ident, code=code, status=decision(row, scores), scores=scores)


def run(args):
    config = configuration(args)
    raw = args.input.read_bytes()
    source = json.loads(raw)
    tasks = list(candidates(source))
    if len({p.resolve() for p in (args.input, args.report, args.out)}) != 3:
        raise ValueError('Separate the exercise input, audit report and estimates')
    results = [None] * len(tasks)
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        futures = {pool.submit(assess, args.teacher, config, args.report.parent / 'practice-cache', *task): i
                   for i, task in enumerate(tasks)}
        for n, job in enumerate(as_completed(futures), 1):
            results[futures[job]] = job.result()
            if n % 5 == 0 or n == len(tasks):
                print(f'{n}/{len(tasks)}', flush=True)
    summary = dict(positions=len(source['positions']), moves=len(tasks),
                   counts=dict(Counter(r['status'] for r in results)))
    write(args.report, dict(config=config, sha256=source['sha256'], inputSha256=hashlib.sha256(raw).hexdigest(),
                            summary=summary, results=results))
    # This file is consumed only by the post-answer practice view. It has no
    # WDL, pass/fail, best move, continuation, match records or test labels.
    estimates = {}
    for r in results:
        if r['status'] == 'stable':
            a, b = r['scores']
            estimates.setdefault(r['id'], {})[r['code']] = [a['unit'], a['value'], b['value']]
    write(args.out, dict(config=config, sha256=source['sha256'], estimates=estimates))
    print(json.dumps(summary))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', required=True, type=Path)
    parser.add_argument('--input', type=Path, default=ROOT / 'tb-practice-candidates.json')
    parser.add_argument('--report', type=Path, default=ROOT / 'practice-estimates-report.json')
    parser.add_argument('--out', type=Path, default=ROOT / 'teacher-scores.json')
    parser.add_argument('--nodes', nargs=2, type=int, default=[4194304, 16777216])
    parser.add_argument('--jobs', type=int, default=2)
    run(parser.parse_args())
