"""Score unresolved five-man roots offline. Never infer a WDL result from a search."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import os
from pathlib import Path
import re

from b0_benchmark import NETWORK, sha
from nnue_decision_pairs import new_teacher, position_command, search_lines
from nnue_decisions import history, history_risk, move_uci, teacher_line
from nnue_teacher_v2 import play
from openings import BOARD, read_json


ROOT = Path(__file__).resolve().parents[2] / 'modules/xiangqi-engine/build'


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    tmp.replace(path)


def key(row, *, control=False):
    h = row['reversible']
    for side, board in [(row['turn'], row['board']), (h['first'], h['origin'])]:
        if (side not in ('red', 'black') or not BOARD.fullmatch(board) or
                board.count('5') != 1 or board.count('c') != 1 or
                len(re.sub('[0/]', '', board)) not in ((3, 4, 5) if control else (5,))):
            raise ValueError('Invalid tablebase root')
    if not 0 <= row['quietPlies'] < 60:
        raise ValueError('Invalid clock')
    history(row)
    return ' '.join((row['board'], str(int(row['turn']=='black')), h['origin'],
                     str(int(h['first']=='black')), ''.join(h['moves']) or '-'))


def decision(row, scores):
    for score in scores:
        if 'unusable' in score:
            return score['unusable']
        risk = history_risk(row, score['pv'])
        if risk:
            return risk
    a, b = scores
    if a['move'] != b['move']:
        return 'differentMoves'
    if a['unit'] != b['unit'] or (a['value'] * b['value'] <= 0 and a['value'] != b['value']):
        return 'differentEvaluations'
    board, turn, captured = play(row['board'], row['turn'], *map(int, a['move']))
    if not captured and (board, turn) in history(row):
        return 'returningMove'
    return 'stable'


def score_move(teacher, row, budget, move=None):
    forced = move_uci(move) if move else None
    command = position_command(row) + f'\ngo nodes {budget}'
    if forced:
        command += ' searchmoves ' + forced
    with new_teacher(teacher, 1, NETWORK, timeout=120) as proc:
        lines = search_lines(proc, command, NETWORK)
    return teacher_line(lines, budget, forced)


def review(teacher, config, row, work, *, control=False):
    line = key(row, control=control)
    digest = hashlib.sha256(line.encode('ascii')).hexdigest()
    if digest != row['id']:
        raise ValueError('Position ID does not match its history')
    file = work / (digest + '.json')
    if file.exists():
        result = read_json(file)
        if result['key'] != line or result['config'] != config:
            raise ValueError('Incompatible cached teacher evaluation')
        if result['scores']:
            result['status'] = decision(row, result['scores'])
        elif result['status'] != 'unsafeHistory':
            raise ValueError('Missing cached teacher evaluations')
        return result
    result = dict(key=line, config=config, scores=[])
    if max(history(row).values()) > 1 or row['quietPlies'] >= 59:
        result['status'] = 'unsafeHistory'
    else:
        result['scores'] = [score_move(teacher, row, n) for n in config['budgets']]
        result['status'] = decision(row, result['scores'])
        if result['status'] == 'differentMoves':
            # Compare both alternatives at the same node budget from the same
            # parent. A disputed move stays out of the ordering file regardless.
            result['comparison'] = []
            for candidate in result['scores']:
                check = score_move(teacher, row, config['budgets'][1], candidate['move'])
                if 'unusable' not in check and (reason := history_risk(row, check['pv'])):
                    check['unusable'] = reason
                result['comparison'].append(check)
    write(file, result)
    return result


def controls(pack):
    """All proved win/draw exercises with at least one inferior move.

    Keep the move labels separate from the positions passed to the teacher.
    A control never enters the live hint file, even when the teacher is right.
    """
    positions, answers = [], {}
    for ident, proof in pack['proofs'].items():
        if not proof['complete'] or proof['outcome'] < 0 or min(proof['moves'].values()) >= proof['outcome']:
            continue
        board = ident[1:]
        turn = {'r': 'red', 'b': 'black'}[ident[0]]
        size = len(re.sub('[0/]', '', board))
        if size not in (3, 4, 5):
            continue
        row = dict(board=board, turn=turn, source='tablebase' if proof.get('tablebase') else 'graph',
                   material=str(size), quietPlies=0, reversible=dict(origin=board, first=turn, moves=[]))
        row['id'] = hashlib.sha256(key(row, control=True).encode('ascii')).hexdigest()
        positions.append(row)
        answers[row['id']] = proof
    if not positions:
        raise ValueError('No verified controls')
    return positions, answers


def grade(result, proof):
    last = result['scores'][-1]
    if 'unusable' in last:
        return {'target': proof['outcome'], 'preserved': None}
    # Never reward a move absent from the complete legal successor set.
    if last['move'] not in proof['moves']:
        raise ValueError('Illegal teacher move in a verified control')
    actual = proof['moves'][last['move']]
    return {'target': proof['outcome'], 'achieved': actual, 'preserved': actual == proof['outcome']}


def control_totals(results):
    def stats(rows):
        usable = [r for r in rows if r['grade']['preserved'] is not None]
        stable = [r for r in usable if r['status'] == 'stable']
        return dict(positions=len(rows), usable=len(usable), preserved=sum(r['grade']['preserved'] for r in usable),
                    stable=len(stable), stablePreserved=sum(r['grade']['preserved'] for r in stable))
    return dict(total=stats(results),
                bySize={size: stats([r for r in results if r['material'] == size]) for size in ('3', '4', '5')},
                byTarget={t: stats([r for r in results if r['grade']['target'] == t]) for t in (0, 1)},
                bySource={s: stats([r for r in results if r['source'] == s]) for s in ('graph', 'tablebase')})


def configuration(args):
    if not 0 < args.nodes[0] < args.nodes[1] or args.jobs < 1:
        raise ValueError('Use two increasing node budgets and at least one worker')
    return dict(version=1, teacherSha256=sha(args.teacher), network=NETWORK, budgets=args.nodes,
                threads=1, hashMiB=4, perspective='sideToMove')


def run(args):
    config = configuration(args)
    batch = hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()[:16]
    out = args.out or ROOT / ('teacher-controls.json' if args.controls else 'teacher-report.json')
    work = out.parent / 'teacher-cache' / batch
    source = args.controls or args.input or ROOT/'tb-positions.json'
    hints_path = args.hints or Path(os.environ.get('CHESS_TABLEBASE_DIR', ROOT/'tablebases'))/'teacher-hints.json'
    if len({path.resolve() for path in (source, out, hints_path)}) != 3:
        raise ValueError('Separate the position input, audit report and published hints')
    raw = source.read_bytes()
    if args.controls:
        if args.hints:
            raise ValueError('Controls cannot publish hints')
        positions, answers = controls(json.loads(raw))
        rows = positions
    else:
        rows = json.loads(raw)
        positions = [r for r in rows if r['reason']=='unresolved']
    if len({r['id'] for r in positions}) != len(positions):
        raise ValueError('Duplicate positions')
    results = {}
    with ThreadPoolExecutor(max_workers=args.jobs) as executor:
        jobs = {executor.submit(review, args.teacher, config, row, work, control=bool(args.controls)): row
                for row in positions}
        for i, job in enumerate(as_completed(jobs), 1):
            row = jobs[job]
            result = job.result()
            results[row['id']] = dict(source=row['source'], material=row['material'],
                                      **{k: v for k, v in result.items() if k != 'config'})
            if args.controls:
                results[row['id']]['grade'] = grade(result, answers[row['id']])
            if i % 10 == 0 or i == len(jobs):
                print(f'{i}/{len(jobs)}', dict(Counter(r['status'] for r in results.values())), flush=True)
    results = [results[r['id']] for r in positions]
    summary = dict(input=len(rows), reviewed=len(results), skipped=len(rows)-len(results),
                   counts=dict(Counter(r['status'] for r in results)))
    if args.controls:
        summary['controls'] = control_totals(results)
    write(out, dict(config=config, inputSha256=hashlib.sha256(raw).hexdigest(), summary=summary, results=results))
    print(json.dumps(summary))
    if args.controls:
        return
    # The engine consumes only candidate moves. Keep every score, PV and
    # rejected comparison in the separate audit report, never in an XQT file.
    hints = {r['key']: r['scores'][1]['move'] for r in results if r['status']=='stable'}
    write(hints_path, dict(config=config, hints=hints))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', required=True, type=Path)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument('--input', type=Path, help='Unresolved positions from tablebase:benchmark')
    inputs.add_argument('--controls', type=Path, help='Grade against a proved practice pack without publishing hints')
    parser.add_argument('--out', type=Path)
    parser.add_argument('--hints', type=Path)
    parser.add_argument('--nodes', nargs=2, type=int, default=[262144, 1048576])
    parser.add_argument('--jobs', type=int, default=3)
    run(parser.parse_args())
